/**
 * Serves the optimized production build of the web app on the dev port and
 * rebuilds it whenever a source file changes (reload the page to see changes).
 *
 * Use this instead of `vite` when the browser is on another machine, e.g.
 * through VS Code / SSH port forwarding: the browser then loads a few
 * compressed files instead of ~900 unbundled modules (15-30 MB).
 * /api and /collab are proxied to the server like with `vite` (see vite.config.ts).
 */
import { rmSync } from 'node:fs';
import { build, preview } from 'vite';

const port = Number(process.env.WEB_PORT ?? 5173);

// Rebuilds keep the files of earlier builds, so that a page opened before a
// rebuild can still load its (old) lazy chunks; start from an empty dist instead.
rmSync(new URL('../dist', import.meta.url), { recursive: true, force: true });
const watcher = await build({ build: { watch: {}, emptyOutDir: false }, clearScreen: false });
// wait for the first build so that the preview never serves an old or missing dist
await new Promise((resolve) => {
  watcher.on('event', (event) => {
    if (event.code === 'BUNDLE_END') event.result?.close?.();
    if (event.code === 'END' || event.code === 'ERROR') resolve();
  });
});

const server = await preview({ preview: { port, strictPort: true } });
server.printUrls();
