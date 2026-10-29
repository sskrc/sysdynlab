import { X } from 'lucide-react';
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/ui/misc';
import { useCompact, useMediaQuery } from '@/lib/media';
import { cn } from '@/lib/utils';
import { DiagramCanvas } from './canvas/DiagramCanvas';
import { notebookSplitShown, setCompactLayout, useUI } from './state/uiStore';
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
  // a phone on its side: the panel goes next to the diagram, not below it
  const sideSheet = useMediaQuery('(orientation: landscape)');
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

  // a window that became small starts with the diagram alone (and gets its panels back when large again)
  useLayoutEffect(() => setCompactLayout(compact), [compact]);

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
        <div className={cn('flex min-h-0 flex-1', !sideSheet && 'flex-col')}>
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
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
                  // above the tools; a phone on its side is low, the tour takes its width instead
                  <div className="pointer-events-none absolute inset-x-2 top-2 bottom-16 z-20 flex items-start justify-center">
                    <Onboarding className={sideSheet ? 'w-[34rem] p-3' : undefined} />
                  </div>
                )}
              </>
            )}
          </div>
          {sheet && (
            <Sheet side={sideSheet} onClose={() => useUI.getState().set(sheet === 'right' ? { rightOpen: false } : { bottomOpen: false })}>
              {sheet === 'right' ? <RightPanel /> : <ResultsPanel />}
            </Sheet>
          )}
        </div>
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
              // the tools and the tour stay inside the diagram's area, however low the window
              <div className="group relative min-w-0 flex-1 overflow-hidden">
                <DiagramCanvas viewId={viewId} />
                <div className="pointer-events-none absolute top-3 right-3 bottom-3 left-3 z-10 flex items-start">
                  <ToolPalette />
                </div>
                <div className="pointer-events-none absolute right-3 bottom-3 z-10">
                  <ZoomControls />
                </div>
                {features.tour && (
                  // next to the column of tools, or below their row
                  <div className="pointer-events-none absolute top-3 bottom-3 left-[72px] z-10 flex items-end group-has-[[data-tools-top]]:top-16 group-has-[[data-tools-top]]:left-3">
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
              {/* a low window keeps half of its height for the diagram */}
              <div style={{ height: bottomHeight, maxHeight: '50%' }} className="shrink-0 border-t border-border bg-surface">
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
 * A panel on a phone: slides up from the bottom over part of the diagram, or in from the right
 * when the phone is on its side. Its grip resizes it; pulling it almost all the way closes it.
 */
function Sheet({ side, children, onClose }: { side: boolean; children: ReactNode; onClose: () => void }) {
  const { t } = useTranslation();
  const size = useUI((s) => s.sheetSize);
  const ref = useRef<HTMLDivElement>(null);
  // the sheet's outer edge and the space it shares with the diagram
  const drag = useRef<{ edge: number; total: number } | null>(null);
  const sizeAt = (e: { clientX: number; clientY: number }) => {
    const d = drag.current!;
    return (d.edge - (side ? e.clientX : e.clientY)) / d.total;
  };
  const close = (
    <button
      className="flex size-8 items-center justify-center rounded-lg text-fg-subtle hover:bg-surface-2 hover:text-fg"
      onClick={onClose}
      aria-label={t('panels.close')}
    >
      <X className="size-4" />
    </button>
  );
  return (
    <div
      ref={ref}
      style={side ? { width: `${size * 100}%` } : { height: `${size * 100}%` }}
      className={cn(
        'relative z-20 flex shrink-0 border-border bg-surface shadow-pop',
        side ? 'min-w-0 rounded-l-2xl border-l' : 'min-h-0 flex-col rounded-t-2xl border-t',
      )}
      data-testid="sheet"
    >
      <div
        role="separator"
        aria-orientation={side ? 'vertical' : 'horizontal'}
        className={cn('flex shrink-0 touch-none items-center justify-center', side ? 'w-4 cursor-col-resize' : 'h-7 cursor-row-resize')}
        onPointerDown={(e) => {
          const box = ref.current!.getBoundingClientRect();
          const all = ref.current!.parentElement!.getBoundingClientRect();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = side ? { edge: box.right, total: all.width } : { edge: box.bottom, total: all.height };
        }}
        onPointerMove={(e) => {
          if (drag.current) useUI.getState().set({ sheetSize: clampSize(sizeAt(e), 0.2, 0.9) });
        }}
        onPointerUp={(e) => {
          if (!drag.current) return;
          if (sizeAt(e) < 0.12) onClose();
          drag.current = null;
        }}
        onPointerCancel={() => (drag.current = null)}
      >
        <div className={cn('rounded-full bg-border-strong', side ? 'h-10 w-1' : 'h-1 w-10')} />
      </div>
      {side ? (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 justify-end px-1.5 pt-1">{close}</div>
          <div className="min-h-0 flex-1">{children}</div>
        </div>
      ) : (
        <>
          <div className="absolute top-0 right-1.5 z-10">{close}</div>
          <div className="min-h-0 flex-1">{children}</div>
        </>
      )}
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
