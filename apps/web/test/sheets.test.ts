import { beforeEach, describe, expect, it, vi } from 'vitest';

// a phone or a large screen, as the media queries say
let compact = false;
const storage = new Map<string, string>();
vi.stubGlobal('window', {
  matchMedia: (media: string) => ({
    media,
    get matches() {
      return compact;
    },
    addEventListener() {},
    removeEventListener() {},
  }),
});
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});

const { useUI, loadUIPrefs, startPersistingUIPrefs, notebookSplitShown, setCompactLayout } = await import('../src/editor/state/uiStore');
const PREFS = 'sdl-editor-prefs-v2';
const prefs = () => JSON.parse(storage.get(PREFS) ?? '{}') as Record<string, unknown>;

beforeEach(() => {
  storage.clear();
  compact = false;
  setCompactLayout(false);
  useUI.setState({ rightOpen: false, bottomOpen: false, notebookId: null, notebookSplit: false });
});

describe('panels on a phone', () => {
  it('are sheets: opening one closes the other', () => {
    compact = true;
    useUI.getState().set({ bottomOpen: true });
    useUI.getState().set({ rightOpen: true });
    expect(useUI.getState()).toMatchObject({ rightOpen: true, bottomOpen: false });
    useUI.getState().set({ bottomOpen: true });
    expect(useUI.getState()).toMatchObject({ rightOpen: false, bottomOpen: true });
    // both at once (Live Tuning): the side panel
    useUI.getState().set({ rightOpen: false, bottomOpen: false });
    useUI.getState().set({ rightOpen: true, bottomOpen: true });
    expect(useUI.getState()).toMatchObject({ rightOpen: true, bottomOpen: false });
  });

  it('stay side by side on a large screen', () => {
    useUI.getState().set({ rightOpen: true, bottomOpen: true });
    expect(useUI.getState()).toMatchObject({ rightOpen: true, bottomOpen: true });
  });

  it('start closed on a phone and do not overwrite the large layout’s preferences', () => {
    storage.set(PREFS, JSON.stringify({ rightOpen: true, bottomOpen: true, rightWidth: 400 }));
    compact = true;
    loadUIPrefs();
    expect(useUI.getState()).toMatchObject({ rightOpen: false, bottomOpen: false, rightWidth: 400 });
    const stop = startPersistingUIPrefs();
    useUI.getState().set({ bottomOpen: true, sheetSize: 0.7 });
    expect(prefs()).toMatchObject({ rightOpen: true, bottomOpen: true, sheetSize: 0.7 });
    stop();

    // the same preferences on a large screen
    compact = false;
    loadUIPrefs();
    expect(useUI.getState()).toMatchObject({ rightOpen: true, bottomOpen: true });
  });

  it('start closed on a phone’s first visit too (no preferences yet)', () => {
    useUI.setState({ rightOpen: true, bottomOpen: true });
    compact = true;
    loadUIPrefs();
    expect(useUI.getState()).toMatchObject({ rightOpen: false, bottomOpen: false });
  });

  it('close when a window becomes small, and come back when it is large again', () => {
    useUI.setState({ rightOpen: true, bottomOpen: false });
    compact = true;
    setCompactLayout(true);
    expect(useUI.getState()).toMatchObject({ rightOpen: false, bottomOpen: false });
    useUI.getState().set({ bottomOpen: true });
    setCompactLayout(true);
    expect(useUI.getState().bottomOpen).toBe(true);
    compact = false;
    setCompactLayout(false);
    expect(useUI.getState()).toMatchObject({ rightOpen: true, bottomOpen: false });
  });

  it('never put a notebook next to the diagram', () => {
    expect(notebookSplitShown({ notebookSplit: true })).toBe(true);
    compact = true;
    expect(notebookSplitShown({ notebookSplit: true })).toBe(false);
  });
});
