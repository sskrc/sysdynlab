import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, completionStatus, startCompletion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, indentLess, indentMore } from '@codemirror/commands';
import { python, pythonLanguage } from '@codemirror/lang-python';
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type * as Y from 'yjs';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { cn } from '@/lib/utils';

/** Minimal awareness interface used by y-codemirror.next. */
export interface AwarenessLike {
  doc: Y.Doc;
  on(event: 'change', fn: (...args: never[]) => void): void;
  off(event: 'change', fn: (...args: never[]) => void): void;
  getLocalState(): Record<string, unknown> | null;
  setLocalStateField(field: string, value: unknown): void;
  getStates(): Map<number, Record<string, unknown>>;
}

/**
 * y-codemirror.next keeps the text selection in the awareness field `cursor`, which the
 * diagram already uses for the mouse position. This view stores it as `textCursor` instead.
 */
export class TextCursorAwareness implements AwarenessLike {
  constructor(private readonly aw: AwarenessLike) {}

  get doc() {
    return this.aw.doc;
  }

  on(event: 'change', fn: (...args: never[]) => void) {
    this.aw.on(event, fn);
  }

  off(event: 'change', fn: (...args: never[]) => void) {
    this.aw.off(event, fn);
  }

  private map(s: Record<string, unknown> | null) {
    return s ? { ...s, cursor: s.textCursor ?? null } : s;
  }

  getLocalState() {
    return this.map(this.aw.getLocalState());
  }

  setLocalStateField(field: string, value: unknown) {
    this.aw.setLocalStateField(field === 'cursor' ? 'textCursor' : field, value);
  }

  getStates() {
    const out = new Map<number, Record<string, unknown>>();
    this.aw.getStates().forEach((s, id) => out.set(id, this.map(s)!));
    return out;
  }
}

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'oklch(0.55 0.19 310)', fontWeight: '500' },
  { tag: [tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword], color: 'oklch(0.55 0.19 310)', fontWeight: '500' },
  { tag: [tags.string, tags.special(tags.string)], color: 'oklch(0.58 0.13 150)' },
  { tag: tags.comment, color: 'var(--fg-subtle)', fontStyle: 'italic' },
  { tag: [tags.number, tags.bool, tags.null], color: 'oklch(0.6 0.15 40)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'oklch(0.55 0.16 250)' },
  { tag: tags.definition(tags.variableName), color: 'oklch(0.55 0.16 250)', fontWeight: '600' },
  { tag: [tags.className, tags.definition(tags.className)], color: 'oklch(0.6 0.14 70)', fontWeight: '600' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--fg-muted)' },
  { tag: tags.self, color: 'oklch(0.55 0.19 310)', fontStyle: 'italic' },
  { tag: tags.heading, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.link, color: 'var(--primary)', textDecoration: 'underline' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)' },
]);

export type RunMode = 'stay' | 'advance' | 'insert';

export interface CellEditorHandle {
  focus(where?: 'start' | 'end'): void;
  blur(): void;
}

export interface CellEditorProps {
  text: Y.Text;
  awareness: AwarenessLike | null;
  language: 'python' | 'markdown';
  readOnly: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  onRun(mode: RunMode): void;
  onEscape(): void;
  onFocus(): void;
  onBlur?(): void;
  /** the cursor left the editor through the first/last line */
  onNavigate(dir: -1 | 1): void;
  complete?(code: string, pos: number): Promise<{ matches: string[]; start: number; end: number }>;
}

/** CodeMirror bound to a cell's Y.Text: collaborative editing with remote selections and per-user undo. */
export const CellEditor = forwardRef<CellEditorHandle, CellEditorProps>(function CellEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const readOnlyConf = useRef(new Compartment());

  useImperativeHandle(ref, () => ({
    focus(where) {
      const v = view.current;
      if (!v) return;
      v.focus();
      if (where) v.dispatch({ selection: { anchor: where === 'start' ? 0 : v.state.doc.length } });
    },
    blur() {
      view.current?.contentDOM.blur();
    },
  }));

  useEffect(() => {
    const { text, awareness, language } = latest.current;
    const kernelCompletion = async (ctx: CompletionContext) => {
      const complete = latest.current.complete;
      if (!complete) return null;
      const before = ctx.matchBefore(/[\p{L}\p{N}_.]*$/u);
      if (!ctx.explicit && (!before || !/\.[\p{L}\p{N}_]*$|[\p{L}\p{N}_]{2,}$/u.test(before.text))) return null;
      const res = await complete(ctx.state.doc.toString(), ctx.pos);
      if (ctx.aborted || !res.matches.length) return null;
      return {
        from: res.start,
        to: res.end,
        options: res.matches.map((m) => ({ label: m, displayLabel: m.replace(/^.*\./s, '') || m, type: 'variable' })),
        validFor: /^[\p{L}\p{N}_.]*$/u,
      };
    };
    const run = (mode: RunMode) => () => {
      latest.current.onRun(mode);
      return true;
    };
    const atFirstLine = (v: EditorView) => v.state.doc.lineAt(v.state.selection.main.head).number === 1 && v.state.selection.main.empty;
    const atLastLine = (v: EditorView) =>
      v.state.doc.lineAt(v.state.selection.main.head).number === v.state.doc.lines && v.state.selection.main.empty;
    const state = EditorState.create({
      doc: text.toString(),
      extensions: [
        Prec.highest(
          keymap.of([
            { key: 'Shift-Enter', run: run('advance') },
            { key: 'Mod-Enter', run: run('stay') },
            { key: 'Alt-Enter', run: run('insert') },
            {
              key: 'Escape',
              run: (v) => {
                if (completionStatus(v.state)) return false;
                latest.current.onEscape();
                return true;
              },
            },
            {
              key: 'ArrowUp',
              run: (v) => {
                if (completionStatus(v.state) || !atFirstLine(v)) return false;
                latest.current.onNavigate(-1);
                return true;
              },
            },
            {
              key: 'ArrowDown',
              run: (v) => {
                if (completionStatus(v.state) || !atLastLine(v)) return false;
                latest.current.onNavigate(1);
                return true;
              },
            },
            {
              key: 'Tab',
              run: (v) => {
                if (acceptCompletion(v)) return true;
                const line = v.state.doc.lineAt(v.state.selection.main.head);
                const before = line.text.slice(0, v.state.selection.main.head - line.from);
                if (language === 'python' && v.state.selection.main.empty && /[\p{L}\p{N}_.]$/u.test(before)) return startCompletion(v);
                return indentMore(v);
              },
            },
            { key: 'Shift-Tab', run: indentLess },
          ]),
        ),
        keymap.of([...yUndoManagerKeymap, ...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap]),
        yCollab(text, awareness),
        language === 'python'
          ? [python(), pythonLanguage.data.of({ autocomplete: kernelCompletion }), indentUnit.of('    ')]
          : [EditorView.lineWrapping],
        // like Jupyter: completions open with Tab (or Ctrl+Space), so that Enter never picks one by surprise
        autocompletion({ activateOnTyping: false, icons: false }),
        closeBrackets(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(highlight),
        readOnlyConf.current.of([EditorState.readOnly.of(latest.current.readOnly), EditorView.editable.of(!latest.current.readOnly)]),
        latest.current.placeholder ? cmPlaceholder(latest.current.placeholder) : [],
        EditorView.domEventHandlers({
          focus: () => latest.current.onFocus(),
          blur: () => latest.current.onBlur?.(),
        }),
        EditorView.contentAttributes.of({ 'aria-label': language === 'python' ? 'Python' : 'Markdown', spellcheck: 'false' }),
      ],
    });
    const v = new EditorView({ state, parent: host.current! });
    view.current = v;
    if (latest.current.autoFocus) {
      v.focus();
      v.dispatch({ selection: { anchor: v.state.doc.length } });
    }
    return () => {
      v.destroy();
      view.current = null;
    };
    // the editor lives as long as its Y.Text
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.text, props.language]);

  useEffect(() => {
    view.current?.dispatch({
      effects: readOnlyConf.current.reconfigure([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
    });
  }, [props.readOnly]);

  return <div ref={host} className={cn('nb-editor min-w-0', props.className)} />;
});
