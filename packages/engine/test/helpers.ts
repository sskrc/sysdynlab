import { createEmptyModel, type Dimension, type Model, type Variable } from '@sysdynlab/model';
import { compile, type Program } from '../src';

export function model(
  vars: (Partial<Variable> & { name: string })[],
  settings: Partial<Model['settings']> = {},
  dims: (Partial<Dimension> & { name: string; elements: string[] })[] = [],
): Model {
  const m = createEmptyModel();
  vars.forEach((v, i) => {
    const id = v.id ?? `v${i}`;
    m.variables[id] = { id, kind: 'aux', equation: '', ...v } as Variable;
  });
  dims.forEach((d, i) => {
    const id = d.id ?? `d${i}`;
    m.dimensions[id] = { id, ...d } as Dimension;
  });
  m.settings = { ...m.settings, initialTime: 0, finalTime: 10, timeStep: 1, saveStep: 1, method: 'euler', ...settings };
  return m;
}

export function errorsOf(m: Model) {
  return compile(m, { units: false }).diagnostics.filter((d) => d.severity === 'error');
}

export function program(m: Model): Program {
  const r = compile(m, { units: false });
  const errors = r.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length || !r.program) throw new Error('Compile errors: ' + errors.map((e) => e.message).join('; '));
  return r.program;
}

export function run(m: Model, opts?: Parameters<Program['run']>[0]) {
  const res = program(m).run(opts);
  if (res.error) throw new Error(res.error.message);
  return res;
}
