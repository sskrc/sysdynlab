import { create } from 'zustand';

export type Tool = 'select' | 'hand' | 'stock' | 'aux' | 'flow' | 'connector' | 'alias' | 'comment' | 'loop' | 'graph';

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export type RightTab = 'inspect' | 'model' | 'analysis' | 'synthesim';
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

const PREFS_KEY = 'wv-editor-prefs-v2';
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
] as const;

export function loadUIPrefs(): void {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const prefs = JSON.parse(raw) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const k of PERSISTED) if (k in prefs) patch[k] = prefs[k];
    // the editor opens on the diagram; `notebookPanels` belong to a notebook shown alone
    const nb = prefs.notebookPanels as Partial<PanelVisibility> | undefined;
    patch.otherPanels = { bottomOpen: nb?.bottomOpen === true, rightOpen: nb?.rightOpen === true };
    activeLayout = 'diagram';
    useUI.setState({ ...patch, notebookId: null });
  } catch {
    /* ignore */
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
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
  });
}
