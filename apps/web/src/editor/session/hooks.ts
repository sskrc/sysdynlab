import { createContext, useContext, useRef, useSyncExternalStore } from 'react';
import type { Model } from '@webvensim/model';
import type { EditorSession, Peer } from './collab';
import type { EditorActions } from './actions';
import type { SimController } from '../sim/simStore';
import type { NotebookController } from '../notebook/controller';
import type { EditorFeatures } from '../features';
import type { ProjectSummary } from '@/lib/api';

/** What the editor reads of the project: an embedding page makes one up for its file. */
export type EditorProject = Pick<ProjectSummary, 'id' | 'name' | 'role'>;

export interface EditorContextValue {
  session: EditorSession;
  actions: EditorActions;
  sim: SimController;
  notebooks: NotebookController;
  project: EditorProject;
  features: EditorFeatures;
}

export const EditorContext = createContext<EditorContextValue | null>(null);

export function useEditor(): EditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error('EditorContext missing');
  return ctx;
}

export function useActions(): EditorActions {
  return useEditor().actions;
}

export function useFeatures(): EditorFeatures {
  return useEditor().features;
}

export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/** Subscribes to a derived value of the model. Re-renders only when the value changes (by `eq`). */
export function useModel<T>(selector: (m: Model) => T, eq: (a: T, b: T) => boolean = shallowEqual): T {
  const { session } = useEditor();
  const store = session.store;
  const cache = useRef<{ model: Model; sel: (m: Model) => T; value: T } | null>(null);
  const getSnapshot = () => {
    const m = store.getModel();
    const c = cache.current;
    if (c && c.model === m && c.sel === selector) return c.value;
    const v = selector(m);
    if (c && eq(c.value, v)) {
      cache.current = { model: m, sel: selector, value: c.value };
      return c.value;
    }
    cache.current = { model: m, sel: selector, value: v };
    return v;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/** Re-renders on connection status / peer changes. */
export function useSessionState<T>(selector: (s: EditorSession) => T): T {
  const { session } = useEditor();
  const cache = useRef<{ v: number; value: T } | null>(null);
  const get = () => {
    const ver = session.getVersion();
    if (cache.current && cache.current.v === ver) return cache.current.value;
    const value = selector(session);
    if (cache.current && shallowEqual(cache.current.value, value)) {
      cache.current = { v: ver, value: cache.current.value };
      return cache.current.value;
    }
    cache.current = { v: ver, value };
    return value;
  };
  return useSyncExternalStore(session.subscribe, get, get);
}

export function usePeers(): Peer[] {
  return useSessionState((s) => s.peers);
}
