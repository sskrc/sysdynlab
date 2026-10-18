import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import type { Connector, FlowElement, GraphElement, SketchElement, Variable } from '@webvensim/model';
import { useEditor, useModel, usePeers, useSessionState } from '../session/hooks';
import { useUI, type Tool, type Viewport } from '../state/uiStore';
import { useSim } from '../sim/simStore';
import type { ClipboardData } from '../session/actions';
import {
  boxContains,
  connectorGeometry,
  elementGeometry,
  flowGeometry,
  insideShape,
  normalizeBox,
  shapeCenter,
  unionBox,
  type Box,
  type ElementGeometry,
  type FlowGeom,
  type Pt,
  type Shape,
} from './geometry';
import { AuxNode, CloudNode, CommentNode, ConnectorEdge, FlowPipe, FlowValve, StockNode } from './nodes';
import { InlineEditor } from './InlineEditor';
import { CanvasContextMenu, type ContextTarget } from './CanvasContextMenu';
import { RemoteCursors } from './RemoteCursors';
import { AliasPicker } from './AliasPicker';
import { ConstantSliders } from './ConstantSliders';
import { DiagramChart } from './DiagramChart';
import { canvasCommands } from './commands';

const GRID = 20;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const GESTURE_EVENTS = ['gesturestart', 'gesturechange', 'gestureend'] as const;

const geomCache = new WeakMap<SketchElement, { name?: string; g: ElementGeometry }>();
function geomOf(el: SketchElement, name: string | undefined): ElementGeometry {
  const c = geomCache.get(el);
  if (c && c.name === name) return c.g;
  const g = elementGeometry(el, name);
  geomCache.set(el, { name, g });
  return g;
}

const flowCache = new WeakMap<FlowElement, { a: Shape | null; b: Shape | null; g: FlowGeom }>();
function flowGeomOf(el: FlowElement, a: Shape | null, b: Shape | null): FlowGeom {
  const c = flowCache.get(el);
  if (c && c.a === a && c.b === b) return c.g;
  const g = flowGeometry(el, a, b);
  flowCache.set(el, { a, b, g });
  return g;
}

type Drag =
  | { kind: 'pan'; sx: number; sy: number; vp0: Viewport }
  | { kind: 'marquee'; start: Pt; cur: Pt; additive: boolean; base: string[] }
  | { kind: 'move'; ids: string[]; start: Pt; anchor: Pt; applied: Pt; started: boolean; sx: number; sy: number }
  | { kind: 'curve'; id: string; started: boolean }
  | { kind: 'resize'; id: string; start: Pt; w0: number; h0: number; x0: number; y0: number; started: boolean }
  // `pending`: the button was released without dragging — the next click picks the target ("click both" mode)
  | { kind: 'connector'; from: string; cur: Pt; target: string | null; sx: number; sy: number; moved: boolean; pending?: boolean }
  | { kind: 'flow'; fromId: string | null; start: Pt; cur: Pt; target: string | null; sx: number; sy: number; moved: boolean; pending?: boolean };

const CREATE_TOOLS: Tool[] = ['stock', 'aux', 'comment', 'loop', 'graph'];
const RESIZABLE = new Set(['stock', 'graph']);

export function DiagramCanvas({ viewId }: { viewId: string }) {
  const { t } = useTranslation();
  const { session, actions } = useEditor();
  const readOnly = useSessionState((s) => s.readOnly);
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const viewElements = useModel(useCallback((m) => Object.values(m.elements).filter((e) => e.view === viewId), [viewId]));
  const viewConnectors = useModel(useCallback((m) => Object.values(m.connectors).filter((c) => c.view === viewId), [viewId]));
  const variables = useModel((m) => m.variables);

  const { tool, toolLocked, selection, renaming, showGrid, snapToGrid, showSparklines, highlight, aliasPicker } = useUI(
    useShallow((s) => ({
      tool: s.tool,
      toolLocked: s.toolLocked,
      selection: s.selection,
      renaming: s.renaming,
      showGrid: s.showGrid,
      snapToGrid: s.snapToGrid,
      showSparklines: s.showSparklines,
      highlight: s.highlight,
      aliasPicker: s.aliasPicker,
    })),
  );
  const viewport = useUI((s) => s.viewports[viewId]) ?? { x: 0, y: 0, zoom: 1 };
  const { byVar, current, outputsByVar, synthesim, constants } = useSim(
    useShallow((s) => ({ byVar: s.byVar, current: s.current, outputsByVar: s.outputsByVar, synthesim: s.synthesim, constants: s.constants })),
  );
  // constants get a slider instead of a (flat) behavior graph in SyntheSim
  const constVarIds = useMemo(() => new Set(constants.filter((c) => !c.subscripts.length).map((c) => c.varId)), [constants]);
  const peers = usePeers();

  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const [spaceDown, setSpaceDown] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; world: Pt; target: ContextTarget } | null>(null);
  const lastPointerWorld = useRef<Pt | null>(null);
  const vpRef = useRef(viewport);
  vpRef.current = viewport;

  /* ------------------------------------------------------------ geometry */

  const elById = useMemo(() => new Map(viewElements.map((e) => [e.id, e])), [viewElements]);
  const geoms = useMemo(() => {
    const m = new Map<string, ElementGeometry>();
    for (const el of viewElements) m.set(el.id, geomOf(el, 'varId' in el ? variables[el.varId]?.name : undefined));
    return m;
  }, [viewElements, variables]);
  const flowGeoms = useMemo(() => {
    const m = new Map<string, FlowGeom>();
    for (const el of viewElements) {
      if (el.type !== 'flow') continue;
      m.set(el.id, flowGeomOf(el, geoms.get(el.from)?.shape ?? null, geoms.get(el.to)?.shape ?? null));
    }
    return m;
  }, [viewElements, geoms]);

  const selectedSet = useMemo(() => new Set(selection), [selection]);
  const highlightVars = useMemo(() => new Set(highlight?.varIds ?? []), [highlight]);

  const remoteSel = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of peers) if (p.view === viewId) for (const id of p.selection ?? []) m.set(id, p.user.color);
    return m;
  }, [peers, viewId]);

  /* ----------------------------------------------------------- viewport */

  const setViewport = useCallback(
    (vp: Viewport) => {
      useUI.getState().setViewport(viewId, vp);
    },
    [viewId],
  );

  const toWorld = useCallback((clientX: number, clientY: number): Pt => {
    const r = svgRef.current!.getBoundingClientRect();
    const vp = vpRef.current;
    return { x: (clientX - r.left - vp.x) / vp.zoom, y: (clientY - r.top - vp.y) / vp.zoom };
  }, []);

  const contentBounds = useCallback((): Box | null => {
    let b: Box | null = null;
    for (const g of geoms.values()) b = b ? unionBox(b, g.bounds) : g.bounds;
    return b;
  }, [geoms]);

  const fit = useCallback(
    (maxZoom = 1.25) => {
      const el = svgRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const b = contentBounds();
      if (!b || r.width < 10) {
        setViewport({ x: r.width / 2, y: r.height / 2, zoom: 1 });
        return;
      }
      const pad = 48;
      const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, (r.width - pad * 2) / Math.max(b.w, 1), (r.height - pad * 2) / Math.max(b.h, 1)));
      setViewport({ x: r.width / 2 - (b.x + b.w / 2) * zoom, y: r.height / 2 - (b.y + b.h / 2) * zoom, zoom });
    },
    [contentBounds, setViewport],
  );

  const zoomAt = useCallback(
    (factor: number, sx?: number, sy?: number) => {
      const el = svgRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const px = sx ?? r.width / 2;
      const py = sy ?? r.height / 2;
      // the store, not vpRef: a pan applied in the same frame has not been rendered yet
      const vp = useUI.getState().viewports[viewId] ?? vpRef.current;
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, vp.zoom * factor));
      const wx = (px - vp.x) / vp.zoom;
      const wy = (py - vp.y) / vp.zoom;
      setViewport({ x: px - wx * zoom, y: py - wy * zoom, zoom });
    },
    [viewId, setViewport],
  );

  const reveal = useCallback(
    (elementId: string) => {
      const g = geoms.get(elementId);
      const el = svgRef.current;
      if (!g || !el) return;
      const r = el.getBoundingClientRect();
      const vp = vpRef.current;
      const zoom = Math.max(vp.zoom, 0.8);
      const cx = g.bounds.x + g.bounds.w / 2;
      const cy = g.bounds.y + g.bounds.h / 2;
      setViewport({ x: r.width / 2 - cx * zoom, y: r.height / 2 - cy * zoom, zoom });
    },
    [geoms, setViewport],
  );

  // initial fit when the view has no stored viewport
  const fittedRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (fittedRef.current === viewId) return;
    if (!useUI.getState().viewports[viewId]) fit(1);
    fittedRef.current = viewId;
  }, [viewId, fit]);

  // An empty view follows the first content that arrives from elsewhere (a collaborator, or an
  // AI assistant building the model through the API) until the user works with the canvas.
  const followRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    followRef.current = geoms.size === 0 ? viewId : null;
    // only when the view changes: later content is what is followed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewId]);
  useEffect(() => {
    if (followRef.current !== viewId || geoms.size === 0) return;
    followRef.current = null;
    fit(1);
  }, [geoms, viewId, fit]);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const stop = () => (followRef.current = null);
    el.addEventListener('pointerdown', stop, true);
    el.addEventListener('wheel', stop, true);
    return () => {
      el.removeEventListener('pointerdown', stop, true);
      el.removeEventListener('wheel', stop, true);
    };
  }, []);

  useEffect(() => {
    canvasCommands.current = {
      fit: () => fit(),
      zoomIn: () => zoomAt(1.2),
      zoomOut: () => zoomAt(1 / 1.2),
      zoomTo: (z: number) => zoomAt(z / vpRef.current.zoom),
      viewCenter: () => {
        const r = svgRef.current?.getBoundingClientRect();
        const vp = vpRef.current;
        return r ? { x: (r.width / 2 - vp.x) / vp.zoom, y: (r.height / 2 - vp.y) / vp.zoom } : { x: 0, y: 0 };
      },
      reveal,
      svg: () => svgRef.current,
      contentBounds,
    };
    return () => {
      canvasCommands.current = null;
    };
  }, [fit, zoomAt, reveal, contentBounds]);

  // wheel / two-finger scroll: pan; ctrl/meta + wheel and touchpad pinch: zoom.
  // Listens on the container so a pinch over a slider or label zooms the diagram too.
  // Events are accumulated and applied once per frame, so zooming keeps up with the fingers.
  useEffect(() => {
    const el = containerRef.current;
    const svg = svgRef.current;
    if (!el || !svg) return;
    let frame = 0;
    let zoomBy = 1;
    let panX = 0;
    let panY = 0;
    let at = { x: 0, y: 0 };
    let gestureScale = 0; // Safari pinch in progress (its last scale), 0 otherwise
    const flush = () => {
      frame = 0;
      if (panX || panY) {
        const vp = useUI.getState().viewports[viewId] ?? vpRef.current;
        setViewport({ ...vp, x: vp.x - panX, y: vp.y - panY });
      }
      if (zoomBy !== 1) {
        const r = svg.getBoundingClientRect();
        zoomAt(zoomBy, at.x - r.left, at.y - r.top);
      }
      zoomBy = 1;
      panX = panY = 0;
    };
    const schedule = (x: number, y: number) => {
      at = { x, y };
      frame ||= requestAnimationFrame(flush);
    };
    const onWheel = (e: WheelEvent) => {
      const zoom = e.ctrlKey || e.metaKey;
      // lists inside overlays (alias picker, ...) scroll as usual
      if (!zoom && !svg.contains(e.target as Node) && scrollsItself(e.target as Element, el)) return;
      e.preventDefault();
      if (zoom) {
        if (!gestureScale) zoomBy *= wheelZoomFactor(e);
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        panX += (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k;
        panY += (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
      }
      schedule(e.clientX, e.clientY);
    };
    // Safari reports a touchpad pinch as gesture events instead of ctrl+wheel
    const onGesture = (ev: Event) => {
      const e = ev as Event & { scale: number; clientX: number; clientY: number };
      e.preventDefault();
      if (e.type === 'gestureend') {
        gestureScale = 0;
        return;
      }
      if (e.type === 'gesturechange' && gestureScale) zoomBy *= e.scale / gestureScale;
      gestureScale = e.scale || 1;
      schedule(e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    for (const type of GESTURE_EVENTS) el.addEventListener(type, onGesture);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('wheel', onWheel);
      for (const type of GESTURE_EVENTS) el.removeEventListener(type, onGesture);
    };
  }, [viewId, zoomAt, setViewport]);

  /* ------------------------------------------------------------ presence */

  const lastPresence = useRef(0);
  const updateCursor = (p: Pt | null) => {
    const now = performance.now();
    if (p && now - lastPresence.current < 40) return;
    lastPresence.current = now;
    session.setPresence({ view: viewId, cursor: p ? { x: Math.round(p.x), y: Math.round(p.y) } : null });
  };
  useEffect(() => {
    session.setPresence({ view: viewId, selection });
  }, [session, viewId, selection]);

  /* ------------------------------------------------------------ hit test */

  const hitTarget = (e: { target: EventTarget | null }): { kind: string; id: string } | null => {
    const t = (e.target as Element | null)?.closest?.('[data-hit]') as HTMLElement | null;
    if (!t) return null;
    return { kind: t.dataset.hit!, id: t.dataset.id! };
  };

  /** Topmost element under a world point that satisfies `filter`. */
  const elementAt = (p: Pt, filter: (el: SketchElement) => boolean, exclude?: string): string | null => {
    let best: string | null = null;
    let bestArea = Infinity;
    for (const el of viewElements) {
      if (el.id === exclude || !filter(el)) continue;
      const g = geoms.get(el.id);
      if (!g) continue;
      const hit = el.type === 'flow' ? insideShape(g.shape, p, 4) : insideShape(g.shape, p, 4) || boxContains(g.bounds, { x: p.x, y: p.y, w: 0, h: 0 });
      if (!hit) continue;
      const area = g.bounds.w * g.bounds.h;
      if (area < bestArea) {
        bestArea = area;
        best = el.id;
      }
    }
    return best;
  };

  const snap = (v: number) => (snapToGrid ? Math.round(v / GRID) * GRID : v);

  /* ----------------------------------------------------- tool operations */

  const finishCreate = (ids: string[], renameId?: string) => {
    useUI.getState().select(ids);
    if (renameId) useUI.getState().setRenaming(renameId);
    if (!toolLocked) useUI.getState().setTool('select');
  };

  const createAt = (p: Pt) => {
    const x = snap(p.x);
    const y = snap(p.y);
    if (tool === 'stock' || tool === 'aux') {
      const { elementId } = actions.createVariable(tool, viewId, x, y);
      finishCreate([elementId], elementId);
    } else if (tool === 'comment') {
      const id = actions.createComment(viewId, x, y, t('defaults.comment'), 'none');
      finishCreate([id], id);
    } else if (tool === 'loop') {
      const id = actions.createComment(viewId, x, y, 'R', 'loop-cw');
      finishCreate([id], id);
    } else if (tool === 'graph') {
      // graph of the variables that were selected before (if any)
      const series = selection
        .map((id) => elById.get(id))
        .filter((el): el is SketchElement & { varId: string } => !!el && 'varId' in el)
        .map((el) => variables[el.varId]?.name)
        .filter((n): n is string => !!n);
      const id = actions.createGraph(viewId, x, y, [...new Set(series)]);
      finishCreate([id]);
      useUI.getState().set({ rightOpen: true, rightTab: 'inspect' });
    }
  };

  /* ------------------------------------------------------ pointer events */

  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    // keep focus management in our hands (the default mousedown action would
    // steal focus from editors opened by this click, e.g. the inline name editor)
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement && !containerRef.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    containerRef.current?.focus({ preventScroll: true });
    setCtxMenu(null);
    if (renaming) useUI.getState().setRenaming(null);
    const world = toWorld(e.clientX, e.clientY);
    const target = hitTarget(e);
    const vp = vpRef.current;

    if (e.button === 1 || (e.button === 0 && (tool === 'hand' || spaceDown))) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY, vp0: vp });
      return;
    }
    if (e.button !== 0) return;

    // pending click-click connector / flow
    const d0 = dragRef.current;
    if (d0 && (d0.kind === 'connector' || d0.kind === 'flow') && d0.pending) {
      finishLinkDrag(world);
      return;
    }

    if (readOnly) {
      if (target?.kind === 'element' || target?.kind === 'connector') {
        useUI.getState().select(e.shiftKey ? toggle(selection, target.id) : [target.id]);
      } else {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY, vp0: vp });
      }
      return;
    }

    if (CREATE_TOOLS.includes(tool)) {
      createAt(world);
      return;
    }
    if (tool === 'alias') {
      useUI.getState().set({ aliasPicker: { x: snap(world.x), y: snap(world.y) } });
      return;
    }
    if (tool === 'connector') {
      const src = target?.kind === 'element' ? elById.get(target.id) : undefined;
      if (src && ['stock', 'aux', 'flow', 'alias'].includes(src.type)) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ kind: 'connector', from: src.id, cur: world, target: null, sx: e.clientX, sy: e.clientY, moved: false });
      }
      return;
    }
    if (tool === 'flow') {
      const src = target?.kind === 'element' ? elById.get(target.id) : undefined;
      const fromId = src && (src.type === 'stock' || src.type === 'cloud') ? src.id : null;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ kind: 'flow', fromId, start: fromId ? shapeCenter(geoms.get(fromId)!.shape) : world, cur: world, target: null, sx: e.clientX, sy: e.clientY, moved: false });
      return;
    }

    // select tool
    if (target?.kind === 'curve') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ kind: 'curve', id: target.id, started: false });
      return;
    }
    if (target?.kind === 'resize') {
      const el = elById.get(target.id);
      if (el) {
        const g = geoms.get(el.id)!;
        const s = g.shape;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({
          kind: 'resize',
          id: el.id,
          start: world,
          w0: s.kind === 'rect' ? s.w : 80,
          h0: s.kind === 'rect' ? s.h : 48,
          x0: el.x,
          y0: el.y,
          started: false,
        });
      }
      return;
    }
    if (target?.kind === 'element') {
      let sel = selection;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        sel = toggle(selection, target.id);
        useUI.getState().select(sel);
        if (!sel.includes(target.id)) return;
      } else if (!selection.includes(target.id)) {
        sel = [target.id];
        useUI.getState().select(sel);
      }
      const ids = sel.filter((id) => elById.has(id));
      const el = elById.get(target.id)!;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ kind: 'move', ids, start: world, anchor: { x: el.x, y: el.y }, applied: { x: 0, y: 0 }, started: false, sx: e.clientX, sy: e.clientY });
      return;
    }
    if (target?.kind === 'connector') {
      useUI.getState().select(e.shiftKey ? toggle(selection, target.id) : [target.id]);
      return;
    }
    // empty canvas
    e.currentTarget.setPointerCapture(e.pointerId);
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (!additive) useUI.getState().select([]);
    setDrag({ kind: 'marquee', start: world, cur: world, additive, base: additive ? selection : [] });
  };

  const pendingMove = useRef<{ x: number; y: number } | null>(null);
  const rafRef = useRef<number | null>(null);

  const flushMove = () => {
    rafRef.current = null;
    const d = dragRef.current;
    const total = pendingMove.current;
    if (!d || d.kind !== 'move' || !total) return;
    const tx = snapToGrid ? snap(d.anchor.x + total.x) - d.anchor.x : total.x;
    const ty = snapToGrid ? snap(d.anchor.y + total.y) - d.anchor.y : total.y;
    const dx = tx - d.applied.x;
    const dy = ty - d.applied.y;
    if (dx || dy) {
      actions.moveElements(d.ids, dx, dy, d.applied.x !== 0 || d.applied.y !== 0);
      d.applied = { x: tx, y: ty };
    }
  };

  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const world = toWorld(e.clientX, e.clientY);
    lastPointerWorld.current = world;
    updateCursor(world);
    const d = dragRef.current;
    if (!d) return;
    switch (d.kind) {
      case 'pan':
        setViewport({ ...d.vp0, x: d.vp0.x + e.clientX - d.sx, y: d.vp0.y + e.clientY - d.sy });
        break;
      case 'marquee':
        setDrag({ ...d, cur: world });
        break;
      case 'move': {
        if (!d.started) {
          if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
          d.started = true;
        }
        pendingMove.current = { x: world.x - d.start.x, y: world.y - d.start.y };
        if (rafRef.current == null) rafRef.current = requestAnimationFrame(flushMove);
        break;
      }
      case 'curve':
        actions.updateConnector(d.id, { curve: { x: Math.round(world.x), y: Math.round(world.y) } }, d.started);
        d.started = true;
        break;
      case 'resize': {
        const el = elById.get(d.id);
        if (!el) return;
        // the top-left corner stays in place while the bottom-right corner follows the pointer
        const minW = el.type === 'graph' ? 160 : 30;
        const minH = el.type === 'graph' ? 100 : 20;
        const w = Math.max(minW, Math.round(d.w0 + world.x - d.start.x));
        const h = Math.max(minH, Math.round(d.h0 + world.y - d.start.y));
        const x = Math.round((d.x0 - d.w0 / 2 + w / 2) * 10) / 10;
        const y = Math.round((d.y0 - d.h0 / 2 + h / 2) * 10) / 10;
        actions.updateElement(d.id, { w, h, x, y }, d.started);
        d.started = true;
        break;
      }
      case 'connector': {
        const moved = d.moved || (!d.pending && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4);
        const tgt = elementAt(world, (el) => ['stock', 'aux', 'flow'].includes(el.type), d.from);
        setDrag({ ...d, cur: world, moved, target: tgt && actions.canConnect(d.from, tgt) ? tgt : null });
        break;
      }
      case 'flow': {
        const moved = d.moved || (!d.pending && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4);
        const tgt = elementAt(world, (el) => el.type === 'stock' || el.type === 'cloud', d.fromId ?? undefined);
        setDrag({ ...d, cur: world, moved, target: tgt });
        break;
      }
    }
  };

  const finishLinkDrag = (world: Pt) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === 'connector') {
      const tgt = d.target ?? elementAt(world, (el) => ['stock', 'aux', 'flow'].includes(el.type), d.from);
      if (tgt && actions.canConnect(d.from, tgt)) {
        const id = actions.createConnector(d.from, tgt, defaultCurve(elById.get(d.from)!, elById.get(tgt)!));
        if (id) useUI.getState().select([id]);
        if (!toolLocked) useUI.getState().setTool('select');
      } else if (tgt) {
        toast.message(t('canvas.cannotConnect'));
      }
    } else if (d.kind === 'flow') {
      const tgt = d.target ?? elementAt(world, (el) => el.type === 'stock' || el.type === 'cloud', d.fromId ?? undefined);
      const from = d.fromId ? { elementId: d.fromId } : { x: snap(d.start.x), y: snap(d.start.y) };
      const to = tgt ? { elementId: tgt } : { x: snap(world.x), y: snap(world.y) };
      const res = actions.createFlow(viewId, from, to);
      if (res) {
        useUI.getState().select([res.elementId]);
        useUI.getState().setRenaming(res.elementId);
        if (!toolLocked) useUI.getState().setTool('select');
      }
    }
    setDrag(null);
  };

  const onPointerUp = (e: RPointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const world = toWorld(e.clientX, e.clientY);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    switch (d.kind) {
      case 'marquee': {
        const box = normalizeBox(d.start, world);
        if (box.w < 2 && box.h < 2) break;
        const ids = new Set(d.base);
        for (const el of viewElements) {
          const g = geoms.get(el.id);
          if (g && boxContains(box, g.bounds)) ids.add(el.id);
        }
        for (const c of viewConnectors) if (ids.has(c.from) && ids.has(c.to)) ids.add(c.id);
        useUI.getState().select([...ids]);
        break;
      }
      case 'move': {
        if (rafRef.current != null) {
          cancelAnimationFrame(rafRef.current);
          flushMove();
        }
        if (d.started) {
          actions.endStep();
          // dropping a cloud onto a stock connects the pipe
          if (d.ids.length === 1) {
            const el = elById.get(d.ids[0]);
            if (el?.type === 'cloud') {
              const stock = elementAt(world, (o) => o.type === 'stock', el.id);
              if (stock) {
                for (const f of viewElements) {
                  if (f.type !== 'flow') continue;
                  if (f.from === el.id) actions.reconnectFlow(f.id, 'from', { elementId: stock });
                  else if (f.to === el.id) actions.reconnectFlow(f.id, 'to', { elementId: stock });
                }
              }
            }
          }
        }
        break;
      }
      case 'curve':
      case 'resize':
        actions.endStep();
        break;
      case 'connector':
      case 'flow':
        if (!d.moved) {
          setDrag({ ...d, pending: true }); // click-click mode: wait for the second click
          return;
        }
        finishLinkDrag(world);
        return;
    }
    setDrag(null);
  };

  /** Touch/pen interactions can be cancelled by the browser: end any drag cleanly. */
  const onPointerCancel = () => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === 'move' && rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (d.kind === 'move' || d.kind === 'curve' || d.kind === 'resize') actions.endStep();
    setDrag(null);
  };

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (readOnly) return;
    // pointer capture retargets click/dblclick to the <svg>, so hit-test by position
    const target = hitTarget({ target: document.elementFromPoint(e.clientX, e.clientY) });
    if (target?.kind === 'curve') {
      actions.updateConnector(target.id, { curve: undefined });
      return;
    }
    if (target?.kind === 'element') {
      const el = elById.get(target.id);
      if (el?.type === 'graph') {
        useUI.getState().select([el.id]);
        useUI.getState().set({ rightOpen: true, rightTab: 'inspect' });
      } else if (el && el.type !== 'cloud') {
        useUI.getState().select([el.id]);
        useUI.getState().setRenaming(el.id);
      }
      return;
    }
    if (!target && tool === 'select') {
      const world = toWorld(e.clientX, e.clientY);
      const { elementId } = actions.createVariable('aux', viewId, snap(world.x), snap(world.y));
      useUI.getState().select([elementId]);
      useUI.getState().setRenaming(elementId);
    }
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const target = hitTarget(e);
    const r = containerRef.current!.getBoundingClientRect();
    const world = toWorld(e.clientX, e.clientY);
    let ctx: ContextTarget = { kind: 'canvas' };
    if (target?.kind === 'element' || target?.kind === 'connector') {
      if (!selection.includes(target.id)) useUI.getState().select([target.id]);
      ctx = { kind: target.kind, id: target.id };
    }
    setCtxMenu({ x: e.clientX - r.left, y: e.clientY - r.top, world, target: ctx });
  };

  /* ------------------------------------------------------------ keyboard */

  const clipboardRef = useRef<ClipboardData | null>(null);

  useEffect(() => {
    const isTyping = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t) return false;
      return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || !!t.closest?.('.cm-editor');
    };
    // Shortcuts work anywhere except in text fields, open dialogs/menus and widgets that use the keyboard themselves.
    const inScope = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t || t === document.body || containerRef.current?.contains(t)) return true;
      if (t.closest('[role=dialog],[role=menu],[role=listbox],[role=tablist],[role=radiogroup],[role=slider]')) return false;
      return t.tagName === 'BUTTON' || t.tagName === 'A';
    };
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || !inScope(e)) return;
      const mod = e.ctrlKey || e.metaKey;
      const ui = useUI.getState();
      const sel = ui.selection;
      if (e.key === ' ' && !e.repeat) {
        setSpaceDown(true);
        e.preventDefault();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) actions.redo();
        else actions.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        actions.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        ui.select([...viewElements.map((x) => x.id), ...viewConnectors.map((c) => c.id)]);
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const data = actions.copy(sel);
        if (data && !readOnly) ui.select(actions.paste(data, viewId, 24, 24));
        return;
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        zoomAt(1.2);
        return;
      }
      if (mod && e.key === '-') {
        e.preventDefault();
        zoomAt(1 / 1.2);
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        fit();
        return;
      }
      if (mod) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length && !readOnly) {
        e.preventDefault();
        actions.deleteItems(sel);
        ui.select([]);
        return;
      }
      if (e.key === 'Escape') {
        if (dragRef.current) setDrag(null);
        else if (ui.tool !== 'select') ui.setTool('select');
        else ui.select([]);
        ui.set({ highlight: null, aliasPicker: null });
        return;
      }
      if ((e.key === 'F2' || e.key === 'Enter') && sel.length === 1 && elById.has(sel[0]) && elById.get(sel[0])!.type !== 'graph' && !readOnly) {
        e.preventDefault();
        ui.setRenaming(sel[0]);
        return;
      }
      if (e.key.startsWith('Arrow') && sel.length && !readOnly) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        actions.moveElements(sel.filter((id) => elById.has(id)), dx, dy, e.repeat);
        return;
      }
      const toolKeys: Record<string, Tool> = { v: 'select', h: 'hand', s: 'stock', f: 'flow', a: 'aux', c: 'connector', g: 'alias', t: 'comment', l: 'loop', p: 'graph' };
      const tk = toolKeys[e.key.toLowerCase()];
      if (tk && !e.altKey && !(readOnly && tk !== 'select' && tk !== 'hand')) {
        ui.setTool(tk);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') setSpaceDown(false);
    };
    const onBlur = () => setSpaceDown(false);
    const onCopy = (e: ClipboardEvent) => {
      if (isTyping(e) || !inScope(e)) return;
      const data = actions.copy(useUI.getState().selection);
      if (!data) return;
      e.preventDefault();
      clipboardRef.current = data;
      e.clipboardData?.setData('text/plain', JSON.stringify(data));
      e.clipboardData?.setData('application/x-webvensim', JSON.stringify(data));
    };
    const onCut = (e: ClipboardEvent) => {
      if (isTyping(e) || !inScope(e) || readOnly) return;
      onCopy(e);
      const sel = useUI.getState().selection;
      if (sel.length) {
        actions.deleteItems(sel);
        useUI.getState().select([]);
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e) || !inScope(e) || readOnly) return;
      let data: ClipboardData | null = null;
      const raw = e.clipboardData?.getData('application/x-webvensim') || e.clipboardData?.getData('text/plain');
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as ClipboardData;
          if (parsed?.kind === 'webvensim/clipboard') data = parsed;
        } catch {
          /* not ours */
        }
      }
      data ??= clipboardRef.current;
      if (!data?.elements.length) return;
      e.preventDefault();
      // paste centered on the pointer (or offset)
      let dx = 24;
      let dy = 24;
      const p = lastPointerWorld.current;
      if (p) {
        const xs = data.elements.map((x) => x.x);
        const ys = data.elements.map((x) => x.y);
        dx = snap(p.x - (Math.min(...xs) + Math.max(...xs)) / 2);
        dy = snap(p.y - (Math.min(...ys) + Math.max(...ys)) / 2);
      }
      useUI.getState().select(actions.paste(data, viewId, dx, dy));
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('copy', onCopy);
    window.addEventListener('cut', onCut);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('cut', onCut);
      window.removeEventListener('paste', onPaste);
    };
  });

  /* ------------------------------------------------------------- render */

  const sparkFor = (v: Variable | undefined): Float64Array | null => {
    if (!v || !showSparklines || !current) return null;
    if (synthesim && constVarIds.has(v.id)) return null;
    const outs = outputsByVar[v.id];
    if (!outs?.length) return null;
    return current.series[outs[0].key] ?? null;
  };

  const selectedConnector =
    selection.length === 1 ? viewConnectors.find((c) => c.id === selection[0]) : undefined;
  const selectedResizable =
    selection.length === 1 && RESIZABLE.has(elById.get(selection[0])?.type ?? '') ? elById.get(selection[0]) : undefined;

  const highlightedConnector = (c: Connector) => {
    if (!highlight?.varIds.length) return false;
    const a = elById.get(c.from);
    const b = elById.get(c.to);
    if (!a || !b || !('varId' in a) || !('varId' in b)) return false;
    const ids = highlight.varIds;
    for (let i = 0; i < ids.length; i++) {
      const next = ids[(i + 1) % ids.length];
      if (ids[i] === a.varId && next === b.varId) return true;
    }
    return false;
  };

  const cursor =
    drag?.kind === 'pan' ? 'grabbing' : tool === 'hand' || spaceDown ? 'grab' : tool === 'select' ? 'default' : 'crosshair';

  const z = viewport.zoom;
  const gridSize = GRID * z;

  const flows = viewElements.filter((e): e is FlowElement => e.type === 'flow');
  const others = viewElements.filter((e) => e.type !== 'flow' && e.type !== 'graph');
  // graphs and tables are drawn on top of the diagram
  const graphs = viewElements.filter((e): e is GraphElement => e.type === 'graph');

  const nodeProps = (el: SketchElement) => {
    const v = 'varId' in el ? variables[el.varId] : undefined;
    const g = geoms.get(el.id)!;
    const errs = v ? byVar[v.id] : undefined;
    return {
      el,
      geom: g,
      name: v?.name,
      kind: v?.kind,
      selected: selectedSet.has(el.id),
      error: el.type !== 'alias' && !!errs?.some((d) => d.severity === 'error'),
      undefinedEq: !!v && isUndefinedEq(v),
      highlighted: !!v && highlightVars.has(v.id),
      remoteColor: remoteSel.get(el.id),
      sparkline: el.type === 'alias' ? null : sparkFor(v),
    };
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      className="relative h-full w-full overflow-hidden bg-canvas outline-none"
      onContextMenu={onContextMenu}
      onPointerLeave={() => updateCursor(null)}
    >
      <svg
        ref={svgRef}
        className="absolute inset-0 h-full w-full touch-none select-none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={onDoubleClick}
      >
        {showGrid && (
          <>
            <defs>
              <pattern
                id={`grid-${viewId}`}
                width={gridSize}
                height={gridSize}
                patternUnits="userSpaceOnUse"
                x={viewport.x % gridSize}
                y={viewport.y % gridSize}
              >
                <circle cx={gridSize / 2} cy={gridSize / 2} r={Math.max(0.6, Math.min(1.2, z))} fill="var(--canvas-dot)" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#grid-${viewId})`} style={{ pointerEvents: 'none' }} />
          </>
        )}
        <g transform={`translate(${viewport.x},${viewport.y}) scale(${z})`}>
          {flows.map((f) => (
            <FlowPipe
              key={`pipe-${f.id}`}
              flow={f}
              g={flowGeoms.get(f.id)!}
              selected={selectedSet.has(f.id)}
              highlighted={highlightVars.has(f.varId)}
            />
          ))}
          {viewConnectors.map((c) => {
            const a = geoms.get(c.from);
            const b = geoms.get(c.to);
            if (!a || !b) return null;
            return (
              <ConnectorEdge
                key={c.id}
                conn={c}
                fromShape={a.shape}
                toShape={b.shape}
                selected={selectedSet.has(c.id)}
                highlighted={highlightedConnector(c)}
                remoteColor={remoteSel.get(c.id)}
              />
            );
          })}
          {others.map((el) => {
            const p = nodeProps(el);
            switch (el.type) {
              case 'stock':
                return <StockNode key={el.id} {...p} />;
              case 'aux':
              case 'alias':
                return <AuxNode key={el.id} {...p} />;
              case 'cloud':
                return <CloudNode key={el.id} {...p} />;
              case 'comment':
                return <CommentNode key={el.id} {...p} />;
              default:
                return null;
            }
          })}
          {flows.map((f) => (
            <FlowValve key={f.id} {...nodeProps(f)} vertical={flowGeoms.get(f.id)?.vertical ?? false} />
          ))}

          {/* handles */}
          {!readOnly && selectedConnector && (() => {
            const a = geoms.get(selectedConnector.from);
            const b = geoms.get(selectedConnector.to);
            const g = a && b ? connectorGeometry(a.shape, b.shape, selectedConnector.curve) : null;
            if (!g) return null;
            return (
              <circle
                data-hit="curve"
                data-id={selectedConnector.id}
                cx={g.mid.x}
                cy={g.mid.y}
                r={5 / z}
                fill="var(--surface)"
                stroke="var(--primary)"
                strokeWidth={1.5 / z}
                style={{ cursor: 'move' }}
              />
            );
          })()}
          {graphs.map((el) => (
            <DiagramChart key={el.id} el={el} geom={geoms.get(el.id)!} selected={selectedSet.has(el.id)} remoteColor={remoteSel.get(el.id)} />
          ))}
          {!readOnly && selectedResizable && (() => {
            const s = geoms.get(selectedResizable.id)?.shape;
            if (!s || s.kind !== 'rect') return null;
            return (
              <rect
                data-hit="resize"
                data-id={selectedResizable.id}
                x={s.cx + s.w / 2 - 4 / z}
                y={s.cy + s.h / 2 - 4 / z}
                width={8 / z}
                height={8 / z}
                rx={1.5 / z}
                fill="var(--surface)"
                stroke="var(--primary)"
                strokeWidth={1.5 / z}
                style={{ cursor: 'nwse-resize' }}
              />
            );
          })()}

          {/* previews */}
          {drag?.kind === 'marquee' && (
            <rect
              {...(() => {
                const b = normalizeBox(drag.start, drag.cur);
                return { x: b.x, y: b.y, width: b.w, height: b.h };
              })()}
              fill="var(--primary)"
              fillOpacity={0.07}
              stroke="var(--primary)"
              strokeWidth={1 / z}
              strokeDasharray={`${4 / z} ${3 / z}`}
            />
          )}
          {drag?.kind === 'connector' && (() => {
            const src = geoms.get(drag.from);
            if (!src) return null;
            const tgt = drag.target ? geoms.get(drag.target) : null;
            const end = tgt ? shapeCenter(tgt.shape) : drag.cur;
            const g = connectorGeometry(src.shape, tgt ? tgt.shape : { kind: 'circle', cx: end.x, cy: end.y, r: 0.5 });
            return (
              <g style={{ pointerEvents: 'none' }}>
                {tgt && <rect x={tgt.bounds.x - 4} y={tgt.bounds.y - 4} width={tgt.bounds.w + 8} height={tgt.bounds.h + 8} rx={5} fill="none" stroke="var(--success)" strokeWidth={1.5 / z} />}
                {g && (
                  <>
                    <path d={g.path} fill="none" stroke="var(--primary)" strokeWidth={1.4} strokeDasharray="4 3" />
                    <polygon points={g.arrow} fill="var(--primary)" />
                  </>
                )}
              </g>
            );
          })()}
          {drag?.kind === 'flow' && (drag.moved || drag.pending) && (() => {
            const tgt = drag.target ? geoms.get(drag.target) : null;
            const end = tgt ? shapeCenter(tgt.shape) : drag.cur;
            return (
              <g style={{ pointerEvents: 'none' }}>
                {tgt && <rect x={tgt.bounds.x - 4} y={tgt.bounds.y - 4} width={tgt.bounds.w + 8} height={tgt.bounds.h + 8} rx={5} fill="none" stroke="var(--success)" strokeWidth={1.5 / z} />}
                <line x1={drag.start.x} y1={drag.start.y} x2={end.x} y2={end.y} stroke="var(--primary)" strokeOpacity={0.35} strokeWidth={7} />
                <line x1={drag.start.x} y1={drag.start.y} x2={end.x} y2={end.y} stroke="var(--primary)" strokeWidth={1.2} strokeDasharray="5 4" />
              </g>
            );
          })()}
          <RemoteCursors peers={peers} viewId={viewId} zoom={z} />
        </g>
      </svg>

      {renaming && elById.has(renaming) && (
        <InlineEditor element={elById.get(renaming)!} geom={geoms.get(renaming)!} viewport={viewport} />
      )}
      <ConstantSliders elements={viewElements} geoms={geoms} viewport={viewport} />
      {aliasPicker && <AliasPicker viewId={viewId} at={aliasPicker} viewport={viewport} />}
      {ctxMenu && (
        <CanvasContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          world={ctxMenu.world}
          target={ctxMenu.target}
          viewId={viewId}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {viewElements.length === 0 && !readOnly && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="max-w-sm rounded-2xl border border-dashed border-border-strong bg-surface/70 px-6 py-5 text-center backdrop-blur-sm">
            <div className="text-sm font-medium">{t('canvas.emptyTitle')}</div>
            <div className="mt-1 text-xs leading-relaxed text-fg-muted">{t('canvas.emptyHint')}</div>
          </div>
        </div>
      )}
      {(tool === 'connector' || tool === 'flow') && (
        <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full bg-fg/85 px-3 py-1 text-xs text-bg shadow-pop">
          {tool === 'connector' ? t('canvas.hintConnector') : t('canvas.hintFlow')}
        </div>
      )}
    </div>
  );
}

/** Vensim-like gentle arc for new arrows (bulging to the left of the direction). */
function defaultCurve(a: SketchElement, b: SketchElement): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const k = Math.max(10, Math.min(40, len * 0.14)) / len;
  return { x: (a.x + b.x) / 2 - dy * k, y: (a.y + b.y) / 2 + dx * k };
}

/**
 * Zoom factor of a ctrl/meta+wheel event. Chrome and Firefox report a touchpad pinch as
 * ctrl+wheel with deltaY = -100·ln(scale), so exp(-deltaY / 100) follows the fingers exactly;
 * a mouse wheel notch (100–120px, or lines) zooms by a fixed step instead.
 */
export function wheelZoomFactor(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  if (e.deltaMode !== 0) return Math.exp(-e.deltaY * 0.05);
  if (Math.abs(e.deltaY) >= 50) return Math.exp(-e.deltaY * 0.0022);
  return Math.exp(-e.deltaY / 100);
}

/** Whether a wheel over `target` should scroll one of its ancestors (up to `root`) instead. */
function scrollsItself(target: Element | null, root: Element): boolean {
  for (let n = target; n && n !== root; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return true;
  }
  return false;
}

function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export function isUndefinedEq(v: Variable): boolean {
  if (v.kind === 'lookup' || v.kind === 'data') return !v.lookup?.points?.length;
  if (v.kind === 'stock') return !(v.initial ?? '').trim() && !(v.elementEquations?.length);
  return !(v.equation ?? '').trim() && !v.lookup && !(v.elementEquations?.length);
}
