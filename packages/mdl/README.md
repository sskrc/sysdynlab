# @sysdynlab/mdl

Vensim `.mdl` import/export for SysDynLab.

```ts
import { decodeMdlBytes, parseMdl, writeMdl, SAMPLE_MODELS } from '@sysdynlab/mdl';

const { model, warnings } = parseMdl(decodeMdlBytes(bytes));
const text = writeMdl(model);
```

## Mapping

| Vensim | SysDynLab model |
|---|---|
| `x = INTEG(rate, init)` | `kind: 'stock'`, `equation = rate`, `initial = init` |
| `x = WITH LOOKUP(input, table)` | aux with `lookup` and `equation = input` |
| `x( [(..)-(..)], (x,y)... )` | `kind: 'lookup'` |
| aux attached to a valve in the sketch | `kind: 'flow'` |
| `x := ...`, `x :INTERPOLATE:`, bare `x ~ ~ |` | `kind: 'data'` (equation text kept, `lookup.points = []`) |
| `x = A FUNCTION OF(...)` | empty equation |
| `x[a] = ...` + `x[b] = ...` | main definition + `elementEquations` |
| `x[d] :EXCEPT: [e] = ...` | expanded into explicit element definitions |
| `TABBED ARRAY(...)` | `1,2,3; 4,5,6;` list syntax |
| `[min,max,step]` in units | `range` |
| `.Group` sections, `:SUPPLEMENTARY` | `group`, `supplementary` |
| INITIAL TIME / FINAL TIME / TIME STEP / SAVEPER | `settings` (simple expressions are evaluated) |
| `15:` settings line | `settings.method` (best effort) |
| `:GRAPH` blocks | `graphs` |
| sketch views / variables / valves / clouds / comments / arrows | views, elements (stock/aux/flow/cloud/alias/comment), connectors |

Vensim stores half widths/heights; SysDynLab stores full `w`/`h`.
Shadow variables (`<x>`) become `alias` elements; `<Time>` and control
variables are dropped from the diagram.

Unsupported constructs (macros, reality checks, external data, IO objects,
images) are skipped or kept as text and reported in `warnings` with stable
`code`s (`mdl.macro`, `mdl.macroUsed`, `mdl.realityCheck`, `mdl.externalData`,
`mdl.ioObject`, `mdl.image`, `mdl.except`, `mdl.badLookup`, `mdl.badInteg`,
`mdl.mixedDefinition`, `mdl.controlExpression`, `mdl.missingControl`,
`mdl.sketchOnlyVariable`, `mdl.valveWithoutFlow`, `mdl.noViews`, `mdl.unparsable`).

## Tests

`pnpm --filter @sysdynlab/mdl test`. The corpus test runs when
[SDXorg/test-models](https://github.com/SDXorg/test-models) is cloned to
`fixtures-external/test-models`.
