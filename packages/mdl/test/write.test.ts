import { describe, expect, it } from 'vitest';
import { createEmptyModel, type GraphElement, type Model } from '@webvensim/model';
import { SAMPLE_MODELS, parseMdl, writeMdl } from '../src';
import { normalizeModel } from './helpers';

function buildModel(): Model {
  const m = createEmptyModel('メイン');
  const view = Object.keys(m.views)[0];
  m.settings = { initialTime: 0, finalTime: 50, timeStep: 0.25, saveStep: 1, timeUnits: 'Week', method: 'rk4' };
  m.variables = {
    s: { id: 's', name: '在庫', kind: 'stock', equation: '生産 - 出荷', initial: '100', units: 'widgets', doc: 'Inventory\nsecond line', range: { min: 0 } },
    p: { id: 'p', name: '生産', kind: 'flow', equation: '目標生産 * effect', units: 'widgets/Week' },
    o: { id: 'o', name: '出荷', kind: 'flow', equation: '', units: 'widgets/Week' },
    t: { id: 't', name: '目標生産', kind: 'aux', equation: '10', range: { min: 0, max: 20, step: 1 }, group: 'Inputs' },
    e: { id: 'e', name: 'effect', kind: 'aux', equation: '在庫 / 100', lookup: { points: [[0, 1], [1, 0.5], [2, 0]] } },
    l: { id: 'l', name: 'my table', kind: 'lookup', equation: '', lookup: { points: [[0, 0], [10, 5]], range: { xMin: 0, xMax: 10, yMin: 0, yMax: 10 } } },
    q: { id: 'q', name: 'a+b weird', kind: 'aux', equation: 'my table(Time)', supplementary: true },
    r: { id: 'r', name: 'regional', kind: 'aux', equation: '1', subscripts: ['north'], elementEquations: [{ subscripts: ['south'], equation: '2' }] },
    d: { id: 'd', name: 'history', kind: 'data', equation: '' },
  };
  m.dimensions = {
    d1: { id: 'd1', name: 'region', elements: ['north', 'south'], mappings: [{ to: 'other', elements: ['o1', 'o2'] }] },
    d2: { id: 'd2', name: 'other', elements: ['o1', 'o2'] },
    d3: { id: 'd3', name: 'reg2', elements: ['north', 'south'], equivalentTo: 'region' },
  };
  m.elements = {
    es: { id: 'es', view, type: 'stock', varId: 's', x: 300, y: 200, w: 80, h: 40 },
    c1: { id: 'c1', view, type: 'cloud', x: 100, y: 200 },
    c2: { id: 'c2', view, type: 'cloud', x: 500, y: 300 },
    fp: { id: 'fp', view, type: 'flow', varId: 'p', x: 200, y: 200, from: 'c1', to: 'es' },
    fo: { id: 'fo', view, type: 'flow', varId: 'o', x: 400, y: 200, from: 'es', to: 'c2', points: [[500, 200]], labelPos: 'top' },
    et: { id: 'et', view, type: 'aux', varId: 't', x: 200, y: 100, shape: 'circle', style: { color: '#336699', bold: true } },
    ee: { id: 'ee', view, type: 'aux', varId: 'e', x: 300, y: 100 },
    eq: { id: 'eq', view, type: 'aux', varId: 'q', x: 400, y: 100 },
    al: { id: 'al', view, type: 'alias', varId: 's', x: 450, y: 50 },
    cm: { id: 'cm', view, type: 'comment', x: 100, y: 50, text: 'Note', shape: 'box', w: 100, h: 30 },
    lp: { id: 'lp', view, type: 'comment', x: 250, y: 150, text: 'B1', shape: 'loop-ccw', w: 30, h: 30 },
    g1: { id: 'g1', view, type: 'graph', display: 'graph', title: 'Stock graph', series: ['在庫', '生産'], yMin: 0, yMax: 200, x: 700, y: 200, w: 300, h: 200 },
    g2: { id: 'g2', view, type: 'graph', display: 'table', series: ['regional[south]', 'a+b weird'], x: 700, y: 500, w: 260, h: 180 },
    g3: { id: 'g3', view, type: 'graph', display: 'graph', title: 'Phase', xAxis: '在庫', series: ['effect'], x: 1000, y: 200, w: 240, h: 240 },
  };
  m.connectors = {
    k1: { id: 'k1', view, from: 'et', to: 'fp', polarity: '+' },
    k2: { id: 'k2', view, from: 'ee', to: 'fp', polarity: '-', curve: { x: 230, y: 110 } },
    k3: { id: 'k3', view, from: 'es', to: 'ee', delay: true, color: '#ff0000' },
    k4: { id: 'k4', view, from: 'fp', to: 'eq' },
  };
  m.graphs = { g: { id: 'g', name: 'Stock graph', kind: 'line', series: [{ variable: '在庫' }] } };
  return m;
}

describe('writeMdl', () => {
  it('writes a valid-looking mdl', () => {
    const text = writeMdl(buildModel());
    expect(text.startsWith('{UTF-8}\n')).toBe(true);
    expect(text).toContain('在庫= INTEG (\n\t生産 - 出荷,\n\t\t100)');
    expect(text).toContain('effect= WITH LOOKUP (\n\t在庫 / 100,\n\t\t((0,1),(1,0.5),(2,0)) )');
    expect(text).toContain('my table(\n\t[(0,0)-(10,10)],(0,0),(10,5))');
    expect(text).toContain('"a+b weird"=');
    expect(text).toContain(':SUPPLEMENTARY');
    expect(text).toContain('出荷=\n\tA FUNCTION OF( )');
    expect(text).toContain('regional[north]=\n\t1 ~~|\nregional[south]=\n\t2\n');
    expect(text).toContain('region:\n\tnorth, south -> (other: o1, o2)');
    expect(text).toContain('reg2 <-> region');
    expect(text).toContain('\t.Inputs\n');
    expect(text).toContain('\t~\twidgets [0,?]\n\t~\tInventory\n\t\tsecond line\n');
    expect(text).toContain('FINAL TIME  = 50');
    expect(text).toContain('TIME STEP  = 0.25');
    expect(text).toContain('SAVEPER  = \n        1\n');
    expect(text).toContain('*メイン');
    expect(text).toContain('\\\\\\---/// Sketch information');
    expect(text).toContain('///---\\\\\\\n:GRAPH Stock_graph\n:TITLE Stock graph');
    expect(text).toContain('15:5,0,0,0,0,0');
    expect(text.trimEnd().endsWith('26:50')).toBe(true);
  });

  it('round-trips a model built in code', () => {
    const m = buildModel();
    const { model, warnings } = parseMdl(writeMdl(m));
    expect(warnings.map((w) => w.code)).toEqual(['mdl.externalData']); // the data variable
    const a = normalizeModel(m);
    const b = normalizeModel(model);
    expect(b.settings).toEqual(a.settings);
    expect(b.dimensions).toEqual(a.dimensions);
    expect(b.views).toEqual(a.views);
    // data variable gains an empty lookup on import
    const strip = (x: typeof a.variables) => x.map((v) => (v.kind === 'data' ? { ...v, lookup: undefined } : v));
    expect(strip(b.variables)).toEqual(strip(a.variables));
    expect(b.graphs).toBe(1);
    const flow = Object.values(model.elements).find((e) => e.type === 'flow' && model.variables[e.varId].name === '出荷');
    expect(flow && flow.type === 'flow' ? flow.points : null).toEqual([[500, 200]]);
    const et = Object.values(model.elements).find((e) => e.type === 'aux' && model.variables[e.varId].name === '目標生産');
    expect(et).toMatchObject({ shape: 'circle', style: { color: '#336699', bold: true } });
    const loop = Object.values(model.elements).find((e) => e.type === 'comment' && e.text === 'B1');
    expect(loop).toMatchObject({ shape: 'loop-ccw' });
    const k3 = Object.values(model.connectors).find((c) => c.delay);
    expect(k3?.color).toBe('#ff0000');
    // graphs and tables on the diagram
    const graphs = Object.values(model.elements).filter((e): e is GraphElement => e.type === 'graph');
    const noIds = ({ id: _id, view: _view, ...rest }: GraphElement) => rest;
    expect(graphs.map(noIds).sort((x, y) => x.x - y.x || x.y - y.y)).toEqual([
      { type: 'graph', display: 'graph', title: 'Stock graph', series: ['在庫', '生産'], yMin: 0, yMax: 200, x: 700, y: 200, w: 300, h: 200 },
      { type: 'graph', display: 'table', title: 'regional[south] a+b weird', series: ['regional[south]', 'a+b weird'], x: 700, y: 500, w: 260, h: 180 },
      { type: 'graph', display: 'graph', title: 'Phase', xAxis: '在庫', series: ['effect'], x: 1000, y: 200, w: 240, h: 240 },
    ]);
  });

  it('writes graphs on the diagram as Vensim output objects', () => {
    const text = writeMdl(buildModel());
    // the saved graph keeps its name, the diagram graph with the same title gets a unique one
    expect(text).toContain('12,10,0,700,200,150,100,3,188,0,0,1,0,0,0\nStock_graph_2');
    expect(text).toContain(':GRAPH Stock_graph_2\n:TITLE Stock graph\n:Y-MIN 0\n:Y-MAX 200\n:SCALE\n:VAR 在庫\n:VAR 生産');
    expect(text).toContain(':TABLE regional[south]_a+b_weird\n:PRETTYNUM\n:VAR regional[south]\n:VAR "a+b weird"');
    expect(text).toContain(':GRAPH Phase\n:TITLE Phase\n:X-AXIS 在庫\n:SCALE\n:VAR effect');
  });

  it('round-trips the sample models', () => {
    for (const s of SAMPLE_MODELS) {
      const first = parseMdl(s.mdl);
      expect(first.warnings, s.id).toEqual([]);
      const second = parseMdl(writeMdl(first.model));
      expect(second.warnings, s.id).toEqual([]);
      expect(normalizeModel(second.model), s.id).toEqual(normalizeModel(first.model));
    }
  });

  it('writes an empty model', () => {
    const { model, warnings } = parseMdl(writeMdl(createEmptyModel()));
    expect(warnings).toEqual([]);
    expect(Object.keys(model.variables)).toHaveLength(0);
    expect(Object.values(model.views).map((v) => v.name)).toEqual(['View 1']);
  });
});
