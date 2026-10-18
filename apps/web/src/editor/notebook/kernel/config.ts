/**
 * Where the notebook's Python comes from.
 *
 * By default Pyodide (CPython compiled to WebAssembly) and its packages are
 * loaded from the jsDelivr CDN, and the few pure-Python wheels PySD needs on
 * top of Pyodide from PyPI. The browser caches them, so only the first start
 * downloads them (about 30 MB with pandas, SciPy and PySD).
 *
 * For servers without internet access, `pnpm --filter @webvensim/web vendor:python`
 * copies everything into `public/python/`; the app then uses those files
 * (detected at runtime, see `resolveKernelConfig`). Versions are pinned in python-deps.json.
 */
import type { KernelConfig } from './protocol';
import deps from './python-deps.json';

export const PYODIDE_VERSION = deps.pyodide;
export const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

/** Pyodide packages PySD imports (all part of the Pyodide distribution). */
export const PYSD_PACKAGES: string[] = deps.pysdPackages;

/** PySD and its pure-Python dependencies that Pyodide does not ship (pinned; `black` is replaced by a stub). */
export const PYSD_WHEELS: string[] = deps.pysdWheels;

/** M PLUS 1p (SIL OFL): a small TrueType font with Japanese glyphs, so that matplotlib can label plots in Japanese. */
export const FONT_URL: string = deps.font;

/** Path of the self-hosted copy (written by scripts/vendor-python.mjs). */
export const LOCAL_BASE = '/python/';

export function fileName(url: string): string {
  return url.slice(url.lastIndexOf('/') + 1);
}

let cached: Promise<Omit<KernelConfig, 'interruptBuffer'>> | null = null;

/** Uses the self-hosted copy when the server has one, the CDNs otherwise. */
export function resolveKernelConfig(): Promise<Omit<KernelConfig, 'interruptBuffer'>> {
  cached ??= (async () => {
    const cdn = { indexURL: PYODIDE_CDN, pysdWheels: PYSD_WHEELS, pysdPackages: PYSD_PACKAGES, fontUrl: FONT_URL };
    try {
      const res = await fetch(`${LOCAL_BASE}manifest.json`, { cache: 'no-cache' });
      // the SPA fallback answers unknown paths with index.html
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return cdn;
      const manifest = (await res.json()) as { pyodide?: string; wheels?: string[] };
      // a copy made for other versions is not used
      if (manifest.pyodide !== PYODIDE_VERSION || manifest.wheels?.join() !== PYSD_WHEELS.map(fileName).join()) return cdn;
      const base = new URL(LOCAL_BASE, location.href).href;
      return {
        indexURL: `${base}pyodide/`,
        pysdWheels: PYSD_WHEELS.map((u) => `${base}wheels/${fileName(u)}`),
        pysdPackages: PYSD_PACKAGES,
        fontUrl: `${base}fonts/${fileName(FONT_URL)}`,
      };
    } catch {
      return cdn;
    }
  })();
  return cached;
}
