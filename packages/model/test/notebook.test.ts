import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  cellsFromIpynb,
  createNotebook,
  getCellSource,
  getCells,
  getNotebook,
  insertCell,
  listNotebooks,
  nameForEquation,
  notebookToIpynb,
  notebookToPython,
  orderBetween,
  readNotebook,
  type NotebookOutput,
} from '../src';

describe('notebooks in the Y.Doc', () => {
  it('creates, reads and orders cells', () => {
    const doc = new Y.Doc();
    const id = createNotebook(doc, {
      name: 'Analysis',
      cells: [
        { type: 'markdown', source: '# Title' },
        { type: 'code', source: 'x = 1' },
      ],
    });
    const nb = getNotebook(doc, id)!;
    const first = readNotebook(nb).cells;
    expect(first.map((c) => c.type)).toEqual(['markdown', 'code']);
    // insert between the two cells
    const mid = insertCell(nb, { type: 'code', source: 'y = 2' }, orderBetween(first[0].order, first[1].order));
    const cells = readNotebook(nb).cells;
    expect(cells.map((c) => c.source)).toEqual(['# Title', 'y = 2', 'x = 1']);
    expect(cells[1].id).toBe(mid);
    expect(listNotebooks(doc)).toMatchObject([{ id, name: 'Analysis', order: 1 }]);
  });

  it('syncs concurrent source edits between documents', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    const id = createNotebook(a, { name: 'N', cells: [{ type: 'code', source: 'print(1)' }] });
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const cellA = [...getCells(getNotebook(a, id)!).values()][0];
    const cellB = [...getCells(getNotebook(b, id)!).values()][0];
    getCellSource(cellA).insert(0, 'a = 1\n');
    getCellSource(cellB).insert(getCellSource(cellB).length, '\nprint(2)');
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    expect(getCellSource(cellA).toString()).toBe('a = 1\nprint(1)\nprint(2)');
    expect(getCellSource(cellB).toString()).toBe(getCellSource(cellA).toString());
  });

  it('computes orders between neighbours', () => {
    expect(orderBetween()).toBe(1);
    expect(orderBetween(1)).toBe(2);
    expect(orderBetween(undefined, 1)).toBe(0);
    expect(orderBetween(1, 2)).toBe(1.5);
  });
});

describe('.ipynb', () => {
  const outputs: NotebookOutput[] = [
    { output_type: 'stream', name: 'stdout', text: 'a\nb\n' },
    { output_type: 'execute_result', data: { 'text/plain': '2', 'text/html': '<b>2</b>\n<i>x</i>' }, metadata: {}, execution_count: 3 },
    { output_type: 'display_data', data: { 'image/png': 'iVBORw0KGgo=', 'text/plain': '<Figure>' }, metadata: {} },
    { output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: ['\u001b[31mtrace'] },
  ];

  it('round-trips cells and outputs', () => {
    const doc = new Y.Doc();
    const id = createNotebook(doc, {
      name: 'N',
      cells: [
        { type: 'markdown', source: '# Title\ntext' },
        { type: 'code', source: 'x = 1\nx + 1', outputs, executionCount: 3 },
      ],
    });
    const nb = readNotebook(getNotebook(doc, id)!);
    const ipynb = JSON.parse(JSON.stringify(notebookToIpynb(nb, { pythonVersion: '3.14.2' })));
    expect(ipynb.nbformat).toBe(4);
    expect(ipynb.cells[1].source).toEqual(['x = 1\n', 'x + 1']);
    expect(ipynb.cells[1].outputs[1].data['text/html']).toEqual(['<b>2</b>\n', '<i>x</i>']);
    const back = cellsFromIpynb(ipynb);
    expect(back).toEqual([
      { type: 'markdown', source: '# Title\ntext' },
      { type: 'code', source: 'x = 1\nx + 1', outputs, executionCount: 3 },
    ]);
  });

  it('reads notebooks written by Jupyter', () => {
    const cells = cellsFromIpynb({
      nbformat: 4,
      nbformat_minor: 2,
      metadata: {},
      cells: [
        { cell_type: 'raw', metadata: {}, source: 'raw text' },
        {
          cell_type: 'code',
          metadata: {},
          execution_count: null,
          source: ['import pysd\n', "model = pysd.read_vensim('teacup.mdl')"],
          outputs: [{ output_type: 'display_data', metadata: {}, data: { 'image/png': 'iVBO\nRw0=\n' } }, { output_type: 'unknown' }],
        },
      ],
    });
    expect(cells[0]).toEqual({ type: 'markdown', source: 'raw text' });
    expect(cells[1].source).toBe("import pysd\nmodel = pysd.read_vensim('teacup.mdl')");
    expect(cells[1].outputs).toEqual([{ output_type: 'display_data', data: { 'image/png': 'iVBORw0=' }, metadata: {} }]);
    expect(() => cellsFromIpynb({ nbformat: 3, worksheets: [] })).toThrow();
    expect(() => cellsFromIpynb('nope')).toThrow();
  });

  it('exports a Python script', () => {
    const py = notebookToPython({
      cells: [
        { id: 'a', type: 'markdown', order: 1, source: '# Title\n\ntext', outputs: [], executionCount: null },
        { id: 'b', type: 'code', order: 2, source: '%matplotlib inline\nx = 1', outputs: [], executionCount: null },
      ],
    });
    expect(py).toBe('# # Title\n#\n# text\n\n\n# %matplotlib inline\nx = 1\n');
  });
});

describe('names with special characters', () => {
  it('quotes them in equations and .mdl files', () => {
    expect(nameForEquation('$ euro')).toBe('"$ euro"');
    expect(nameForEquation('Stock with \\n Newline')).toBe('"Stock with \\n Newline"');
    expect(nameForEquation('人口 増加率')).toBe('人口 増加率');
  });
});
