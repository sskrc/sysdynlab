import {
  ArrowRightLeft,
  Box,
  ChartLine,
  ClipboardPaste,
  Copy,
  GitFork,
  LayoutDashboard,
  Maximize,
  MessageSquare,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Spline,
  SquareDashed,
  Timer,
  Trash2,
  Type,
  Variable as VariableIcon,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CommentElement, Polarity } from '@webvensim/model';
import { cn } from '@/lib/utils';
import { useEditor, useModel } from '../session/hooks';
import { useUI } from '../state/uiStore';
import { canvasCommands } from './commands';
import type { Pt } from './geometry';

export type ContextTarget = { kind: 'canvas' } | { kind: 'element' | 'connector'; id: string };

export function CanvasContextMenu({
  x,
  y,
  world,
  target,
  viewId,
  onClose,
}: {
  x: number;
  y: number;
  world: Pt;
  target: ContextTarget;
  viewId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { actions, session } = useEditor();
  const ref = useRef<HTMLDivElement>(null);
  // The finger that held still to open the menu is lifted over it: that is not a choice.
  // Items work after a press that starts in the menu (or from the keyboard).
  const armed = useRef(false);
  const [pos, setPos] = useState({ left: x, top: y });
  // stays inside the canvas (a phone's screen is small)
  useLayoutEffect(() => {
    const el = ref.current;
    const box = el?.parentElement;
    if (!el || !box) return;
    const m = 8;
    setPos({
      left: Math.max(m, Math.min(x, box.clientWidth - el.offsetWidth - m)),
      top: Math.max(m, Math.min(y, box.clientHeight - el.offsetHeight - m)),
    });
  }, [x, y]);
  const element = useModel((m) => (target.kind === 'element' ? m.elements[target.id] : undefined));
  const connector = useModel((m) => (target.kind === 'connector' ? m.connectors[target.id] : undefined));
  const variable = useModel((m) => (element && 'varId' in element ? m.variables[element.varId] : undefined));
  const readOnly = session.readOnly;

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const ui = useUI.getState();
  const run = (fn: () => void) => (e: React.MouseEvent) => {
    if (!armed.current && e.detail > 0) return;
    fn();
    onClose();
  };
  const items: ReactNode[] = [];
  const add = (key: string, icon: LucideIcon, label: string, fn: () => void, opts?: { danger?: boolean; shortcut?: string; active?: boolean }) =>
    items.push(<MenuItem key={key} icon={icon} label={label} onClick={run(fn)} {...opts} />);
  const sep = (key: string) => items.push(<div key={key} className="my-1 h-px bg-border" />);

  if (target.kind === 'element' && element) {
    if (variable) {
      if (!readOnly) add('rename', Pencil, t('ctx.rename'), () => ui.setRenaming(element.id), { shortcut: 'F2' });
      add('equation', VariableIcon, t('ctx.editEquation'), () =>
        ui.set({ rightOpen: true, rightTab: 'inspect', focusEquationOf: variable.id, selection: [element.id] }),
      );
      add('graph', ChartLine, t('ctx.showGraph'), () =>
        ui.set({ bottomOpen: true, bottomTab: 'graph', graphVars: [variable.id], graphPinned: true }),
      );
      if (!readOnly) {
        add('diagram-graph', LayoutDashboard, t('ctx.addGraph'), () => {
          const g = actions.createGraph(viewId, element.x + 230, element.y, [variable.name]);
          ui.select([g]);
        });
      }
      add('strip', GitFork, t('ctx.causesStrip'), () =>
        ui.set({ bottomOpen: true, bottomTab: 'strip', selection: [element.id] }),
      );
      add('causes', ArrowRightLeft, t('ctx.causesTree'), () =>
        ui.set({ rightOpen: true, rightTab: 'analysis', selection: [element.id] }),
      );
      if (element.type === 'aux' && !readOnly) {
        sep('s1');
        for (const shape of ['none', 'circle', 'box'] as const) {
          add(`shape-${shape}`, shape === 'box' ? Box : shape === 'circle' ? SquareDashed : Type, t(`ctx.shape.${shape}`), () =>
            actions.updateElement(element.id, { shape }),
          { active: (element.shape ?? 'none') === shape });
        }
      }
    } else if (element.type === 'comment' && !readOnly) {
      add('edit', Pencil, t('ctx.editText'), () => ui.setRenaming(element.id));
      sep('s1');
      const shapes: CommentElement['shape'][] = ['none', 'box', 'loop-cw', 'loop-ccw'];
      for (const shape of shapes) {
        add(`cshape-${shape}`, shape === 'loop-cw' ? RotateCw : shape === 'loop-ccw' ? RotateCcw : shape === 'box' ? Box : Type, t(`ctx.commentShape.${shape}`), () =>
          actions.updateElement(element.id, { shape }),
        { active: ((element as CommentElement).shape ?? 'none') === shape });
      }
    }
    if (!readOnly) {
      sep('s2');
      add('dup', Copy, t('ctx.duplicate'), () => {
        const data = actions.copy([element.id]);
        if (data) ui.select(actions.paste(data, viewId, 24, 24));
      }, { shortcut: 'Ctrl+D' });
      add('delete', Trash2, t('common.delete'), () => {
        actions.deleteItems(useUI.getState().selection.length ? useUI.getState().selection : [element.id]);
        ui.select([]);
      }, { danger: true, shortcut: 'Del' });
    }
  } else if (target.kind === 'connector' && connector) {
    if (!readOnly) {
      const pols: { p: Polarity; icon: LucideIcon; label: string }[] = [
        { p: '+', icon: Plus, label: t('ctx.polarity.plus') },
        { p: '-', icon: Minus, label: t('ctx.polarity.minus') },
        { p: '?', icon: Type, label: t('ctx.polarity.unknown') },
        { p: '', icon: Spline, label: t('ctx.polarity.none') },
      ];
      for (const { p, icon, label } of pols) {
        add(`pol-${p || 'none'}`, icon, label, () => actions.updateConnector(connector.id, { polarity: p || undefined }), {
          active: (connector.polarity ?? '') === p,
        });
      }
      sep('s1');
      add('delay', Timer, t('ctx.delayMark'), () => actions.updateConnector(connector.id, { delay: !connector.delay || undefined }), {
        active: !!connector.delay,
      });
      add('straight', Spline, t('ctx.straighten'), () => actions.updateConnector(connector.id, { curve: undefined }));
      sep('s2');
      add('delete', Trash2, t('common.delete'), () => {
        actions.deleteItems([connector.id]);
        ui.select([]);
      }, { danger: true, shortcut: 'Del' });
    }
  } else {
    if (!readOnly) {
      add('new-stock', Box, t('ctx.newStock'), () => {
        const r = actions.createVariable('stock', viewId, Math.round(world.x), Math.round(world.y));
        ui.select([r.elementId]);
        ui.setRenaming(r.elementId);
      });
      add('new-aux', VariableIcon, t('ctx.newVariable'), () => {
        const r = actions.createVariable('aux', viewId, Math.round(world.x), Math.round(world.y));
        ui.select([r.elementId]);
        ui.setRenaming(r.elementId);
      });
      add('new-comment', MessageSquare, t('ctx.newComment'), () => {
        const id = actions.createComment(viewId, Math.round(world.x), Math.round(world.y), t('defaults.comment'));
        ui.select([id]);
        ui.setRenaming(id);
      });
      sep('s1');
      add('paste', ClipboardPaste, t('ctx.paste'), () => {
        void navigator.clipboard
          ?.readText()
          .then((txt) => {
            const data = JSON.parse(txt);
            if (data?.kind !== 'webvensim/clipboard') return;
            const xs = data.elements.map((e: { x: number }) => e.x);
            const ys = data.elements.map((e: { y: number }) => e.y);
            const dx = world.x - (Math.min(...xs) + Math.max(...xs)) / 2;
            const dy = world.y - (Math.min(...ys) + Math.max(...ys)) / 2;
            ui.select(actions.paste(data, viewId, Math.round(dx), Math.round(dy)));
          })
          .catch(() => undefined);
      }, { shortcut: 'Ctrl+V' });
    }
    add('fit', Maximize, t('ctx.fit'), () => canvasCommands.current?.fit(), { shortcut: 'Ctrl+0' });
  }

  if (!items.length) return null;
  return (
    <div
      ref={ref}
      className="scrollbar-thin absolute z-40 max-h-[calc(100%-16px)] min-w-[210px] overflow-y-auto rounded-xl border border-border bg-surface p-1 text-sm shadow-pop"
      style={{ ...pos, animation: 'popIn 90ms ease-out' }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={() => (armed.current = true)}
      role="menu"
    >
      {items}
    </div>
  );
}

function MenuItem({
  icon: Icon,
  label,
  onClick,
  danger,
  shortcut,
  active,
}: {
  icon: LucideIcon;
  label: string;
  onClick: (e: React.MouseEvent) => void;
  danger?: boolean;
  shortcut?: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-2 pointer-coarse:py-2.5',
        danger && 'text-danger',
        active && 'bg-primary-soft text-primary hover:bg-primary-soft',
      )}
    >
      <Icon className={cn('size-4', danger ? 'text-danger' : active ? 'text-primary' : 'text-fg-muted')} />
      <span className="flex-1">{label}</span>
      {shortcut && <span className="text-[11px] text-fg-subtle pointer-coarse:hidden">{shortcut}</span>}
    </button>
  );
}
