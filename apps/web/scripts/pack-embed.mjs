/**
 * Packs the embedded editor (`pnpm build:embed`, dist-embed/) for a release:
 * apps/web/release/sysdynlab-embed.tar.gz with the files at the top of the archive and
 * `sysdynlab-embed.json` next to embed.html, which says what the bundle is:
 *   { "name": "sysdynlab-embed", "protocol": "sdl-embed/1", "version": "v0.4.0", "commit": "<sha>" }
 * An embedding application reads `protocol` to know whether it can use the bundle
 * (docs/EMBEDDING.md). The release workflow (.github/workflows/release-embed.yml) uploads it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist-embed/', import.meta.url));
const out = fileURLToPath(new URL('../release/', import.meta.url));
if (!existsSync(`${dist}embed.html`)) throw new Error('dist-embed/embed.html is missing: run `pnpm build:embed` first');

const protocolSource = readFileSync(new URL('../src/embed/protocol.ts', import.meta.url), 'utf8');
const protocol = /export const EMBED_PROTOCOL = '([^']+)'/.exec(protocolSource)?.[1];
if (!protocol) throw new Error('EMBED_PROTOCOL not found in src/embed/protocol.ts');
const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const info = {
  name: 'sysdynlab-embed',
  protocol,
  version: process.env.SYSDYNLAB_VERSION ?? pkg.version,
  commit: git('rev-parse', 'HEAD'),
};
writeFileSync(`${dist}sysdynlab-embed.json`, `${JSON.stringify(info, null, 2)}\n`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// the same bytes for the same files: no owner, fixed times, sorted names
execFileSync('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', '--mtime=@0', '-I', 'gzip -n', '-cf', `${out}sysdynlab-embed.tar.gz`, '-C', dist, '.'], {
  stdio: 'inherit',
});
console.log(`${out}sysdynlab-embed.tar.gz`, info);
