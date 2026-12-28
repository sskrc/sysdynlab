/**
 * The notebook kernel (Pyodide + IPython + the `sysdynlab` module + PySD) with a real Pyodide in Node.
 *
 * Runs when fixtures-external/pyodide-cache exists (packages are downloaded into it on first use)
 * or SDL_PYTHON_TEST=1 is set:
 *   mkdir -p fixtures-external/pyodide-cache && pnpm --filter @sysdynlab/web test kernel
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadPyodide } from 'pyodide';
import { compile } from '@sysdynlab/engine';
import { parseMdl, SAMPLE_MODELS } from '@sysdynlab/mdl';
import { applyModelPatch } from '@sysdynlab/edit';
import { createEmptyModel, modelToYDoc, yDocToModel, type Model } from '@sysdynlab/model';
import { KernelRuntime } from '../src/editor/notebook/kernel/runtime';
import { fileName, PYSD_PACKAGES, PYSD_WHEELS } from '../src/editor/notebook/kernel/config';
import type { KernelAction, KernelOutput } from '../src/editor/notebook/kernel/protocol';
import { starterCells } from '../src/editor/notebook/templates';
import { stripAnsi } from '../src/editor/notebook/ansi';

const CACHE = resolve(__dirname, '../../../fixtures-external/pyodide-cache');
const enabled = !!process.env.SDL_PYTHON_TEST || existsSync(CACHE);

function sample(id: string): Model {
  const s = SAMPLE_MODELS.find((m) => m.id === id)!;
  return parseMdl(s.mdl).model;
}

describe.skipIf(!enabled)('notebook kernel (Pyodide)', () => {
  let rt: KernelRuntime;
  const actions: KernelAction[] = [];
  const teacup = sample('teacup');

  async function run(code: string) {
    const outputs: KernelOutput[] = [];
    const res = await rt.execute(code, (o) => outputs.push(o));
    const text = outputs
      .map((o) => (o.output_type === 'stream' ? o.text : o.output_type === 'execute_result' ? String(o.data['text/plain']) : ''))
      .join('');
    return { ...res, outputs, text };
  }

  beforeAll(async () => {
    const py = await loadPyodide({ packageCacheDir: CACHE });
    // use the cached wheels when they are there (no network needed)
    const localWheels = existsSync(`${CACHE}/wheels`) ? readdirSync(`${CACHE}/wheels`) : [];
    py.FS.mkdirTree('/tmp/wheels');
    const wheels = PYSD_WHEELS.map((u) => {
      const f = fileName(u);
      if (!localWheels.includes(f)) return u;
      py.FS.writeFile(`/tmp/wheels/${f}`, readFileSync(`${CACHE}/wheels/${f}`));
      return `emfs:/tmp/wheels/${f}`;
    });
    const font = `${CACHE}/fonts/MPLUS1p-Regular.ttf`;
    rt = await KernelRuntime.start(
      py,
      { indexURL: '', pysdWheels: wheels, pysdPackages: PYSD_PACKAGES },
      { status: () => {}, action: (a) => actions.push(a) },
      async () => (existsSync(font) ? new Uint8Array(readFileSync(font)) : null),
    );
    const program = compile(teacup).program!;
    const r = program.run({ overrides: { 'Characteristic Time': 20 } });
    rt.setContext({
      model: teacup,
      results: { time: r.time, series: r.series },
      info: { projectName: 'Teacup', readOnly: false },
    });
  }, 300_000);

  it('runs Python like IPython (results, prints, errors, magics, top-level await)', async () => {
    expect(rt.pythonVersion).toMatch(/^3\.\d+/);
    expect((await run('x = 1 + 1\nx')).text).toBe('2');
    expect((await run('print("hello")\nprint("世界")')).text).toBe('hello\n世界\n');
    const err = await run('1/0');
    expect(err.ok).toBe(false);
    expect(err.outputs).toContainEqual(expect.objectContaining({ output_type: 'error', ename: 'ZeroDivisionError' }));
    expect((await run('import asyncio\nawait asyncio.sleep(0)\n"awaited"')).text).toBe("'awaited'");
    expect((await run('%time y = 3')).text).toContain('Wall time');
    const html = await run('from IPython.display import HTML, display\ndisplay(HTML("<b>hi</b>"))');
    expect(html.outputs[0]).toMatchObject({ output_type: 'display_data', data: { 'text/html': '<b>hi</b>' } });
    await run('import math');
    const c = rt.complete('import math\nmath.sq', 'import math\nmath.sq'.length);
    const code = 'import math\nmath.sq';
    expect(c.matches.map((m) => code.slice(0, c.start) + m + code.slice(c.end))).toContain('import math\nmath.sqrt');
  }, 120_000);

  it('supports Jupyter conveniences: help, %pip, shell escapes', async () => {
    expect(stripAnsi((await run('len?')).text)).toMatch(/Signature:\s+len\(obj/);
    const pip = await run('%pip install pysd\n%pip list');
    expect(pip.ok, JSON.stringify(pip.outputs).slice(0, 1000)).toBe(true);
    expect(pip.text).toContain('PySD is ready.');
    expect(pip.text).toMatch(/pysd\s+3\.14\.3/);
    const shell = await run('!ls');
    expect(JSON.stringify(shell.outputs)).toContain('not available in the browser');
  }, 300_000);

  it('gives Python the current model and SysDynLab results', async () => {
    expect((await run('sdl.project_name()')).text).toBe("'Teacup'");
    const sim = await run('df = sdl.simulate()\nprint(df.shape[1] > 0, round(float(df["Teacup Temperature"].iloc[-1]), 4))');
    const engine = compile(teacup).program!.run();
    expect(sim.text).toBe(`True ${engine.series['Teacup Temperature'].at(-1)!.toFixed(4).replace(/0+$/, '')}\n`);
    // the run shown in the editor (with the slider value 20)
    const res = await run('r = sdl.results()\nprint(r.index.name, round(float(r["Characteristic Time"].iloc[0]), 1))');
    expect(res.text).toBe('time 20.0\n');
    const params = await run('float(sdl.simulate({"Characteristic Time": 5})["Teacup Temperature"].iloc[-1]) < float(df["Teacup Temperature"].iloc[-1])');
    expect(params.text).toBe('True');
    expect((await run('sdl.constants()["Characteristic Time"]')).text).toBe('np.float64(10.0)');
    const missing = await run('sdl.simulate({"nope": 1})');
    expect(missing.outputs).toContainEqual(expect.objectContaining({ output_type: 'error', ename: 'RuntimeError', evalue: 'Unknown constant: nope' }));
    expect((await run('"Teacup Temperature" in sdl.variables().index')).text).toBe('True');
  }, 120_000);

  it('translates and runs the current model with PySD', async () => {
    const r = await run('model = sdl.pysd_model()\nrun = model.run()\nprint(round(float(run["Teacup Temperature"].iloc[-1]), 3))');
    expect(r.ok, JSON.stringify(r.outputs).slice(0, 2000)).toBe(true);
    const engine = compile(teacup).program!.run();
    expect(Number(r.text)).toBeCloseTo(engine.series['Teacup Temperature'].at(-1)!, 2);
    // classic PySD usage with the saved .mdl
    expect((await run('import pysd\nm2 = pysd.read_vensim(sdl.save_mdl())\nlen(m2.run()) == len(run)')).text).toBe('True');
  }, 300_000);

  it('sends constants and runs back to the editor', async () => {
    actions.length = 0;
    const set = await run('sdl.set_constant("Characteristic Time", 5)\nsdl.simulate()["Characteristic Time"].iloc[0]');
    expect(set.text).toBe('np.float64(5.0)');
    expect(actions[0]).toMatchObject({ kind: 'setConstant', name: 'Characteristic Time', value: 5 });
    const bad = await run('sdl.set_constant("Teacup Temperature", 1)');
    expect(bad.outputs).toContainEqual(expect.objectContaining({ ename: 'ValueError' }));
    const add = await run('sdl.add_run(run, "PySD")');
    expect(add.text).toContain('Teacup Temperature');
    const a = actions.find((x) => x.kind === 'addRun');
    expect(a).toMatchObject({ kind: 'addRun', name: 'PySD' });
    if (a?.kind === 'addRun') {
      expect(a.series['Teacup Temperature'].length).toBe(a.time.length);
      expect(a.time[0]).toBe(0);
    }
  }, 120_000);

  it('shows matplotlib figures inline, with Japanese labels', async () => {
    rt.setContext({ model: sample('sir-ja') });
    const r = await run('import warnings\nwarnings.filterwarnings("error", message=".*missing from font")\nrun = sdl.pysd_model().run()\nax = run[["感染者", "回復者"]].plot(title="感染症モデル")');
    expect(r.ok, JSON.stringify(r.outputs).slice(0, 2000)).toBe(true);
    const fig = r.outputs.find((o) => o.output_type === 'display_data');
    expect(fig, JSON.stringify(r.outputs).slice(0, 3000)).toBeDefined();
    expect(Object.keys((fig as { data: object }).data), JSON.stringify(r.outputs).slice(0, 3000)).toContain('image/png');
    const png = (fig as { data: Record<string, string> }).data['image/png'];
    expect(Buffer.from(png, 'base64').subarray(1, 4).toString()).toBe('PNG');
  }, 300_000);

  it('runs the starter notebook with every sample model', async () => {
    for (const s of SAMPLE_MODELS) {
      for (const lang of ['en', 'ja'] as const) {
        rt.setContext({ model: parseMdl(s.mdl).model });
        for (const cell of starterCells(lang).filter((c) => c.type === 'code')) {
          const r = await run(cell.source);
          expect(r.ok, `${s.id}/${lang}: ${cell.source}\n${JSON.stringify(r.outputs).slice(0, 1500)}`).toBe(true);
          expect(r.outputs.filter((o) => o.output_type === 'stream' && o.name === 'stderr')).toEqual([]);
        }
      }
    }
  }, 600_000);

  it('builds and changes the model with the editing functions', async () => {
    const empty = createEmptyModel();
    rt.setContext({ model: empty, info: { projectName: 'Built', readOnly: false } });
    actions.length = 0;
    const r = await run(
      [
        'sdl.set_settings(final_time=20, time_units="Year")',
        'sdl.add_stock("Population", 100, units="people")',
        'sdl.add_flow("births", "Population * birth rate", to="Population", units="people/Year")',
        'res = sdl.add_constant("birth rate", 0.05, units="1/Year", min=0, max=0.1)',
        'print(res)',
        'print(round(float(sdl.simulate()["Population"].iloc[-1]), 2))',
      ].join('\n'),
    );
    expect(r.ok, JSON.stringify(r.outputs).slice(0, 2000)).toBe(true);
    expect(r.text).toBe(`Applied 1 operation - model OK\n${(100 * 1.05 ** 20).toFixed(2)}\n`);
    const patches = actions.filter((a) => a.kind === 'applyPatch');
    expect(patches).toHaveLength(4);
    // the editor applies the patches to the shared document
    const doc = modelToYDoc(empty);
    for (const a of patches) if (a.kind === 'applyPatch') doc.transact(() => applyModelPatch(doc, a.patch));
    const built = yDocToModel(doc);
    expect(Object.values(built.variables).map((v) => v.name).sort()).toEqual(['Population', 'birth rate', 'births']);
    expect(Object.values(built.variables).find((v) => v.name === 'Population')!.equation).toBe('births');
    expect(Object.values(built.elements).map((e) => e.type).sort()).toEqual(['aux', 'cloud', 'flow', 'stock']);

    const renamed = await run('sdl.rename_variable("birth rate", "fertility")\nsdl.summary()["variables"][1]["equation"]');
    expect(renamed.text).toBe("'Population * fertility'");
    const typo = await run('sdl.delete_variable("Populaton")');
    expect(typo.outputs).toContainEqual(
      expect.objectContaining({ output_type: 'error', ename: 'ValueError', evalue: 'ops[0] (deleteVariable): Unknown variable "Populaton". Did you mean "Population"?' }),
    );
    actions.length = 0;
    const dry = await run('sdl.edit({"op": "add_variable", "name": "broken", "equation": "nothing + 1"}, dry_run=True)');
    expect(dry.text).toContain('Checked 1 operation - model has 1 error(s)');
    expect(actions).toEqual([]);
    expect((await run('len(sdl.check())')).text).toBe('0');

    rt.setContext({ info: { projectName: 'Built', readOnly: true } });
    const ro = await run('sdl.add_aux("x", 1)');
    expect(ro.outputs).toContainEqual(expect.objectContaining({ ename: 'ValueError', evalue: expect.stringContaining('only view') }));
    rt.setContext({ info: { projectName: 'Built', readOnly: false } });
  }, 120_000);

  it('lists, writes and reads files of the working directory', async () => {
    rt.writeFile('data/input.csv', new TextEncoder().encode('a,b\n1,2\n'));
    expect((await run('import pandas as pd\nint(pd.read_csv("data/input.csv")["b"][0])')).text).toBe('2');
    await run('open("out.txt", "w").write("ok")');
    expect(rt.listFiles().map((f) => f.path)).toEqual(expect.arrayContaining(['data/input.csv', 'out.txt', 'model.mdl']));
    expect(new TextDecoder().decode(rt.readFile('out.txt'))).toBe('ok');
    expect(() => rt.readFile('../../etc/passwd')).toThrow();
  }, 120_000);
});
