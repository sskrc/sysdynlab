import { completionStatus } from '@codemirror/autocomplete';
import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type ViewUpdate } from '@codemirror/view';

/**
 * Inline predictions for a CodeMirror editor ("ghost text"): after a pause with the cursor
 * at the end of the text, `source` is asked for the text that would follow; it is shown in
 * grey after the cursor, never as part of the document (the editor commits its document on
 * blur). Tab (or a tap on it) accepts it, Esc hides it, typing its first letters keeps the rest.
 */

/** Returns the text to show after the current text, or null. */
export type GhostSource = (text: string, signal: AbortSignal) => Promise<string | null>;

export interface GhostOptions {
  source: () => GhostSource | undefined;
  /** tooltip of the prediction */
  title: string;
  /** label of the key hint after it */
  keyHint: string;
}

interface Ghost {
  pos: number;
  text: string;
}

const setGhost = StateEffect.define<Ghost | null>();

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (!value) return null;
    if (tr.docChanged) {
      // the user typed the start of the prediction: keep showing the rest
      let kept: Ghost | null = null;
      let changes = 0;
      tr.changes.iterChanges((fromA, toA, _fromB, toB, inserted) => {
        changes++;
        const ins = inserted.toString();
        if (fromA === value.pos && toA === fromA && ins && value.text.startsWith(ins)) kept = { pos: toB, text: value.text.slice(ins.length) };
      });
      const k = kept as Ghost | null;
      return changes === 1 && k && k.text ? k : null;
    }
    if (tr.selection && tr.state.selection.main.head !== value.pos) return null;
    return value;
  },
});

function accept(view: EditorView, onAccept?: (text: string) => void): boolean {
  const g = view.state.field(ghostField, false);
  if (!g) return false;
  onAccept?.(view.state.doc.sliceString(0, g.pos) + g.text + view.state.doc.sliceString(g.pos));
  view.dispatch({
    changes: { from: g.pos, insert: g.text },
    selection: { anchor: g.pos + g.text.length },
    effects: setGhost.of(null),
    userEvent: 'input.complete',
  });
  return true;
}

class GhostWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly title: string,
    readonly keyHint: string,
    readonly onAccept: (text: string) => void,
  ) {
    super();
  }

  override eq(other: GhostWidget) {
    return other.text === this.text;
  }

  toDOM(view: EditorView) {
    const span = document.createElement('span');
    span.className = 'cm-ai-ghost';
    span.title = this.title;
    span.setAttribute('data-testid', 'ai-ghost');
    span.textContent = this.text;
    const key = document.createElement('span');
    key.className = 'cm-ai-ghost-key';
    key.textContent = this.keyHint;
    span.append(key);
    // a finger has no Tab key: a tap on the prediction takes it
    span.addEventListener('mousedown', (e) => {
      e.preventDefault();
      accept(view, this.onAccept);
    });
    return span;
  }

  override ignoreEvent() {
    return true;
  }
}

const IDLE_MS = 700;
const EMPTY_IDLE_MS = 250;

export function ghostText(opts: GhostOptions): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | null = null;
      abort: AbortController | null = null;
      /** predictions already asked for (text -> rest) */
      cache = new Map<string, string | null>();
      /** text for which the user hid the prediction */
      dismissed: string | null = null;
      composing = false;

      constructor(readonly view: EditorView) {}

      update(u: ViewUpdate) {
        if (u.focusChanged && !u.view.hasFocus && u.state.field(ghostField)) {
          // decorations cannot change during an update
          setTimeout(() => u.view.dispatch({ effects: setGhost.of(null) }), 0);
        }
        // the list of names closed: the prediction may show now
        const listClosed = completionStatus(u.startState) !== null && completionStatus(u.state) === null;
        if (u.docChanged || u.focusChanged || u.selectionSet || listClosed) this.schedule();
        else if (this.composing && !u.view.composing) this.schedule();
        this.composing = u.view.composing;
      }

      cancel() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.abort?.abort();
        this.abort = null;
      }

      schedule() {
        this.cancel();
        const { view } = this;
        const st = view.state;
        const sel = st.selection.main;
        // while text is being composed (Japanese input), wait for the composition to end
        if (!view.hasFocus || view.composing || st.readOnly || !opts.source()) return;
        if (!sel.empty || sel.head !== st.doc.length || st.field(ghostField) || completionStatus(st) === 'active') return;
        const text = st.doc.toString();
        if (text === this.dismissed) return;
        this.timer = setTimeout(() => void this.fetch(text), text.trim() ? IDLE_MS : EMPTY_IDLE_MS);
      }

      async fetch(text: string) {
        this.timer = null;
        const source = opts.source();
        if (!source) return;
        let rest: string | null;
        if (this.cache.has(text)) rest = this.cache.get(text)!;
        else {
          const abort = new AbortController();
          this.abort = abort;
          try {
            rest = await source(text, abort.signal);
          } catch {
            return;
          } finally {
            if (this.abort === abort) this.abort = null;
          }
          if (abort.signal.aborted) return;
          this.cache.set(text, rest);
          if (this.cache.size > 30) this.cache.delete(this.cache.keys().next().value!);
        }
        const { view } = this;
        const st = view.state;
        // still the same text, the cursor at its end, and no completion list in the way
        if (!rest || !view.hasFocus || view.composing || st.doc.toString() !== text || st.selection.main.head !== text.length || completionStatus(st)) return;
        view.dispatch({ effects: setGhost.of({ pos: text.length, text: rest }) });
      }

      destroy() {
        this.cancel();
      }
    },
  );

  // an accepted prediction is complete: do not ask for more of it
  let current: EditorView | null = null;
  const onAccept = (text: string) => {
    const p = current?.plugin(plugin);
    if (p) p.dismissed = text;
  };
  return [
    ghostField,
    plugin,
    EditorView.updateListener.of((u) => {
      current = u.view;
    }),
    // the placeholder of an empty field would run into the prediction
    EditorView.editorAttributes.compute([ghostField], (st) => (st.field(ghostField) ? { class: 'cm-has-ghost' } : ({} as Record<string, string>))),
    EditorView.decorations.from(ghostField, (g) =>
      g ? Decoration.set([Decoration.widget({ widget: new GhostWidget(g.text, opts.title, opts.keyHint, onAccept), side: 1 }).range(g.pos)]) : Decoration.none,
    ),
    Prec.highest(
      keymap.of([
        {
          key: 'Tab',
          run: (view) => {
            current = view;
            return accept(view, onAccept);
          },
        },
        {
          key: 'Escape',
          run: (view) => {
            if (!view.state.field(ghostField)) return false;
            const p = view.plugin(plugin);
            if (p) p.dismissed = view.state.doc.toString();
            view.dispatch({ effects: setGhost.of(null) });
            return true;
          },
        },
      ]),
    ),
    EditorView.theme({
      '&.cm-has-ghost .cm-placeholder': { display: 'none' },
      '.cm-ai-ghost': { color: 'var(--fg-subtle)', opacity: '0.85', cursor: 'pointer' },
      '.cm-ai-ghost-key': {
        marginLeft: '6px',
        padding: '0 4px',
        border: '1px solid var(--border)',
        borderRadius: '4px',
        fontSize: '10px',
        fontFamily: 'var(--font-sans)',
        verticalAlign: '1px',
        opacity: '0.9',
      },
    }),
  ];
}
