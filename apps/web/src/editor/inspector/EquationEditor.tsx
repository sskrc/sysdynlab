import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, syntaxHighlighting, bracketMatching } from '@codemirror/language';
import { linter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useRef } from 'react';
import { canonicalName, nameForEquation } from '@sysdynlab/model';
import { listFunctions, parseExpression, type FunctionInfo } from '@sysdynlab/engine';
import i18n, { currentLanguage } from '@/i18n';
import { ghostText, type GhostSource } from '../ai/ghost';

export interface EquationDiagnostic {
  start?: number;
  end?: number;
  message: string;
  severity: 'error' | 'warning' | 'info';
}

export interface EquationEditorProps {
  value: string;
  /** called on blur / Ctrl+Enter with the final text */
  onCommit: (value: string) => void;
  /** called on every change (for live validation) */
  onChange?: (value: string) => void;
  variableNames: string[];
  diagnostics?: EquationDiagnostic[];
  placeholder?: string;
  readOnly?: boolean;
  autoFocus?: boolean;
  minLines?: number;
  className?: string;
  /** predictions shown in grey after the cursor (the optional AI features) */
  suggest?: GhostSource;
}

let functionCache: { lang: string; fns: FunctionInfo[]; names: Set<string> } | null = null;
function functions() {
  const lang = currentLanguage();
  if (!functionCache || functionCache.lang !== lang) {
    const fns = listFunctions();
    functionCache = { lang, fns, names: new Set(fns.map((f) => canonicalName(f.name))) };
  }
  return functionCache;
}

/** Tokenizer for syntax highlighting (multi-word function names are matched first). */
function makeLanguage() {
  return StreamLanguage.define<{ inQuote: boolean }>({
    startState: () => ({ inQuote: false }),
    token(stream, state) {
      if (state.inQuote) {
        while (!stream.eol()) {
          const ch = stream.next();
          if (ch === '\\') stream.next();
          else if (ch === '"') {
            state.inQuote = false;
            break;
          }
        }
        return 'string';
      }
      if (stream.eatSpace()) return null;
      if (stream.match('"')) {
        state.inQuote = true;
        return 'string';
      }
      if (stream.match(/^:(AND|OR|NOT|NA):/i)) return 'keyword';
      if (stream.match(/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/)) return 'number';
      if (stream.match(/^[+\-*/^=<>]+/)) return 'operator';
      if (stream.match(/^[()[\],!]/)) return 'punctuation';
      // a word run (names may contain spaces)
      const m = stream.match(/^[\p{L}_$][\p{L}\p{N}_$'.&%]*(?:[ \t]+[\p{L}\p{N}_$][\p{L}\p{N}_$'.&%]*)*/u) as RegExpMatchArray | null;
      if (m) {
        const after = stream.string.slice(stream.pos);
        const word = canonicalName(m[0]);
        if (/^\s*\(/.test(after) && functions().names.has(word)) return 'function';
        if (word === 'time' || word === 'time step' || word === 'initial time' || word === 'final time') return 'atom';
        return 'variableName';
      }
      stream.next();
      return null;
    },
  });
}

const highlight = HighlightStyle.define([
  { tag: tags.function(tags.variableName), color: 'var(--primary)', fontWeight: '600' },
  { tag: tags.number, color: 'oklch(0.6 0.15 150)' },
  { tag: tags.string, color: 'oklch(0.6 0.12 60)' },
  { tag: tags.keyword, color: 'oklch(0.58 0.18 320)', fontWeight: '600' },
  { tag: tags.atom, color: 'oklch(0.58 0.15 200)', fontStyle: 'italic' },
  { tag: tags.operator, color: 'var(--fg-muted)' },
  { tag: tags.punctuation, color: 'var(--fg-subtle)' },
  { tag: tags.variableName, color: 'var(--fg)' },
]);

function completionSource(getNames: () => string[]) {
  return (ctx: CompletionContext) => {
    const word = ctx.matchBefore(/[\p{L}\p{N}_$][\p{L}\p{N}_$ ]*$/u);
    if (!word && !ctx.explicit) return null;
    // only complete the last "word run" segment after an operator/paren/comma
    let from = word ? word.from : ctx.pos;
    const text = word?.text ?? '';
    const trimmedStart = text.length - text.trimStart().length;
    from += trimmedStart;
    if (!ctx.explicit && text.trim().length < 1) return null;
    const lang = currentLanguage();
    const options: Completion[] = [];
    for (const n of getNames()) {
      options.push({ label: n, apply: nameForEquation(n), type: 'variable', boost: 2 });
    }
    for (const f of functions().fns) {
      options.push({
        label: f.name,
        type: 'function',
        detail: f.signature.replace(/^[^(]*/, ''),
        info: () => {
          const el = document.createElement('div');
          const sig = document.createElement('div');
          sig.style.fontFamily = 'var(--font-mono)';
          sig.style.fontWeight = '600';
          sig.style.marginBottom = '4px';
          sig.textContent = f.signature;
          const desc = document.createElement('div');
          desc.textContent = f.description[lang] ?? f.description.en;
          el.append(sig, desc);
          return el;
        },
        apply: (view, _c, a, b) => {
          const insert = `${f.name}()`;
          view.dispatch({ changes: { from: a, to: b, insert }, selection: { anchor: a + insert.length - 1 } });
        },
      });
    }
    for (const c of ['Time', 'TIME STEP', 'INITIAL TIME', 'FINAL TIME']) options.push({ label: c, type: 'constant' });
    return { from, options, validFor: /^[\p{L}\p{N}_$ ]*$/u };
  };
}

/** CodeMirror-based equation editor with Vensim syntax highlighting, completion and linting. */
export function EquationEditor({
  value,
  onCommit,
  onChange,
  variableNames,
  diagnostics,
  placeholder,
  readOnly,
  autoFocus,
  minLines = 2,
  className,
  suggest,
}: EquationEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const namesRef = useRef(variableNames);
  namesRef.current = variableNames;
  const diagRef = useRef(diagnostics);
  diagRef.current = diagnostics;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const readOnlyComp = useRef(new Compartment());
  const ghostComp = useRef(new Compartment());
  const suggestRef = useRef(suggest);
  suggestRef.current = suggest;
  const lastCommitted = useRef(value);
  const ghost = () => (suggestRef.current ? ghostText({ source: () => suggestRef.current, title: i18n.t('ai.ghostTitle'), keyHint: i18n.t('ai.ghostHint') }) : []);

  useEffect(() => {
    const commit = (v: EditorView) => {
      const text = v.state.doc.toString();
      if (text !== lastCommitted.current) {
        lastCommitted.current = text;
        commitRef.current(text);
      }
      return true;
    };
    const lintSource = (v: EditorView): CmDiagnostic[] => {
      const out: CmDiagnostic[] = [];
      const len = v.state.doc.length;
      const text = v.state.doc.toString();
      if (text.trim()) {
        const { errors } = parseExpression(text);
        for (const e of errors.slice(0, 3)) {
          out.push({ from: Math.min(e.start, len), to: Math.min(Math.max(e.end, e.start + 1), len), severity: 'error', message: e.message });
        }
      }
      if (!out.length && text === lastCommitted.current) {
        for (const d of diagRef.current ?? []) {
          if (d.start === undefined) continue;
          out.push({ from: Math.min(d.start, len), to: Math.min(Math.max(d.end ?? d.start + 1, d.start + 1), len), severity: d.severity, message: d.message });
        }
      }
      return out;
    };
    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        closeBrackets(),
        bracketMatching(),
        makeLanguage(),
        syntaxHighlighting(highlight),
        autocompletion({ override: [completionSource(() => namesRef.current)], icons: false, activateOnTyping: true }),
        linter(lintSource, { delay: 300 }),
        EditorView.lineWrapping,
        cmPlaceholder(placeholder ?? ''),
        readOnlyComp.current.of([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
        ghostComp.current.of(ghost()),
        keymap.of([
          { key: 'Mod-Enter', run: commit },
          { key: 'Mod-s', run: commit, preventDefault: true },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) changeRef.current?.(u.state.doc.toString());
          if (u.focusChanged && !u.view.hasFocus) commit(u.view);
        }),
        EditorView.theme({
          '&': { minHeight: `${minLines * 20 + 12}px` },
          '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '20px' },
        }),
      ],
    });
    const v = new EditorView({ state, parent: host.current! });
    view.current = v;
    if (autoFocus) {
      v.focus();
      v.dispatch({ selection: { anchor: v.state.doc.length } });
    }
    return () => {
      // commit pending edits when unmounting (e.g. selection change)
      const text = v.state.doc.toString();
      if (text !== lastCommitted.current) {
        lastCommitted.current = text;
        commitRef.current(text);
      }
      v.destroy();
      view.current = null;
    };
    // created once; value/readOnly changes are synced below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // external value changes (remote edits) when not focused
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (value !== cur && (!v.hasFocus || cur === lastCommitted.current)) {
      lastCommitted.current = value;
      v.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
    } else {
      lastCommitted.current = value;
    }
  }, [value]);

  // focus requests after mount (e.g. "Edit equation" from the context menu)
  useEffect(() => {
    const v = view.current;
    if (!autoFocus || !v) return;
    v.focus();
    v.dispatch({ selection: { anchor: v.state.doc.length } });
  }, [autoFocus]);

  useEffect(() => {
    view.current?.dispatch({
      effects: readOnlyComp.current.reconfigure([EditorState.readOnly.of(!!readOnly), EditorView.editable.of(!readOnly)]),
    });
  }, [readOnly]);

  // predictions turned on or off
  const hasSuggest = !!suggest;
  const firstGhost = useRef(true);
  useEffect(() => {
    if (firstGhost.current) {
      firstGhost.current = false;
      return;
    }
    view.current?.dispatch({ effects: ghostComp.current.reconfigure(ghost()) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSuggest]);

  return <div ref={host} className={className} />;
}

/** Inserts text at the cursor of the focused (or last) equation editor. */
export function insertIntoEditor(container: HTMLElement | null, text: string): void {
  const el = container?.querySelector('.cm-editor') as (HTMLElement & { cmView?: { view: EditorView } }) | null;
  const v = el ? EditorView.findFromDOM(el) : null;
  if (!v) return;
  const { from, to } = v.state.selection.main;
  v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
  v.focus();
}
