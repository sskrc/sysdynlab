/**
 * Frontend plugin registry.
 *
 * Plugins can add model exporters/importers, extra tabs in the results panel
 * and translations. Engine functions are registered separately in
 * `engineExtensions.ts` because they must also be loaded inside the
 * simulation worker. See docs/EXTENDING.md.
 */
import { useSyncExternalStore, type ComponentType } from 'react';
import type { Model } from '@webvensim/model';
import i18n from '@/i18n';

/** Text in several UI languages; `en` is the fallback. */
export type Localized = { en: string } & Record<string, string>;

export interface ExportContext {
  projectName: string;
}

export interface ExporterPlugin {
  id: string;
  label: Localized;
  /** file extension without dot */
  extension: string;
  mime?: string;
  export(model: Model, ctx: ExportContext): string | Blob | Promise<string | Blob>;
}

export interface ImportedModel {
  model: Model;
  warnings: { code: string; message: string; line?: number }[];
}

export interface ImporterPlugin {
  id: string;
  label: Localized;
  /** lower-case extensions without dot, e.g. ["xmile", "stmx"] */
  extensions: string[];
  import(file: { name: string; bytes: Uint8Array }): ImportedModel | Promise<ImportedModel>;
}

export interface ResultPanelPlugin {
  id: string;
  label: Localized;
  icon?: ComponentType<{ className?: string }>;
  component: ComponentType;
}

export interface WebVensimPlugin {
  id: string;
  name: string;
  exporters?: ExporterPlugin[];
  importers?: ImporterPlugin[];
  resultPanels?: ResultPanelPlugin[];
  /** i18next resources merged into the "translation" namespace, per language */
  translations?: Record<string, Record<string, unknown>>;
}

let plugins: WebVensimPlugin[] = [];
const listeners = new Set<() => void>();

export function registerPlugin(plugin: WebVensimPlugin): () => void {
  plugins = [...plugins.filter((p) => p.id !== plugin.id), plugin];
  for (const [lng, bundle] of Object.entries(plugin.translations ?? {})) {
    i18n.addResourceBundle(lng, 'translation', bundle, true, false);
  }
  listeners.forEach((l) => l());
  return () => {
    plugins = plugins.filter((p) => p !== plugin);
    listeners.forEach((l) => l());
  };
}

export function getPlugins(): WebVensimPlugin[] {
  return plugins;
}

export function usePlugins(): WebVensimPlugin[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => plugins,
  );
}

export function localized(text: Localized, lang: string): string {
  return text[lang] ?? text[lang.slice(0, 2)] ?? text.en;
}

export function findImporter(fileName: string): ImporterPlugin | undefined {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  for (const p of plugins) for (const imp of p.importers ?? []) if (imp.extensions.includes(ext)) return imp;
  return undefined;
}
