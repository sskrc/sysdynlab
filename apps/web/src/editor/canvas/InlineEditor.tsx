import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SketchElement } from '@sysdynlab/model';
import { useActions, useModel } from '../session/hooks';
import { useUI, type Viewport } from '../state/uiStore';
import type { ElementGeometry } from './geometry';

/** In-place editor for a variable name or a comment text. */
export function InlineEditor({ element, geom, viewport }: { element: SketchElement; geom: ElementGeometry; viewport: Viewport }) {
  const { t } = useTranslation();
  const actions = useActions();
  const variable = useModel((m) => ('varId' in element ? m.variables[element.varId] : undefined));
  const isComment = element.type === 'comment';
  const initial = isComment ? element.text : (variable?.name ?? '');
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
    // re-assert focus after the current pointer interaction has finished
    const raf = requestAnimationFrame(() => {
      if (document.activeElement !== el && !done.current) {
        el.focus({ preventScroll: true });
        el.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const close = () => {
    done.current = true;
    useUI.getState().setRenaming(null);
  };

  const commit = () => {
    if (done.current) return;
    const v = value.trim();
    if (isComment) {
      if (v !== initial) actions.updateElement(element.id, { text: v || initial });
      close();
      return;
    }
    if (!variable || !v || v === variable.name) {
      close();
      return;
    }
    const r = actions.renameVariable(variable.id, v);
    if (!r.ok) {
      setError(t(r.reason ?? 'names.invalid'));
      ref.current?.focus();
      return;
    }
    close();
  };

  const label = geom.label;
  const z = viewport.zoom;
  const w = Math.max((label?.layout.width ?? geom.bounds.w) + 28, 120);
  const cx = label ? label.x : geom.bounds.x + geom.bounds.w / 2;
  const top = label ? label.y - 4 : geom.bounds.y;
  const lines = Math.max(1, value.split('\n').length, Math.ceil((value.length * 7) / w));
  const fontSize = 12 * z;

  return (
    <div
      className="absolute z-20"
      style={{ left: viewport.x + (cx - w / 2) * z, top: viewport.y + top * z, width: w * z }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <textarea
        ref={ref}
        value={value}
        rows={Math.min(lines, 6)}
        onChange={(e) => {
          setValue(isComment ? e.target.value : e.target.value.replace(/\n/g, ' '));
          setError(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !(isComment && e.shiftKey)) {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
        onBlur={() => {
          if (!error) commit();
          else close();
        }}
        className="block w-full resize-none rounded-md border border-primary bg-surface px-1.5 py-0.5 text-center leading-tight text-fg shadow-pop outline-none"
        style={{ fontSize, minHeight: fontSize * 1.6 }}
        spellCheck={false}
      />
      {error && (
        <div className="mt-1 rounded-md bg-danger px-2 py-1 text-center text-[11px] text-white shadow-pop">{error}</div>
      )}
    </div>
  );
}
