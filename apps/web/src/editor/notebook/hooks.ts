import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import { shallowEqual, useEditor } from '../session/hooks';
import type { NotebookController } from './controller';
import type { NotebooksSnapshot } from './docStore';

export function useNotebooks(): NotebookController {
  return useEditor().notebooks;
}

/** Subscribes to a derived value of the project's notebooks (see NotebookDocStore). */
export function useNotebookDoc<T>(selector: (s: NotebooksSnapshot) => T, eq: (a: T, b: T) => boolean = shallowEqual): T {
  const store = useNotebooks().docStore;
  const cache = useRef<{ snap: NotebooksSnapshot; sel: (s: NotebooksSnapshot) => T; value: T } | null>(null);
  const get = () => {
    const snap = store.getSnapshot();
    const c = cache.current;
    if (c && c.snap === snap && c.sel === selector) return c.value;
    const v = selector(snap);
    if (c && eq(c.value, v)) {
      cache.current = { snap, sel: selector, value: c.value };
      return c.value;
    }
    cache.current = { snap, sel: selector, value: v };
    return v;
  };
  return useSyncExternalStore(store.subscribe, get, get);
}

/** Current text of a Y.Text (re-renders on every change). */
export function useYText(text: Y.Text | undefined): string {
  const [value, setValue] = useState(() => text?.toString() ?? '');
  useEffect(() => {
    if (!text) return;
    setValue(text.toString());
    const update = () => setValue(text.toString());
    text.observe(update);
    return () => text.unobserve(update);
  }, [text]);
  return value;
}
