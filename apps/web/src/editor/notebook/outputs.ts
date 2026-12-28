import type { NotebookOutput } from '@sysdynlab/model';
import type { KernelOutput } from './kernel/protocol';

/** Outputs of a cell while it runs (mirrors what Jupyter front-ends do with kernel messages). */
export interface OutputState {
  outputs: NotebookOutput[];
  /** clear_output(wait=True): clear when the next output arrives */
  clearPending: boolean;
}

/** Longest stream text kept for one cell (the end is kept). */
export const MAX_STREAM_CHARS = 500_000;

/** Applies carriage returns ("\r" moves to the line start, as progress bars use it). */
export function applyCarriageReturns(text: string): string {
  if (!text.includes('\r')) return text;
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n');
}

function truncateStart(text: string, max: number, note: string): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  return `${note}\n${cut.slice(cut.indexOf('\n') + 1)}`;
}

/**
 * Appends stream text; only the last line can be rewritten by "\r", so only it is processed again.
 * `prev` never contains a "\r" (they are applied as they come), so text without one is just added:
 * searching and copying up to MAX_STREAM_CHARS for every message made long outputs freeze the page.
 */
function appendStream(prev: string, add: string): string {
  let text: string;
  if (add.includes('\r')) {
    const nl = prev.lastIndexOf('\n');
    text = prev.slice(0, nl + 1) + applyCarriageReturns(prev.slice(nl + 1) + add);
  } else {
    text = prev + add;
  }
  // trim with some slack so that a long-running stream is not cut on every message
  return text.length > MAX_STREAM_CHARS * 1.2 ? truncateStart(text, MAX_STREAM_CHARS, '…') : text;
}

export function appendOutput(state: OutputState, msg: KernelOutput): OutputState {
  if (msg.output_type === 'clear_output') {
    return msg.wait ? { ...state, clearPending: true } : { outputs: [], clearPending: false };
  }
  if (msg.output_type === 'update_display_data') {
    return {
      ...state,
      outputs: state.outputs.map((o) =>
        o.output_type === 'display_data' && o.display_id === msg.display_id ? { ...o, data: msg.data, metadata: msg.metadata ?? o.metadata } : o,
      ),
    };
  }
  const outputs = state.clearPending ? [] : state.outputs.slice();
  const last = outputs[outputs.length - 1];
  if (msg.output_type === 'stream' && last?.output_type === 'stream' && last.name === msg.name) {
    outputs[outputs.length - 1] = { ...last, text: appendStream(last.text, msg.text) };
  } else if (msg.output_type === 'stream') {
    outputs.push({ ...msg, text: appendStream('', msg.text) });
  } else {
    outputs.push(msg);
  }
  return { outputs, clearPending: false };
}

/* ------------------------------------------------------------------------ */
/* What is shared through the project document                              */
/* ------------------------------------------------------------------------ */

/** Larger values are not shared with collaborators (they stay in this browser). */
export const DOC_MAX_VALUE_CHARS = 1_500_000;
export const DOC_MAX_STREAM_CHARS = 100_000;
export const DOC_MAX_CELL_CHARS = 4_000_000;

function size(v: unknown): number {
  return typeof v === 'string' ? v.length : JSON.stringify(v ?? null).length;
}

/**
 * Outputs as stored in the shared document: very large values are replaced by a note,
 * long streams keep their end. `tooLarge` is shown instead of dropped values.
 */
export function outputsForDoc(outputs: NotebookOutput[], tooLarge: string): NotebookOutput[] {
  let total = 0;
  return outputs.map((o) => {
    if (o.output_type === 'stream') {
      const text = truncateStart(o.text, DOC_MAX_STREAM_CHARS, '…');
      total += text.length;
      return text === o.text ? o : { ...o, text };
    }
    if (o.output_type === 'error') {
      total += size(o.traceback);
      return o;
    }
    const data: Record<string, unknown> = {};
    let dropped = false;
    for (const [mime, v] of Object.entries(o.data)) {
      const n = size(v);
      if (n > DOC_MAX_VALUE_CHARS || total + n > DOC_MAX_CELL_CHARS) {
        dropped = true;
        continue;
      }
      total += n;
      data[mime] = v;
    }
    if (!dropped) return o;
    if (!Object.keys(data).some((m) => m !== 'text/plain')) data['text/plain'] = tooLarge;
    return { ...o, data };
  });
}
