import { create } from 'zustand';
import { isCompact } from '@/lib/media';

export type Tool = 'select' | 'hand' | 'stock' | 'aux' | 'flow' | 'connector' | 'alias' | 'comment' | 'loop' | 'graph';

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export type RightTab = 'inspect' | 'model' | 'analysis' | 'liveTuning' | 'ai';
export type BottomTab = 'graph' | 'table' | 'strip' | 'runs' | 'sensitivity' | 'optimize' | `plugin:${string}`;

export interface PanelVisibility {
  bottomOpen: boolean;
  rightOpen: boolean;
}

export interface Highlight {
  varIds: string[];
  /** ordered loop (for drawing the path), optional */
  loop?: boolean;
}

interface UIState {
  tool: Tool;
  /** keep the creation tool active after creating an element (double-click on tool) */
  toolLocked: boolean;
  selection: string[];
  viewId: string | null;
  viewports: Record<string, Viewport>;
  /** element id whose name is being edited inline */
  renaming: string | null;
  /** variable whose name editor should open in the inspector */
  focusEquationOf: string | null;
  rightOpen: boolean;
  rightTab: RightTab;
  rightWidth: number;
  bottomOpen: boolean;
  bottomTab: BottomTab;
  bottomHeight: number;
  showSparklines: boolean;
  showGrid: boolean;
  snapToGrid: boolean;
  /** variables whose behavior is shown in the graph tab (keys of outputs) */
  graphVars: string[];
  /** pinned (graph keeps showing these even when selection changes) */
  graphPinned: boolean;
  highlight: Highlight | null;
  /** alias tool: pending placement position waiting for variable choice */
  aliasPicker: { x: number; y: number } | null;
  /** Python notebook shown in the main area instead of (or next to) the diagram */
  notebookId: string | null;
  /** show the diagram next to the notebook */
  notebookSplit: boolean;
  /** width of the notebook when it is next to the diagram */
  notebookWidth: number;
  /** Height of a panel shown as a sheet on a phone, as a fraction of the editor's height. */
  sheetSize: number;
  /**
   * Panel visibility of the layout that is not active: the diagram and a notebook shown alone
   * remember their own (bottomOpen / rightOpen always describe the active layout).
   */
  otherPanels: PanelVisibility;

  setTool(tool: Tool, locked?: boolean): void;
  select(ids: string[]): void;
  toggleSelect(id: string): void;
  setView(id: string): void;
  setViewport(viewId: string, vp: Viewport): void;
  setRenaming(id: string | null): void;
  set(patch: Partial<UIState>): void;
}

export const useUI = create<UIState>((set) => ({
  tool: 'select',
  toolLocked: false,
  selection: [],
  viewId: null,
  viewports: {},
  renaming: null,
  focusEquationOf: null,
  rightOpen: true,
  rightTab: 'inspect',
  rightWidth: 360,
  bottomOpen: true,
  bottomTab: 'graph',
  bottomHeight: 260,
  showSparklines: true,
  showGrid: true,
  snapToGrid: false,
  graphVars: [],
  graphPinned: false,
  highlight: null,
  aliasPicker: null,
  notebookId: null,
  notebookSplit: false,
  notebookWidth: 640,
  sheetSize: 0.5,
  otherPanels: { bottomOpen: false, rightOpen: false },

  setTool: (tool, locked = false) => set({ tool, toolLocked: locked, aliasPicker: null }),
  select: (ids) => set({ selection: ids }),
  toggleSelect: (id) =>
    set((s) => ({
      selection: s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id],
    })),
  setView: (id) => set({ viewId: id, selection: [], renaming: null }),
  setViewport: (viewId, vp) => set((s) => ({ viewports: { ...s.viewports, [viewId]: vp } })),
  setRenaming: (id) => set({ renaming: id }),
  set: (patch) => set(patch),
}));

type Layout = 'diagram' | 'notebook';
const layoutOf = (s: Pick<UIState, 'notebookId' | 'notebookSplit'>): Layout => (s.notebookId && !s.notebookSplit ? 'notebook' : 'diagram');

// switching between the diagram and a notebook shown alone swaps the panels' visibility
let activeLayout: Layout = 'diagram';
useUI.subscribe((s) => {
  const layout = layoutOf(s);
  if (layout === activeLayout) return;
  activeLayout = layout;
  useUI.setState({ bottomOpen: s.otherPanels.bottomOpen, rightOpen: s.otherPanels.rightOpen, otherPanels: { bottomOpen: s.bottomOpen, rightOpen: s.rightOpen } });
});

// On a phone the panels are sheets over the same space: opening one closes the other
useUI.subscribe((s, prev) => {
  if (!s.rightOpen || !s.bottomOpen || !isCompact()) return;
  // the one opened last stays (the side panel when both were opened at once)
  if (prev.rightOpen && !prev.bottomOpen) useUI.setState({ rightOpen: false });
  else useUI.setState({ bottomOpen: false });
});

/**
 * The large layout's panels while the editor is compact (a phone, or a window made small): the
 * compact layout starts with the diagram alone, and the large layout gets its panels back.
 */
let largePanels: PanelVisibility | null = null;

/** Follows a switch between the compact and the large layout (EditorLayout calls it when the screen changes). */
export function setCompactLayout(compact: boolean): void {
  const s = useUI.getState();
  if (compact && !largePanels) {
    largePanels = { bottomOpen: s.bottomOpen, rightOpen: s.rightOpen };
    useUI.setState({ bottomOpen: false, rightOpen: false });
  } else if (!compact && largePanels) {
    useUI.setState(largePanels);
    largePanels = null;
  }
}

/** Whether a notebook is shown next to the diagram (never on a phone: there is no room). */
export function notebookSplitShown(s: Pick<UIState, 'notebookSplit'>, compact = isCompact()): boolean {
  return s.notebookSplit && !compact;
}

const PREFS_KEY = 'sdl-editor-prefs-v2';
const PERSISTED = [
  'rightWidth',
  'bottomHeight',
  'bottomOpen',
  'rightOpen',
  'showGrid',
  'snapToGrid',
  'showSparklines',
  'notebookSplit',
  'notebookWidth',
  'sheetSize',
] as const;

export function loadUIPrefs(): void {
  let prefs: Record<string, unknown> = {};
  try {
    prefs = (JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Record<string, unknown> | null) ?? {};
  } catch {
    /* none (yet), or unreadable */
  }
  const patch: Record<string, unknown> = {};
  for (const k of PERSISTED) if (k in prefs) patch[k] = prefs[k];
  // the editor opens on the diagram; `notebookPanels` belong to a notebook shown alone
  const nb = prefs.notebookPanels as Partial<PanelVisibility> | undefined;
  patch.otherPanels = { bottomOpen: nb?.bottomOpen === true, rightOpen: nb?.rightOpen === true };
  activeLayout = 'diagram';
  largePanels = null;
  useUI.setState({ ...patch, notebookId: null });
  // a phone opens on the diagram alone, also the first time (without preferences): the panels are a tap away
  if (isCompact()) {
    setCompactLayout(true);
    useUI.setState({ otherPanels: { bottomOpen: false, rightOpen: false } });
  }
}

export function startPersistingUIPrefs(): () => void {
  return useUI.subscribe((s) => {
    try {
      const prefs: Record<string, unknown> = {};
      for (const k of PERSISTED) prefs[k] = s[k];
      const active = { bottomOpen: s.bottomOpen, rightOpen: s.rightOpen };
      const [diagram, notebook] = layoutOf(s) === 'diagram' ? [active, s.otherPanels] : [s.otherPanels, active];
      Object.assign(prefs, diagram, { notebookPanels: notebook });
      // sheets opened on a phone (or a small window) do not change the panels of the large layout
      if (isCompact()) {
        const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Record<string, unknown>;
        for (const k of ['bottomOpen', 'rightOpen', 'notebookPanels']) prefs[k] = stored[k];
      }
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
  });
}
