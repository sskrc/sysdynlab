import { useSyncExternalStore } from 'react';

/**
 * Phones and other small screens: the editor shows the diagram (or a notebook) on the whole
 * screen, its tools along the bottom and its panels as sheets that slide up one at a time.
 * Landscape phones count too: they are wide, but far too low for the side-by-side panels.
 */
export const COMPACT_QUERY = '(max-width: 767px), (max-height: 500px) and (pointer: coarse)';
/** A finger is the main pointer: bigger handles, no hover. */
export const COARSE_QUERY = '(pointer: coarse)';

const lists = new Map<string, MediaQueryList>();
function list(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || !window.matchMedia) return null;
  let l = lists.get(query);
  if (!l) lists.set(query, (l = window.matchMedia(query)));
  return l;
}

export function mediaMatches(query: string): boolean {
  return list(query)?.matches ?? false;
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const l = list(query);
      l?.addEventListener('change', cb);
      return () => l?.removeEventListener('change', cb);
    },
    () => mediaMatches(query),
    () => false,
  );
}

export const isCompact = (): boolean => mediaMatches(COMPACT_QUERY);
export const useCompact = (): boolean => useMediaQuery(COMPACT_QUERY);
export const useCoarsePointer = (): boolean => useMediaQuery(COARSE_QUERY);
