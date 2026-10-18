import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';

const API_TARGET = process.env.WV_API_URL ?? 'http://localhost:4000';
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
    name: 'webvensim:precompress',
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

/** Cross-origin isolation for the notebook kernel (see apps/server/src/static.ts). */
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

export default defineConfig({
  plugins: [react(), tailwindcss(), precompress()],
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
    format: 'es',
  },
  build: {
    chunkSizeWarningLimit: 2000,
  },
});
