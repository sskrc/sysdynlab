/**
 * The licenses of the npm packages the web app is built from, as one text: the built files
 * contain their code, and most of their licenses ask for the notice to go with it.
 * Lists every production dependency of @sysdynlab/web (also those tree-shaken away) and
 * Tailwind CSS, whose base styles are in the stylesheet. Written into dist/ and dist-embed/
 * by vite.config.ts.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

/** Where `name` is installed for the package in `from` (node's lookup, without `exports`). */
function find(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

export function thirdPartyLicenses() {
  const found = new Map();
  const seen = new Set();
  const visit = (dir, extra = []) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = manifest(dir);
    if (!pkg.name.startsWith('@sysdynlab/')) {
      const texts = readdirSync(dir)
        .filter((f) => /^(licen[cs]e|copying|notice)/i.test(f) && !/\.(js|json)$/i.test(f))
        .sort()
        // some packages keep them in a folder (licenses/)
        .flatMap((f) => (statSync(join(dir, f)).isDirectory() ? readdirSync(join(dir, f)).sort().map((g) => join(f, g)) : [f]))
        .map((f) => readFileSync(join(dir, f), 'utf8').trim());
      const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
      // some packages name their license only in package.json
      const text = texts.length ? texts.join('\n\n') : `License: ${pkg.license}${author ? `\nAuthor: ${author}` : ''}`;
      found.set(`${pkg.name}@${pkg.version}`, `${pkg.name} ${pkg.version} (${pkg.license})\n\n${text}`);
    }
    for (const name of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {}), ...extra]) {
      // types have no code in the build
      if (name.startsWith('@types/') || name === 'typescript') continue;
      const next = find(name, dir);
      if (next) visit(next);
      else if (pkg.dependencies?.[name]) throw new Error(`${name} (needed by ${pkg.name}) is not installed`);
    }
  };
  visit(WEB, ['tailwindcss']);
  const own = readFileSync(join(WEB, '../../LICENSE'), 'utf8').trim();
  const parts = [...found.keys()].sort().map((k) => found.get(k));
  return `SysDynLab\n\n${own}\n\n${'='.repeat(78)}\nThird-party software in this build\n\n${parts.join(`\n\n${'-'.repeat(78)}\n\n`)}\n`;
}
