import { describe, expect, it } from 'vitest';
import { canonicalName, type FlowElement, type GraphElement, type Model, type Variable } from '@webvensim/model';
import { decodeMdlBytes, parseLookup, parseMdl } from '../src';

const byName = (m: Model, name: string): Variable => {
  const v = Object.values(m.variables).find((x) => canonicalName(x.name) === canonicalName(name));
  if (!v) throw new Error(`variable ${name} not found`);
  return v;
};

const CONTROL = String.raw`
********************************************************
	.Control
********************************************************~
		Simulation Control Parameters
	|

FINAL TIME  = 100
	~	Year
	~	The final time for the simulation.
	|

INITIAL TIME  = 1990
	~	Year
	~	The initial time for the simulation.
	|

SAVEPER  =
        TIME STEP * 4
	~	Year [0,?]
	~	The frequency with which output is stored.
	|

TIME STEP  = 1/16
	~	Year [0,?]
	~	The time step for the simulation.
	|
`;

describe('equations', () => {
  it('parses stocks, auxes, units ranges, docs with continuation lines', () => {
    const src = String.raw`{UTF-8}
Teacup Temperature= INTEG (
	-Heat Loss to Room,
		180)
	~	Degrees Fahrenheit [32,212]
	~	The model is only valid for the liquid phase of tea. While the tea could \
		theoretically freeze or boil off.
		Second line.
	|

Heat Loss to Room=
	(Teacup Temperature - Room Temperature) / Characteristic Time
	~	Degrees Fahrenheit/Minute
	~		|

Room Temperature=
	70
	~	Degrees Fahrenheit [-459.67,?]
	~	Room.
	|

Characteristic Time == 10 ~ Minutes [0,?,0.5] ~ unchangeable |
` + CONTROL;
    const { model, warnings } = parseMdl(src);
    expect(warnings).toEqual([]);
    const t = byName(model, 'teacup temperature');
    expect(t.kind).toBe('stock');
    expect(t.equation).toBe('-Heat Loss to Room');
    expect(t.initial).toBe('180');
    expect(t.units).toBe('Degrees Fahrenheit');
    expect(t.range).toEqual({ min: 32, max: 212 });
    expect(t.doc).toBe('The model is only valid for the liquid phase of tea. While the tea could theoretically freeze or boil off.\nSecond line.');
    expect(byName(model, 'Heat Loss to Room').equation).toBe('(Teacup Temperature - Room Temperature) / Characteristic Time');
    expect(byName(model, 'Room Temperature').range).toEqual({ min: -459.67 });
    const ct = byName(model, 'Characteristic Time');
    expect(ct.equation).toBe('10');
    expect(ct.range).toEqual({ min: 0, step: 0.5 });
    // control variables are settings, not variables
    expect(Object.values(model.variables).map((v) => v.name)).not.toContain('FINAL TIME');
    expect(model.settings).toMatchObject({ initialTime: 1990, finalTime: 100, timeStep: 0.0625, saveStep: 0.25, timeUnits: 'Year' });
    expect(Object.keys(model.views)).toHaveLength(1);
    expect(model.info.source).toBe('vensim-mdl');
  });

  it('handles groups, supplementary flags, quoted names and A FUNCTION OF placeholders', () => {
    const src = String.raw`
********************************************************
	.Economy
********************************************************~
		Economic sector
	|

"GDP (real)"=
	output * price ~ $/Year ~ Real GDP ~ :SUPPLEMENTARY |
output = A FUNCTION OF(price) ~~|
price = 2 ~ $ ~ |
` + CONTROL;
    const { model } = parseMdl(src);
    const gdp = byName(model, 'GDP (real)');
    expect(gdp.name).toBe('GDP (real)');
    expect(gdp.group).toBe('Economy');
    expect(gdp.supplementary).toBe(true);
    expect(gdp.units).toBe('$/Year');
    expect(byName(model, 'output').equation).toBe('');
    expect(byName(model, 'price').group).toBe('Economy');
  });

  it('parses lookups in all supported forms', () => {
    const src = String.raw`
table a(
	[(0,0)-(10,10)],(0,1),(1.25,1),(2.5,0.25)\
		,(10,0.1))
	~	Dmnl
	~		|
table b((0,0),(1,2),(2,3)) ~~|
eff= WITH LOOKUP (
	Time,
		([(0,-1)-(45,1)],(0,0),(5,- 1),(+10,1e-1) ))
	~	Dmnl
	~		|
user = table a(Time) ~~|
xl = GET XLS LOOKUPS('data.xlsx', 'Sheet1', 'A', 'B') ~~|
ext lookup(
	GET XLS LOOKUPS('data.xlsx', 'Sheet1', '1', 'B2'))
	~
	~		|
` + CONTROL;
    const { model, warnings } = parseMdl(src);
    const a = byName(model, 'table a');
    expect(a.kind).toBe('lookup');
    expect(a.lookup).toEqual({
      points: [
        [0, 1],
        [1.25, 1],
        [2.5, 0.25],
        [10, 0.1],
      ],
      range: { xMin: 0, yMin: 0, xMax: 10, yMax: 10 },
    });
    expect(byName(model, 'table b').lookup?.points).toEqual([
      [0, 0],
      [1, 2],
      [2, 3],
    ]);
    const eff = byName(model, 'eff');
    expect(eff.kind).toBe('aux');
    expect(eff.equation).toBe('Time');
    expect(eff.lookup?.points).toEqual([
      [0, 0],
      [5, -1],
      [10, 0.1],
    ]);
    expect(eff.lookup?.range).toEqual({ xMin: 0, yMin: -1, xMax: 45, yMax: 1 });
    expect(byName(model, 'user').equation).toBe('table a(Time)');
    const ext = byName(model, 'ext lookup');
    expect(ext.kind).toBe('lookup');
    expect(ext.equation).toMatch(/^GET XLS LOOKUPS/);
    expect(warnings.filter((w) => w.code === 'mdl.externalData').map((w) => w.varName).sort()).toEqual(['ext lookup', 'xl']);
  });

  it('parseLookup accepts x-list / y-list form', () => {
    expect(parseLookup('(0, 1, 2, 10, 20, 30)')?.points).toEqual([
      [0, 10],
      [1, 20],
      [2, 30],
    ]);
    expect(parseLookup('(a + b)')).toBeNull();
  });

  it('parses subscripts, ranges, mappings, equivalences, element equations and :EXCEPT:', () => {
    const src = String.raw`
region: north, south, east ~~|
coast: north, east ~~|
age: (a1-a3) -> (cohort: c1, c2, c3) ~~|
cohort: c1, c2, c3 ~~|
zone <-> region ~~|
pop[region] = 1, 2, 3 ~ people ~ |
matrix[region, age] = 1,2,3; 4,5,6; 7,8,9; ~~|
tabbed[age] = TABBED ARRAY(
	1	2	3) ~~|
growth[north] = 0.1 ~~|
growth[south] = 0.2 ~~|
growth[east] = 0.3 ~ 1/Year ~ per region |
stock[region] :EXCEPT: [east] = INTEG(inflow[region], pop[region]) ~~|
stock[east] = INTEG(inflow[east] * 2, 0) ~ people ~ |
inflow[region] = pop[region] * growth[region] ~~|
total = SUM(pop[region!]) ~~|
` + CONTROL;
    const { model, warnings } = parseMdl(src);
    expect(warnings).toEqual([]);
    const dims = Object.fromEntries(Object.values(model.dimensions).map((d) => [d.name, d]));
    expect(dims.region.elements).toEqual(['north', 'south', 'east']);
    expect(dims.age.elements).toEqual(['a1', 'a2', 'a3']);
    expect(dims.age.mappings).toEqual([{ to: 'cohort', elements: ['c1', 'c2', 'c3'] }]);
    expect(dims.zone.equivalentTo).toBe('region');
    expect(dims.zone.elements).toEqual(['north', 'south', 'east']);
    expect(byName(model, 'pop')).toMatchObject({ subscripts: ['region'], equation: '1, 2, 3', units: 'people' });
    expect(byName(model, 'matrix').equation).toBe('1,2,3; 4,5,6; 7,8,9;');
    expect(byName(model, 'tabbed').equation).toBe('1,2,3');
    const g = byName(model, 'growth');
    expect(g.subscripts).toEqual(['north']);
    expect(g.equation).toBe('0.1');
    expect(g.elementEquations).toEqual([
      { subscripts: ['south'], equation: '0.2' },
      { subscripts: ['east'], equation: '0.3' },
    ]);
    expect(g.units).toBe('1/Year');
    expect(g.doc).toBe('per region');
    const s = byName(model, 'stock');
    expect(s.kind).toBe('stock');
    expect(s.subscripts).toEqual(['north']);
    expect(s.equation).toBe('inflow[north]');
    expect(s.initial).toBe('pop[north]');
    expect(s.elementEquations).toEqual([
      { subscripts: ['south'], equation: 'inflow[south]', initial: 'pop[south]' },
      { subscripts: ['east'], equation: 'inflow[east] * 2', initial: '0' },
    ]);
    expect(byName(model, 'total').equation).toBe('SUM(pop[region!])');
  });

  it('warns about macros, reality checks and data variables', () => {
    const src = String.raw`{UTF-8}
:MACRO: MY SMOOTH(input, delay)
MY SMOOTH = INTEG((input - MY SMOOTH)/delay, input)
	~	input
	~	macro
	|
:END OF MACRO:
x = MY SMOOTH(Time, 2) ~~|
d ~ widgets ~ data from vdf |
d2 :INTERPOLATE: := GET XLS DATA('a.xlsx', 'S', 'A', 'B2') ~~|
check :THE CONDITION: x > 0 :IMPLIES: x < 10 ~~|
` + CONTROL;
    const { model, warnings } = parseMdl(src);
    const codes = warnings.map((w) => w.code).sort();
    expect(codes).toEqual(['mdl.externalData', 'mdl.externalData', 'mdl.macro', 'mdl.macroUsed', 'mdl.realityCheck']);
    expect(warnings.find((w) => w.code === 'mdl.macro')?.line).toBe(2);
    expect(byName(model, 'x').equation).toBe('MY SMOOTH(Time, 2)');
    expect(byName(model, 'd')).toMatchObject({ kind: 'data', equation: '', units: 'widgets' });
    expect(byName(model, 'd2')).toMatchObject({ kind: 'data' });
    expect(byName(model, 'd2').equation).toMatch(/^GET XLS DATA/);
    expect(Object.values(model.variables).map((v) => v.name)).not.toContain('check');
  });

  it('evaluates control expressions and reports missing control variables', () => {
    const { model, warnings } = parseMdl(String.raw`
sim length = 50 ~~|
FINAL TIME = INITIAL TIME + sim length ~ Day ~ |
INITIAL TIME = IF THEN ELSE(Time < 3, 10, 0) ~ Day ~ |
TIME STEP = 0.5 ~ Day ~ |
`);
    expect(model.settings).toMatchObject({ initialTime: 10, finalTime: 60, timeStep: 0.5, saveStep: 0.5, timeUnits: 'Day' });
    expect(warnings.map((w) => w.code)).toEqual(['mdl.missingControl']);
  });
});

describe('sketch', () => {
  const SKETCH_MODEL = String.raw`{UTF-8}
Population= INTEG (births - deaths, 100) ~ people ~ |
births = Population * birth rate ~ people/Year ~ |
deaths = Population / lifetime ~ people/Year ~ |
birth rate = 0.03 ~ 1/Year ~ |
lifetime = 70 ~ Year ~ |
moved = Population * 0.01 ~ people/Year ~ |
Elsewhere = INTEG(moved, 0) ~ people ~ |
` + CONTROL + String.raw`
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*Main view
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Population,400,200,40,20,3,3,0,0,0,0,0,0
12,2,48,200,200,10,8,0,3,0,0,-1,0,0,0
1,3,5,1,4,0,0,22,0,0,0,-1--1--1,,1|(330,200)|
1,4,5,2,100,0,0,22,0,0,0,-1--1--1,,1|(250,200)|
11,5,48,290,200,6,8,34,3,0,0,1,0,0,0
10,6,births,290,217,15,8,40,3,0,0,-1,0,0,0
12,7,48,600,200,10,8,0,3,0,0,-1,0,0,0
1,8,10,7,4,0,0,22,0,0,0,-1--1--1,,1|(560,200)|
1,9,10,1,100,0,0,22,0,0,0,-1--1--1,,1|(470,200)|
11,10,48,510,200,6,8,34,3,0,0,1,0,0,0
10,11,deaths,510,183,15,8,40,3,0,0,-1,0,0,0
10,12,birth rate,250,300,30,8,8,3,0,0,0,0,0,0
10,13,lifetime,560,300,30,8,8,3,0,2,0,0,0,0,-1--1--1,-1--1--1,|12||255-0-0
1,14,12,5,0,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(270,250)|
1,15,1,6,1,0,43,0,2,65,0,-1--1--1,|12||0-0-0,1|(330,270)|
1,16,13,10,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(535,250)|
1,17,1,10,1,0,0,0,0,64,0,-1--1--1,,1|(0,0)|
12,18,0,400,100,60,20,8,7,0,0,-1,0,0,0
A note about the model
12,19,0,350,260,15,15,5,7,0,0,-1,0,0,0
R1
12,20,0,700,100,80,20,3,188,0,0,2,0,0,0
Population,Graph
10,21,Time,100,100,26,11,8,2,0,3,-1,0,0,0,128-128-128,0-0-0,|12||128-128-128
1,22,21,12,0,0,0,0,0,64,0,-1--1--1,,1|(170,200)|
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*Second
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Population,100,100,40,20,3,2,0,3,-1,0,0,0,128-128-128,0-0-0,|12||128-128-128
10,2,Elsewhere,400,300,40,20,3,3,0,0,0,0,0,0
11,3,0,100,300,8,6,33,3,0,0,4,0,0,0
10,4,moved,130,300,20,8,40,3,0,0,-1,0,0,0
1,5,3,2,4,0,0,22,0,0,0,-1--1--1,,2|(100,300)|(250,300)|
1,6,3,1,100,0,0,22,0,0,0,-1--1--1,,1|(100,200)|
1,7,1,4,0,0,0,0,0,64,0,-1--1--1,,1|(115,200)|
10,8,birth rate,300,100,30,8,8,3,0,0,0,0,0,0
///---\\\
:GRAPH POP
:TITLE Population graph
:SCALE
:VAR Population
:VAR births
:L<%^E!@
15:5,0,0,0,0,0
`;

  it('reconstructs flows, clouds, connectors, comments, aliases and views', () => {
    const { model, warnings } = parseMdl(SKETCH_MODEL);
    expect(warnings).toEqual([]);
    expect(model.settings.method).toBe('rk4');
    const views = Object.values(model.views).sort((a, b) => a.order - b.order);
    expect(views.map((v) => v.name)).toEqual(['Main view', 'Second']);
    const main = Object.values(model.elements).filter((e) => e.view === views[0].id);
    const count = (t: string) => main.filter((e) => e.type === t).length;
    expect(count('stock')).toBe(1);
    expect(count('flow')).toBe(2);
    expect(count('cloud')).toBe(2);
    expect(count('aux')).toBe(2);
    expect(count('comment')).toBe(2);
    expect(count('alias')).toBe(0); // <Time> is dropped
    // the output of the Graph tool becomes a graph on the diagram
    expect(main.filter((e) => e.type === 'graph')).toEqual([
      expect.objectContaining({ display: 'graph', series: ['Population'], x: 700, y: 100, w: 160, h: 100 }),
    ]);

    const pop = byName(model, 'Population');
    const births = byName(model, 'births');
    const deaths = byName(model, 'deaths');
    expect(births.kind).toBe('flow');
    expect(deaths.kind).toBe('flow');
    expect(byName(model, 'birth rate').kind).toBe('aux');
    const stockEl = main.find((e) => e.type === 'stock')!;
    expect(stockEl).toMatchObject({ x: 400, y: 200, w: 80, h: 40, varId: pop.id });
    const bf = main.find((e) => e.type === 'flow' && e.varId === births.id) as FlowElement;
    expect(bf).toMatchObject({ x: 290, y: 200 });
    expect(model.elements[bf.from].type).toBe('cloud');
    expect(bf.to).toBe(stockEl.id);
    expect(bf.labelPos).toBeUndefined();
    const df = main.find((e) => e.type === 'flow' && e.varId === deaths.id) as FlowElement;
    expect(df.from).toBe(stockEl.id);
    expect(model.elements[df.to].type).toBe('cloud');
    expect(df.labelPos).toBe('top');

    const lifetimeEl = main.find((e) => e.type === 'aux' && e.varId === byName(model, 'lifetime').id)!;
    expect(lifetimeEl.style).toEqual({ color: '#ff0000' });

    const conns = Object.values(model.connectors).filter((c) => c.view === views[0].id);
    expect(conns).toHaveLength(4);
    const c1 = conns.find((c) => c.to === bf.id && model.elements[c.from].type === 'aux')!;
    expect(c1.polarity).toBe('+');
    expect(c1.curve).toBeUndefined();
    const c2 = conns.find((c) => c.from === stockEl.id && c.to === bf.id)!;
    expect(c2.curve).toEqual({ x: 330, y: 270 });
    expect(c2.delay).toBe(true);
    const c4 = conns.find((c) => c.from === stockEl.id && c.to === df.id)!;
    expect(c4.curve).toBeUndefined(); // (0,0) = straight
    expect(c4.polarity).toBeUndefined();

    const comments = main.filter((e) => e.type === 'comment');
    expect(comments.map((c) => (c.type === 'comment' ? [c.text, c.shape] : null))).toEqual(
      expect.arrayContaining([
        ['A note about the model', undefined],
        ['R1', 'loop-cw'],
      ]),
    );

    // second view: shadow of Population becomes alias, flow with bend points
    const second = Object.values(model.elements).filter((e) => e.view === views[1].id);
    const alias = second.find((e) => e.type === 'alias')!;
    expect(alias).toMatchObject({ varId: pop.id });
    expect(alias.style).toBeUndefined();
    const moved = second.find((e) => e.type === 'flow') as FlowElement;
    expect(byName(model, 'moved').kind).toBe('flow');
    expect(moved.from).toBe(alias.id);
    expect(model.elements[moved.to].type).toBe('stock');
    expect(moved.labelPos).toBe('right');
    expect(moved.points).toBeUndefined();
    // birth rate already has a primary element on the first view -> alias
    expect(second.filter((e) => e.type === 'alias')).toHaveLength(2);

    const graphs = Object.values(model.graphs);
    expect(graphs).toEqual([expect.objectContaining({ name: 'Population graph', kind: 'line', series: [{ variable: 'Population' }, { variable: 'births' }] })]);
  });

  it('reads graphs, tables and sliders placed on the sketch', () => {
    const src = String.raw`{UTF-8}
Population= INTEG (births - deaths, 100) ~ people ~ |
births = Population * birth rate ~ people/Year ~ |
deaths = Population / lifetime ~ people/Year ~ |
birth rate = 0.03 ~ 1/Year ~ |
lifetime = 70 ~ Year [10,100,5] ~ |
region: north, south ~~|
pop by region[region] = 1, 2 ~~|
` + CONTROL + String.raw`
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*View 1
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Population,400,200,40,20,3,3,0,0,0,0,0,0
10,2,birth rate,250,300,30,8,8,3,0,0,0,0,0,0
12,3,0,900,200,150,100,3,188,0,0,1,0,0,0
Pop_graph
12,4,0,900,450,120,80,3,44,0,0,1,0,0,0
flows table
12,5,0,600,450,100,100,3,188,0,0,1,0,0,0
phase
12,6,0,250,340,80,20,3,124,0,0,0,0,0,0
birth rate,0,0.1,0.005
12,7,0,250,400,80,20,3,124,0,0,0,0,0,0
lifetime,1,2,1
12,8,0,600,700,100,60,3,188,0,0,2,0,0,0
deaths,Table Time Down
12,9,0,800,700,100,60,3,188,0,0,2,0,0,0
"pop by region",Graph
12,10,0,1000,700,100,60,3,188,0,0,2,0,0,0
lifetime,Causes Tree
12,11,0,1000,900,100,60,3,188,0,0,1,0,0,0
missing graph
///---\\\
:GRAPH Pop_graph
:TITLE
:Y-MIN 0
:SCALE
:VAR Population|People,births
:Y-MAX 500
:VAR nothing here
:SCALE
:VAR pop by region[north]
:VAR pop by region[region]
:DATASET *1
:LINE-WIDTH 2
:table Flows Table
:title Flows over time
:prettynum

:var births|Born
:var deaths
:GRAPH phase
:X-AXIS Population
:VAR deaths
:GRAPH Unplaced
:TITLE Saved one
:X-AXIS Population
:VAR births
:L<%^E!@
15:5,0,0,0,0,0
`;
    const { model, warnings } = parseMdl(src);
    expect(warnings.map((w) => w.code).sort()).toEqual(['mdl.graphVariable', 'mdl.ioObject', 'mdl.ioObject']);
    expect(warnings.find((w) => w.code === 'mdl.graphVariable')?.varName).toBe('nothing here');
    const graphs = Object.values(model.elements).filter((e): e is GraphElement => e.type === 'graph');
    const at = (x: number, y: number) => graphs.find((g) => g.x === x && g.y === y);
    expect(at(900, 200)).toMatchObject({
      display: 'graph',
      title: 'Pop graph',
      series: ['Population', 'births', 'pop by region[north]', 'pop by region'],
      yMin: 0,
      yMax: 500,
      w: 300,
      h: 200,
    });
    expect(at(900, 450)).toMatchObject({ display: 'table', title: 'Flows over time', series: ['births', 'deaths'], w: 240, h: 160 });
    expect(at(600, 450)).toMatchObject({ display: 'graph', xAxis: 'Population', series: ['deaths'] });
    expect(at(600, 700)).toMatchObject({ display: 'table', series: ['deaths'] });
    expect(at(600, 700)?.title).toBeUndefined();
    expect(at(800, 700)).toMatchObject({ display: 'graph', series: ['pop by region'] });
    expect(graphs).toHaveLength(5); // Causes Tree and the undefined graph are skipped
    // sliders set the slider range, but never override one from the units
    expect(byName(model, 'birth rate').range).toEqual({ min: 0, max: 0.1, step: 0.005 });
    expect(byName(model, 'lifetime').range).toEqual({ min: 10, max: 100, step: 5 });
    // custom graphs that are not on the sketch stay saved graphs
    expect(Object.values(model.graphs)).toEqual([
      expect.objectContaining({ name: 'Saved one', kind: 'scatter', xVariable: 'Population', series: [{ variable: 'births' }] }),
    ]);
  });

  it('keeps bend points of pipes', () => {
    const src = String.raw`S = INTEG(f, 0) ~~|
f = 1 ~~|
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*View 1
10,1,S,300,300,40,20,3,3,0,0,0,0,0,0
12,2,48,100,100,10,8,0,3,0,0,-1,0,0,0
1,3,5,1,4,0,0,22,0,0,0,-1--1--1,,1|(100,300)|
1,4,5,2,100,0,0,22,0,0,0,-1--1--1,,1|(100,150)|
11,5,48,100,200,6,8,33,3,0,0,4,0,0,0
10,6,f,125,200,15,8,40,3,0,0,-1,0,0,0
`;
    const { model } = parseMdl(src);
    const flow = Object.values(model.elements).find((e) => e.type === 'flow') as FlowElement;
    expect(flow.points).toEqual([[100, 300]]);
  });
});

describe('decodeMdlBytes', () => {
  it('decodes UTF-8 with header', () => {
    const bytes = new TextEncoder().encode('{UTF-8}\n人口 = 1 ~~|');
    expect(decodeMdlBytes(bytes)).toBe('{UTF-8}\n人口 = 1 ~~|');
  });
  it('strips a BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('x = 1 ~~|')]);
    expect(decodeMdlBytes(bytes)).toBe('x = 1 ~~|');
  });
  it('falls back to Shift_JIS', () => {
    const sjis = new Uint8Array([144, 108, 140, 251, 61, 32, 73, 78, 84, 69, 71, 40, 143, 111, 144, 182, 44, 32, 49, 48, 48, 41, 32, 126, 126, 124]);
    const text = decodeMdlBytes(sjis);
    expect(text).toBe('人口= INTEG(出生, 100) ~~|');
    const { model } = parseMdl(text);
    expect(byName(model, '人口')).toMatchObject({ kind: 'stock', equation: '出生', initial: '100' });
  });
  it('falls back to windows-1252', () => {
    expect(decodeMdlBytes(new Uint8Array([99, 97, 102, 233, 61, 49, 32, 126, 126, 124]))).toBe('café=1 ~~|');
  });
});
