# @sysdynlab/engine

Vensim-compatible system dynamics engine: equation parser, compiler,
simulator, analysis, units check, sensitivity analysis and optimization.
Pure TypeScript, no runtime dependencies besides `@sysdynlab/model`; runs in
Node and in browsers / Web Workers.

> The compiler generates JavaScript with `new Function`, so pages that run it
> need a CSP allowing `'unsafe-eval'` (or run it in a worker that does).

## Usage

```ts
import { compile, analyze, checkUnits, runSensitivity, optimize } from '@sysdynlab/engine';

const { diagnostics, program } = compile(model);          // never throws for model errors
if (program) {
  const res = program.run({ overrides: { 'birth rate': 0.05 }, settings: { method: 'rk4' } });
  res.time;                       // Float64Array of saved times
  res.series['Population'];       // Float64Array per output key ("x" or "x[a,b]")
  res.error;                      // NaN/Infinity -> partial results + error
}
```

- `parseExpression(text)` → `{ ast, errors }` with character spans.
- `referencedNames(text)` / `renameInEquation(text, old, new, { target })` for the editor.
- `listFunctions()` → builtin + plugin functions with `{ en, ja }` docs; `registerFunction(def)` adds plugin functions.
- `analyze(model)` → `causes`, `uses`, `initialCauses`, `tree`, `loops` (Johnson's algorithm), `linkPolarity`.
- `checkUnits(model)` → unit consistency warnings; `checkSketch(model)` → arrows vs. equations (info).
- `runSensitivity(program, cfg)` → Monte Carlo bands (random or Latin hypercube sampling).
- `optimize(program, cfg)` → Nelder–Mead policy optimization / calibration to data.

## Semantics

- Stocks: `equation` is the net rate, `initial` the initial value (or a top-level `INTEG(rate, init)`).
- Integration: Euler, RK2 (Heun), RK4. Discrete functions (DELAY FIXED, SAMPLE IF TRUE) update once per step.
- Stateful functions are desugared into internal stocks so that they integrate with every method.
- STEP/PULSE/PULSE TRAIN evaluate at `TIME + TIME STEP/2` like Vensim; `^` is right-associative;
  MODULO keeps the dividend's sign; DELAY N reduces its order while `order * TIME STEP > delay`.
- Subscripts: ranges, subranges, numeric ranges `(a1-a9)`, mappings (`->`), equivalences (`<->`),
  element-specific equations, constant lists / `TABBED ARRAY`, `SUM/PROD/VMIN/VMAX` with `dim!`,
  `ELMCOUNT`, ranges/elements used as values (1-based position), partially defined arrays.
- Constants (static expressions without dependencies) can be overridden per run; static parts of the
  model are evaluated once.

Validated against the [SDXorg `test-models`](https://github.com/SDXorg/test-models) suite: of its 153 Vensim
models 125 match the reference output within 0.1 %; the other 28 use features listed below
(`KNOWN_UNSUPPORTED` in `packages/mdl/test/vensim-compat.test.ts`).

## Not supported

GET XLS/DIRECT/123 data functions, VECTOR SELECT / ELM MAP / SORT ORDER / RANK, ALLOCATE BY PRIORITY /
AVAILABLE, INVERT MATRIX, DELAY CONVEYOR, QUEUE functions, GET TIME VALUE, macros, `:EXCEPT:`
(expand to element equations on import), simulation settings defined by time-varying equations.
DELAY N with a delay time that changes during the run differs slightly from Vensim.
