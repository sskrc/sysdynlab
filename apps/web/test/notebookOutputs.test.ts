import { describe, expect, it } from 'vitest';
import type { NotebookOutput } from '@webvensim/model';
import { applyCarriageReturns, appendOutput, DOC_MAX_VALUE_CHARS, MAX_STREAM_CHARS, outputsForDoc, type OutputState } from '../src/editor/notebook/outputs';
import { parseAnsi, stripAnsi } from '../src/editor/notebook/ansi';
import type { KernelOutput } from '../src/editor/notebook/kernel/protocol';

function apply(msgs: KernelOutput[]): NotebookOutput[] {
  let s: OutputState = { outputs: [], clearPending: false };
  for (const m of msgs) s = appendOutput(s, m);
  return s.outputs;
}

describe('cell outputs', () => {
  it('merges consecutive stream text and applies carriage returns', () => {
    expect(applyCarriageReturns('a\r\nb')).toBe('a\nb');
    expect(applyCarriageReturns('10%\r50%\r100%\ndone')).toBe('100%\ndone');
    const out = apply([
      { output_type: 'stream', name: 'stdout', text: 'start\n' },
      { output_type: 'stream', name: 'stdout', text: '\r10%' },
      { output_type: 'stream', name: 'stdout', text: '\r90%' },
      { output_type: 'stream', name: 'stdout', text: '\n' },
      { output_type: 'stream', name: 'stderr', text: 'warn\n' },
    ]);
    expect(out).toEqual([
      { output_type: 'stream', name: 'stdout', text: 'start\n90%\n' },
      { output_type: 'stream', name: 'stderr', text: 'warn\n' },
    ]);
  });

  it('keeps the end of very long streams', () => {
    const line = `${'x'.repeat(99)}\n`;
    let s: OutputState = { outputs: [], clearPending: false };
    for (let i = 0; i < 8000; i++) s = appendOutput(s, { output_type: 'stream', name: 'stdout', text: line });
    const text = (s.outputs[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(MAX_STREAM_CHARS * 1.2 + 2);
    expect(text.endsWith(line)).toBe(true);
    expect(text.startsWith('…\n')).toBe(true);
  });

  it('handles clear_output(wait) and display updates', () => {
    const out = apply([
      { output_type: 'display_data', data: { 'text/plain': '1' }, display_id: 'p' },
      { output_type: 'stream', name: 'stdout', text: 'x' },
      { output_type: 'update_display_data', display_id: 'p', data: { 'text/plain': '2' } },
      { output_type: 'clear_output', wait: true },
      { output_type: 'execute_result', data: { 'text/plain': '3' }, execution_count: 1 },
    ]);
    expect(out).toEqual([{ output_type: 'execute_result', data: { 'text/plain': '3' }, execution_count: 1 }]);
    expect(apply([{ output_type: 'display_data', data: { 'text/plain': '1' }, display_id: 'p' }, { output_type: 'update_display_data', display_id: 'p', data: { 'text/plain': '2' } }])).toEqual([
      { output_type: 'display_data', data: { 'text/plain': '2' }, display_id: 'p' },
    ]);
  });

  it('does not share huge values with collaborators', () => {
    const big = 'A'.repeat(DOC_MAX_VALUE_CHARS + 1);
    const out = outputsForDoc(
      [
        { output_type: 'display_data', data: { 'image/png': big, 'text/plain': '<Figure>' } },
        { output_type: 'display_data', data: { 'image/png': 'small' } },
        { output_type: 'stream', name: 'stdout', text: 'ok' },
      ],
      'too large',
    );
    expect(out[0]).toEqual({ output_type: 'display_data', data: { 'text/plain': 'too large' } });
    expect(out[1]).toEqual({ output_type: 'display_data', data: { 'image/png': 'small' } });
    expect(out[2]).toEqual({ output_type: 'stream', name: 'stdout', text: 'ok' });
  });
});

describe('ANSI colors', () => {
  it('parses IPython traceback colors', () => {
    const s = '\u001b[31mError\u001b[39m: \u001b[1;38;5;81mdef\u001b[0m x';
    expect(parseAnsi(s)).toEqual([
      { text: 'Error', color: '#d0393a' },
      { text: ': ' },
      { text: 'def', bold: true, color: 'rgb(95,215,255)' },
      { text: ' x' },
    ]);
    expect(stripAnsi(s)).toBe('Error: def x');
    // colors meant for dark terminals fall back to the text color
    expect(parseAnsi('\u001b[38;5;255mx')[0].color).toBe('var(--fg)');
  });
});
