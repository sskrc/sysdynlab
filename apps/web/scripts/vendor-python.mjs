/**
 * Copies the notebook's Python (Pyodide, the packages PySD needs, PySD's wheels and the
 * Japanese plot font) into public/python/, so that a server without internet access can
 * serve them itself. The app uses this copy automatically when it exists.
 *
 *   pnpm --filter @webvensim/web vendor:python                 # PySD, matplotlib and a few common packages
 *   pnpm --filter @webvensim/web vendor:python -- --all        # the whole Pyodide distribution (large)
 *   pnpm --filter @webvensim/web vendor:python -- seaborn ...  # more Pyodide packages
 *
 * Then build the web app as usual (`pnpm build`); public/ is copied into dist/.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const deps = JSON.parse(readFileSync(join(here, '../src/editor/notebook/kernel/python-deps.json'), 'utf8'));
const OUT = join(here, '../public/python');
const CDN = `https://cdn.jsdelivr.net/pyodide/v${deps.pyodide}/full/`;
const CORE = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];

const args = process.argv.slice(2).filter((a) => a !== '--');
const all = args.includes('--all');
const extra = args.filter((a) => !a.startsWith('--'));

async function download(url, sha256) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha256) {
    const got = createHash('sha256').update(data).digest('hex');
    if (got !== sha256) throw new Error(`${url}: checksum mismatch (expected ${sha256}, got ${got})`);
  }
  return data;
}

/** Brotli/gzip copies of compressible files, sent by the server to browsers that accept them. */
function writeCompressed(path, data) {
  writeFileSync(path, data);
  if (!/\.(wasm|mjs|js|json)$/.test(path) || data.length < 1024) return;
  writeFileSync(`${path}.br`, brotliCompressSync(data, { params: { [zlib.BROTLI_PARAM_QUALITY]: 9, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length } }));
  writeFileSync(`${path}.gz`, gzipSync(data, { level: 9 }));
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (queue.length) await fn(queue.shift());
    }),
  );
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'pyodide'), { recursive: true });
mkdirSync(join(OUT, 'wheels'), { recursive: true });
mkdirSync(join(OUT, 'fonts'), { recursive: true });

console.log(`Pyodide ${deps.pyodide} from ${CDN}`);
const lock = JSON.parse((await download(`${CDN}pyodide-lock.json`)).toString('utf8'));
for (const f of CORE) writeCompressed(join(OUT, 'pyodide', f), f === 'pyodide-lock.json' ? Buffer.from(JSON.stringify(lock)) : await download(CDN + f));

// packages and everything they depend on
const wanted = new Set();
const add = (name) => {
  const key = name.toLowerCase();
  const pkg = lock.packages[key] ?? Object.values(lock.packages).find((p) => p.name.toLowerCase() === key);
  if (!pkg) throw new Error(`Pyodide has no package "${name}"`);
  if (wanted.has(pkg.name)) return;
  wanted.add(pkg.name);
  for (const d of pkg.depends ?? []) add(d);
};
if (all) Object.values(lock.packages).forEach((p) => add(p.name));
else [...deps.bootPackages, ...deps.pysdPackages, ...deps.vendorPackages, ...extra].forEach(add);
const packages = Object.values(lock.packages).filter((p) => wanted.has(p.name));
let bytes = 0;
await pool(packages, 6, async (p) => {
  const data = await download(CDN + p.file_name, p.sha256);
  bytes += data.length;
  writeFileSync(join(OUT, 'pyodide', p.file_name), data);
});
console.log(`${packages.length} Pyodide packages (${(bytes / 1e6).toFixed(1)} MB)`);

// PySD's wheels, checked against PyPI's digests
for (const url of deps.pysdWheels) {
  const file = url.slice(url.lastIndexOf('/') + 1);
  const [name, version] = file.split('-');
  const meta = await (await fetch(`https://pypi.org/pypi/${name}/${version}/json`)).json();
  const sha256 = meta.urls.find((u) => u.filename === file)?.digests.sha256;
  if (!sha256) throw new Error(`No digest for ${file} on PyPI`);
  writeFileSync(join(OUT, 'wheels', file), await download(url, sha256));
}
console.log(`${deps.pysdWheels.length} wheels for PySD`);

const font = deps.font.slice(deps.font.lastIndexOf('/') + 1);
writeFileSync(join(OUT, 'fonts', font), await download(deps.font));

const manifest = {
  pyodide: deps.pyodide,
  wheels: deps.pysdWheels.map((u) => u.slice(u.lastIndexOf('/') + 1)),
  packages: packages.map((p) => p.name).sort(),
};
writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Done: ${OUT}${existsSync(join(here, '../dist')) ? ' (rebuild the web app to include it)' : ''}`);
