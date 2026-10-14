import type { Model } from '@webvensim/model';
import { parseMdl, SAMPLE_MODELS } from '@webvensim/mdl';

export interface Template {
  id: string;
  name: { en: string; ja: string };
  description: { en: string; ja: string };
  build(lang: 'en' | 'ja'): Model;
}

const DESCRIPTIONS: Record<string, { en: string; ja: string }> = {};

export const TEMPLATES: Template[] = SAMPLE_MODELS.map((s) => ({
  id: s.id,
  name: s.name,
  description: (s as { description?: { en: string; ja: string } }).description ?? DESCRIPTIONS[s.id] ?? { en: '', ja: '' },
  build: () => parseMdl(s.mdl).model,
}));
