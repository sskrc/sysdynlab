import { createEmptyModel, type Model } from '@webvensim/model';
import { decodeMdlBytes, parseMdl } from '@webvensim/mdl';
import { findImporter, getPlugins } from '@/plugins/registry';

export interface ImportWarning {
  code: string;
  message: string;
  line?: number;
  varName?: string;
}

export interface ImportResult {
  model: Model;
  warnings: ImportWarning[];
  format: string;
}

/** Parses a Vensim .mdl file or a WebVensim JSON model. */
export async function importModelFile(file: File): Promise<ImportResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lower = file.name.toLowerCase();
  const plugin = findImporter(file.name);
  if (plugin) {
    const r = await plugin.import({ name: file.name, bytes });
    return { ...r, format: plugin.id };
  }
  if (lower.endsWith('.json') || lower.endsWith('.wvm')) {
    const text = new TextDecoder().decode(bytes);
    return { model: normalizeJsonModel(JSON.parse(text)), warnings: [], format: 'json' };
  }
  const text = decodeMdlBytes(bytes);
  const { model, warnings } = parseMdl(text);
  return { model, warnings, format: 'mdl' };
}

function normalizeJsonModel(raw: unknown): Model {
  if (!raw || typeof raw !== 'object') throw new Error('Not a WebVensim model file');
  const m = raw as Partial<Model>;
  if (!m.variables || typeof m.variables !== 'object') throw new Error('Not a WebVensim model file (missing variables)');
  const base = createEmptyModel();
  return {
    info: { ...base.info, ...(m.info ?? {}) },
    settings: { ...base.settings, ...(m.settings ?? {}) },
    variables: m.variables,
    dimensions: m.dimensions ?? {},
    views: m.views && Object.keys(m.views).length ? m.views : base.views,
    elements: m.elements ?? {},
    connectors: m.connectors ?? {},
    scenarios: m.scenarios ?? {},
    graphs: m.graphs ?? {},
  };
}

/** Value for <input type="file" accept>. Includes formats added by plugins. */
export function acceptedExtensions(): string {
  const exts = ['.mdl', '.json', '.wvm'];
  for (const p of getPlugins()) for (const imp of p.importers ?? []) exts.push(...imp.extensions.map((e) => `.${e}`));
  return [...new Set(exts)].join(',');
}
