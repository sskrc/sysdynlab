import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: true,
  // Workspace packages are TypeScript sources: bundle them. Everything in
  // package.json "dependencies" stays external and is installed at runtime.
  noExternal: [/^@webvensim\//],
});
