import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
// @ts-expect-error a plain script without types
import { thirdPartyLicenses } from './scripts/third-party-licenses.mjs';

const API_TARGET = process.env.SDL_API_URL ?? 'http://localhost:4000';
/** Listen address, e.g. WEB_HOST=0.0.0.0 to open the app from other machines. Default: localhost only. */
const HOST = process.env.WEB_HOST || undefined;
/**
 * Host names the browser may use besides localhost and IP addresses (Vite rejects
 * others): those of the origins the API server accepts in EXTRA_ORIGINS.
 */
const EXTRA_HOSTS = (process.env.EXTRA_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
  .map((o) => new URL(o).hostname);

/**
 * Writes .br/.gz copies of the built text files, which the server sends to
 * browsers that accept them (@fastify/static `preCompressed`). Skipped in
 * watch mode (`pnpm dev:remote`), where the preview server compresses on the fly.
 */
function precompress(): Plugin {
  let watch = false;
  return {
    name: 'sysdynlab:precompress',
    apply: 'build',
    configResolved(config) {
      watch = !!config.build.watch;
    },
    writeBundle(options, bundle) {
      if (watch || !options.dir) return;
      for (const file of Object.keys(bundle)) {
        if (!/\.(js|css|html|svg|json)$/.test(file)) continue;
        const path = resolve(options.dir, file);
        const data = readFileSync(path);
        if (data.length < 1024) continue;
        writeFileSync(`${path}.br`, brotliCompressSync(data, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }));
        writeFileSync(`${path}.gz`, gzipSync(data, { level: 9 }));
      }
    },
  };
}

/** Puts the licenses of the bundled packages next to the files that contain them. */
function licenses(): Plugin {
  return {
    name: 'sysdynlab:licenses',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'LICENSES.txt', source: thirdPartyLicenses() });
    },
  };
}

/** Cross-origin isolation for the notebook kernel (see apps/server/src/static.ts). */
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

/** SysDynLab's version for the embedded editor's `sdl:ready` (the release workflow sets it from the tag). */
function version(): string {
  if (process.env.SYSDYNLAB_VERSION) return process.env.SYSDYNLAB_VERSION;
  return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
}

/**
 * `vite build --mode embed` builds only the editor for other applications (embed.html, see
 * docs/EMBEDDING.md) into dist-embed/, with relative paths so that it can be served under any
 * path. The simulation worker is `assets/sim-worker-<hash>.js` in both builds: it compiles
 * equations with `new Function`, so a Content-Security-Policy has to allow 'unsafe-eval' for
 * that file (and only for it).
 */
export default defineConfig(({ mode }) => {
  const embed = mode === 'embed';
  return {
    plugins: [react(), tailwindcss(), licenses(), ...(embed ? [] : [precompress()])],
    base: embed ? './' : '/',
    define: { __SYSDYNLAB_VERSION__: JSON.stringify(version()) },
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    // `vite preview` (pnpm dev:remote) uses the same host, allowed hosts and proxy
    server: {
      host: HOST,
      port: 5173,
      strictPort: true,
      allowedHosts: EXTRA_HOSTS,
      headers: ISOLATION_HEADERS,
      proxy: {
        '/api': { target: API_TARGET, changeOrigin: false },
        '/collab': { target: API_TARGET.replace(/^http/, 'ws'), ws: true, changeOrigin: false },
      },
    },
    preview: {
      headers: ISOLATION_HEADERS,
    },
    worker: {
      format: 'es' as const,
      rollupOptions: {
        output: {
          entryFileNames: (chunk: { facadeModuleId: string | null }) =>
            chunk.facadeModuleId?.replace(/\\/g, '/').endsWith('/editor/sim/worker.ts') ? 'assets/sim-worker-[hash].js' : 'assets/[name]-[hash].js',
        },
      },
    },
    build: {
      chunkSizeWarningLimit: 2000,
      ...(embed
        ? {
            outDir: 'dist-embed',
            emptyOutDir: true,
            rollupOptions: { input: fileURLToPath(new URL('./embed.html', import.meta.url)) },
          }
        : {}),
    },
  };
});
