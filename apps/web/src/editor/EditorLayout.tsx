import { X } from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/ui/misc';
import { useCompact } from '@/lib/media';
import { cn } from '@/lib/utils';
import { DiagramCanvas } from './canvas/DiagramCanvas';
import { notebookSplitShown, useUI } from './state/uiStore';
import { ToolPalette } from './toolbar/ToolPalette';
import { TopBar } from './toolbar/TopBar';
import { ViewTabs } from './toolbar/ViewTabs';
import { ZoomControls } from './toolbar/ZoomControls';
import { RightPanel } from './inspector/RightPanel';
import { ResultsPanel } from './results/ResultsPanel';
import { Onboarding } from './Onboarding';
import { useNotebookDoc } from './notebook/hooks';
import { useEditor, useFeatures } from './session/hooks';

const NotebookView = lazy(() => import('./notebook/NotebookView'));

export function EditorLayout() {
  const viewId = useUI((s) => s.viewId)!;
  const rightOpen = useUI((s) => s.rightOpen);
  const rightWidth = useUI((s) => s.rightWidth);
  const bottomOpen = useUI((s) => s.bottomOpen);
  const bottomHeight = useUI((s) => s.bottomHeight);
  const notebookId = useUI((s) => s.notebookId);
  const features = useFeatures();
  const compact = useCompact();
  const split = useUI((s) => notebookSplitShown(s, compact));
  const notebookWidth = useUI((s) => s.notebookWidth);
  const notebookExists = useNotebookDoc((s) => !!notebookId && s.list.some((n) => n.id === notebookId));
  const notebook = notebookExists ? notebookId : null;

  // the notebook was deleted (possibly by somebody else)
  useEffect(() => {
    if (notebookId && !notebookExists) useUI.getState().set({ notebookId: null });
  }, [notebookId, notebookExists]);

  const { session } = useEditor();
  useEffect(() => {
    session.setPresence({ layout: !notebook ? 'diagram' : split ? 'split' : 'notebook' });
  }, [session, notebook, split]);

  // a window that became small keeps one sheet
  useEffect(() => {
    if (compact && useUI.getState().rightOpen && useUI.getState().bottomOpen) useUI.getState().set({ bottomOpen: false });
  }, [compact]);

  const notebookView = notebook && (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <Spinner className="size-5 text-fg-subtle" />
        </div>
      }
    >
      <NotebookView key={notebook} nbId={notebook} />
    </Suspense>
  );

  if (compact) {
    const sheet = rightOpen ? 'right' : bottomOpen ? 'bottom' : null;
    return (
      // the page itself never zooms: the diagram has its own pinch zoom
      <div className="flex h-full flex-col overflow-hidden bg-bg [touch-action:pan-x_pan-y]">
        <TopBar />
        <div className="relative min-h-0 flex-1">
          {notebookView || (
            <>
              <DiagramCanvas viewId={viewId} />
              <div className="pointer-events-none absolute top-2 right-2 z-10">
                <ZoomControls compact />
              </div>
              <div className="pointer-events-none absolute inset-x-2 bottom-2 z-10 flex justify-center">
                <ToolPalette horizontal />
              </div>
              {features.tour && (
                <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex justify-center">
                  <Onboarding />
                </div>
              )}
            </>
          )}
        </div>
        {sheet && (
          <Sheet onClose={() => useUI.getState().set(sheet === 'right' ? { rightOpen: false } : { bottomOpen: false })}>
            {sheet === 'right' ? <RightPanel /> : <ResultsPanel />}
          </Sheet>
        )}
        <ViewTabs />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-bg [touch-action:pan-x_pan-y]">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            {(!notebook || split) && (
              <div className="relative min-w-0 flex-1">
                <DiagramCanvas viewId={viewId} />
                <div className="pointer-events-none absolute top-3 left-3 z-10">
                  <ToolPalette />
                </div>
                <div className="pointer-events-none absolute right-3 bottom-3 z-10">
                  <ZoomControls />
                </div>
                {features.tour && (
                  <div className="pointer-events-none absolute bottom-3 left-[72px] z-10">
                    <Onboarding />
                  </div>
                )}
              </div>
            )}
            {notebook && split && (
              <ResizeHandle
                direction="horizontal"
                onResize={(d) => useUI.getState().set({ notebookWidth: clampSize(notebookWidth - d, 360, window.innerWidth - 480) })}
              />
            )}
            {notebook && (
              <div style={split ? { width: notebookWidth } : undefined} className={split ? 'min-w-0 shrink-0 border-l border-border' : 'min-w-0 flex-1'}>
                {notebookView}
              </div>
            )}
          </div>
          <ViewTabs />
          {bottomOpen && (
            <>
              <ResizeHandle
                direction="vertical"
                onResize={(d) => useUI.getState().set({ bottomHeight: clampSize(bottomHeight - d, 140, window.innerHeight - 220) })}
              />
              <div style={{ height: bottomHeight }} className="shrink-0 border-t border-border bg-surface">
                <ResultsPanel />
              </div>
            </>
          )}
        </div>
        {rightOpen && (
          <>
            <ResizeHandle
              direction="horizontal"
              onResize={(d) => useUI.getState().set({ rightWidth: clampSize(rightWidth - d, 280, Math.min(720, window.innerWidth - 420)) })}
            />
            <div style={{ width: rightWidth }} className="shrink-0 border-l border-border bg-surface">
              <RightPanel />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A panel on a phone: slides up from the bottom over part of the diagram. Its grip resizes it;
 * pulling it almost all the way down closes it.
 */
function Sheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { t } = useTranslation();
  const size = useUI((s) => s.sheetSize);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ bottom: number; total: number } | null>(null);
  const sizeAt = (clientY: number) => {
    const d = drag.current!;
    return (d.bottom - clientY) / d.total;
  };
  return (
    <div
      ref={ref}
      style={{ height: `${size * 100}%` }}
      className="relative z-20 flex min-h-0 shrink-0 flex-col rounded-t-2xl border-t border-border bg-surface shadow-pop"
      data-testid="sheet"
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        className="flex h-7 shrink-0 cursor-row-resize touch-none items-center justify-center"
        onPointerDown={(e) => {
          const el = ref.current!;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { bottom: el.getBoundingClientRect().bottom, total: el.parentElement!.getBoundingClientRect().height };
        }}
        onPointerMove={(e) => {
          if (drag.current) useUI.getState().set({ sheetSize: clampSize(sizeAt(e.clientY), 0.2, 0.9) });
        }}
        onPointerUp={(e) => {
          if (!drag.current) return;
          if (sizeAt(e.clientY) < 0.12) onClose();
          drag.current = null;
        }}
        onPointerCancel={() => (drag.current = null)}
      >
        <div className="h-1 w-10 rounded-full bg-border-strong" />
      </div>
      <button
        className="absolute top-0 right-1.5 z-10 flex size-8 items-center justify-center rounded-lg text-fg-subtle hover:bg-surface-2 hover:text-fg"
        onClick={onClose}
        aria-label={t('panels.close')}
      >
        <X className="size-4" />
      </button>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

function clampSize(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

/** Drag handle between panels. Reports the cumulative delta since drag start. */
function ResizeHandle({ direction, onResize }: { direction: 'horizontal' | 'vertical'; onResize: (delta: number) => void }) {
  const start = useRef<{ pos: number; cb: (d: number) => void } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation={direction === 'horizontal' ? 'vertical' : 'horizontal'}
      className={cn(
        'group relative z-20 shrink-0',
        direction === 'horizontal' ? '-mx-1 w-2 cursor-col-resize' : '-my-1 h-2 cursor-row-resize',
      )}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { pos: direction === 'horizontal' ? e.clientX : e.clientY, cb: onResize };
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const pos = direction === 'horizontal' ? e.clientX : e.clientY;
        const d = pos - start.current.pos;
        start.current.pos = pos;
        // apply incremental deltas through the latest callback
        onResize(d);
      }}
      onPointerUp={() => (start.current = null)}
    >
      <div
        className={cn(
          'absolute bg-primary opacity-0 transition-opacity group-hover:opacity-60',
          direction === 'horizontal' ? 'inset-y-0 left-[3px] w-0.5' : 'inset-x-0 top-[3px] h-0.5',
        )}
      />
    </div>
  );
}
