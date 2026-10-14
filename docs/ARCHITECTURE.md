# WebVensim architecture

WebVensim is a collaborative, browser-based system dynamics modeling tool with
Vensim-level functionality (stock & flow diagrams, causal loop diagrams,
equations, simulation, analysis) and Vensim `.mdl` import/export.

## Repository layout (pnpm monorepo, TypeScript everywhere)

| Path | Package | Purpose |
|------|---------|---------|
| `packages/model`  | `@webvensim/model`  | Model schema (types), name rules, Y.Doc <-> JSON mapping. No other deps than `yjs`. |
| `packages/engine` | `@webvensim/engine` | Equation parser, compiler, simulator (Euler/RK2/RK4), builtin functions, subscripts, units check, analysis (causes/uses/loops), sensitivity analysis. Isomorphic (browser Web Worker + Node). |
| `packages/mdl`    | `@webvensim/mdl`    | Vensim `.mdl` parser -> `Model`, and `Model` -> `.mdl` writer. |
| `apps/server`     | `@webvensim/server` | Fastify REST API, auth (local + OIDC/Authentik), PostgreSQL (Drizzle; PGlite fallback for dev), Hocuspocus (Yjs) collaboration WebSocket, snapshots. Serves the built SPA in production. |
| `apps/web`        | `@webvensim/web`    | React SPA (Vite, Tailwind, Radix, CodeMirror, ECharts, i18next). |
| `deploy/`         | – | Docker Compose (app + postgres, optional Authentik profile + blueprint). |

Workspace packages are consumed as TypeScript source (`"main": "src/index.ts"`),
bundled by Vite (web) and tsup (server). Tests use vitest.

## Model

See `packages/model/src/types.ts` — it is the contract. Key points:

- Variables are referenced **by name** inside equations. Names are case-,
  whitespace- and underscore-insensitive (`canonicalName`).
- A stock stores its net rate (`equation`) and `initial` separately
  (Vensim `INTEG(equation, initial)`).
- An aux/flow with a `lookup` means `WITH LOOKUP(equation, lookup)`.
- Sketch: views contain elements (stock/aux/flow/cloud/alias/comment) and
  connectors (info arrows). A flow element is a valve; its pipe goes from
  `from` to `to` (stock or cloud element ids).
- Scenarios (named constant overrides) and graph definitions are part of the
  shared document so collaborators see the same ones.

### Y.Doc layout

`doc.getMap('info' | 'settings')` hold plain fields; `doc.getMap(coll)` for
`variables, dimensions, views, elements, connectors, scenarios, graphs` is a
`Y.Map<id, Y.Map<field, JSONValue>>`. Helpers: `modelToYDoc`, `yDocToModel`,
`putEntity`, `patchEntity`, `deleteEntity`, `replaceDocContent`,
`encodeModel`, `decodeModel`.

## Engine API (`@webvensim/engine`)

```ts
// Parsing / text utilities (used by the editor)
parseExpression(text: string): { ast: Expr | null; errors: ParseError[] }   // ParseError {message, start, end}
referencedNames(text: string): string[]                 // canonical names of referenced variables (not functions)
renameInEquation(text: string, oldName: string, newName: string): string
listFunctions(): FunctionInfo[]                          // builtin + registered (for autocomplete/help)
registerFunction(def: FunctionDef): void                 // plugin extension point
formatValue(v: number): string

// Compilation & simulation
compile(model: Model, opts?: CompileOptions): CompileResult
interface CompileResult {
  diagnostics: Diagnostic[];        // errors & warnings (never throws for model errors)
  program: Program | null;          // null if there are errors
}
interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;                     // stable i18n key, e.g. 'eq.syntax', 'eq.unknownVariable', 'units.mismatch'
  params?: Record<string, string | number>;
  message: string;                  // English fallback
  varId?: string; varName?: string;
  field?: 'equation' | 'initial' | 'units' | 'lookup';
  start?: number; end?: number;     // character span inside the field
}
interface Program {
  outputs: OutputInfo[];            // one per scalar series: { key: 'Population[north]', varId, name, subscripts: string[], kind, units }
  constants: ConstantInfo[];        // tunable constants: { name, key, varId, value, range? } (SyntheSim sliders, sensitivity)
  run(opts?: RunOptions): SimResult;
}
interface RunOptions {
  overrides?: Record<string, number>;     // key (e.g. 'birth rate' or 'x[a]') -> value; canonical or display names accepted
  settings?: Partial<SimSettings>;
  seed?: number;                           // for RANDOM functions
}
interface SimResult {
  time: Float64Array;
  series: Record<string, Float64Array>;   // keyed by OutputInfo.key
  error?: { code: string; message: string; time?: number; varName?: string };
}

// Analysis
analyze(model: Model): Analysis          // dependency graph by var id
interface Analysis {
  causes(varId: string): string[];       // direct inputs (var ids)
  uses(varId: string): string[];         // direct outputs (var ids)
  loops(opts?: { maxLoops?: number; through?: string }): Loop[];  // Loop { varIds: string[]; polarity: '+'|'-'|'?' }
}
checkUnits(model: Model): Diagnostic[]
runSensitivity(program: Program, cfg: SensitivityConfig): SensitivityResult   // Monte Carlo
```

The web app runs `compile` and `run` inside a Web Worker (`apps/web/src/editor/sim/worker.ts`).
The implemented API has a few additions (e.g. `Diagnostic.defIndex`, `program.resolveKey`,
`analyze().tree`, `checkSketch`, `optimize`); see `packages/engine/README.md`. Generated simulation
code uses `new Function`, so a Content-Security-Policy must allow `'unsafe-eval'` for the worker.

## REST API (`apps/server`, prefix `/api`)

All bodies JSON. Auth by session cookie `wv_session` (httpOnly, SameSite=Lax).
Errors: `{ error: { code: string, message: string } }` with proper HTTP status.

### Auth
| Method | Path | Body / notes | Response |
|---|---|---|---|
| GET  | `/api/auth/config` | – | `{ local: boolean, registration: boolean, oidc: { id, name }[] }` |
| POST | `/api/auth/register` | `{ email, password, name }` | `{ user }` + cookie |
| POST | `/api/auth/login` | `{ email, password }` | `{ user }` + cookie |
| POST | `/api/auth/logout` | – | `{ ok: true }` |
| GET  | `/api/auth/me` | – | `{ user }` or 401 |
| GET  | `/api/auth/oidc/:provider/login?returnTo=/path` | redirect to IdP (PKCE) | 302 |
| GET  | `/api/auth/oidc/:provider/callback` | IdP redirect target | 302 to `returnTo` |
| PATCH | `/api/users/me` | `{ name?, locale?, color? }` | `{ user }` |
| POST | `/api/users/me/password` | `{ currentPassword?, newPassword }` | `{ ok }` |
| GET  | `/api/users/me/tokens` | browser session only | `{ tokens: ApiToken[] }` |
| POST | `/api/users/me/tokens` | `{ name, expiresInDays? }` (browser session only) | `{ token, info }` — token shown once |
| DELETE | `/api/users/me/tokens/:id` | browser session only | `{ ok }` |

Scripts authenticate with `Authorization: Bearer wvt_...` (personal API token) instead of the cookie.

`User = { id, email, name, color, locale, hasPassword, providers: string[], createdAt }`

### Projects
| Method | Path | Body | Response |
|---|---|---|---|
| GET    | `/api/projects` | – | `{ projects: ProjectSummary[] }` |
| POST   | `/api/projects` | `{ name, description?, model?: Model }` | `{ project }` |
| GET    | `/api/projects/:id` | – | `{ project }` |
| PATCH  | `/api/projects/:id` | `{ name?, description? }` (editor+) | `{ project }` |
| DELETE | `/api/projects/:id` | owner only | `{ ok }` |
| POST   | `/api/projects/:id/duplicate` | `{ name? }` | `{ project }` |
| GET    | `/api/projects/:id/model` | – | `Model` (JSON) |
| GET    | `/api/projects/:id/export?format=mdl\|json` | – | file download |
| POST   | `/api/projects/:id/simulate` | `{ overrides?, settings? }` | `{ time: number[], series: Record<string, number[]>, diagnostics }` |
| GET    | `/api/projects/:id/members` | – | `{ members: Member[] }` |
| POST   | `/api/projects/:id/members` | `{ email, role }` (owner) | `{ member }` |
| PATCH  | `/api/projects/:id/members/:userId` | `{ role }` (owner) | `{ member }` |
| DELETE | `/api/projects/:id/members/:userId` | owner, or self (leave) | `{ ok }` |
| GET    | `/api/projects/:id/invites` | owner | `{ invites: Invite[] }` |
| POST   | `/api/projects/:id/invites` | `{ role }` (owner) | `{ invite }` (`invite.token`) |
| DELETE | `/api/projects/:id/invites/:token` | owner | `{ ok }` |
| POST   | `/api/invites/:token/accept` | logged in | `{ project }` |
| GET    | `/api/projects/:id/snapshots` | – | `{ snapshots: Snapshot[] }` |
| POST   | `/api/projects/:id/snapshots` | `{ label }` (editor+) | `{ snapshot }` |
| POST   | `/api/projects/:id/snapshots/:sid/restore` | editor+ | `{ ok }` (live doc content replaced, clients sync) |
| DELETE | `/api/projects/:id/snapshots/:sid` | editor+ | `{ ok }` |
| GET    | `/api/projects/:id/snapshots/:sid/model` | – | `Model` |
| POST   | `/api/collab/token` | `{ projectId }` | `{ token, role }` (short-lived HMAC token for the WebSocket) |

```ts
type Role = 'owner' | 'editor' | 'viewer';
ProjectSummary = { id, name, description, role: Role, owner: { id, name, email }, updatedAt, createdAt, memberCount }
Project = ProjectSummary
Member = { userId, email, name, color, role, joinedAt }
Invite = { token, role, createdAt, expiresAt }
Snapshot = { id, label, createdAt, createdBy: { id, name } | null }
```

Additions implemented by the server (all backwards compatible):

- `GET /api/invites/:token` → `{ projectId, projectName, role, invitedBy, expiresAt }` (invite landing page)
- `PATCH /api/projects/:id/members/:userId { role: "owner" }` transfers ownership (old owner becomes editor)
- restoring a snapshot first saves the current state as `Before restore: <label>`
- OIDC failures redirect to `/login?error=oidc_state|oidc_failed|oidc_denied|oidc_unavailable|oidc_email_conflict`
- removing a member or changing a role closes/downgrades their live WebSocket connection
- state-changing requests with an `Origin` other than `PUBLIC_URL` (or `EXTRA_ORIGINS`) get `403 csrf_rejected`

### Collaboration WebSocket

`ws(s)://<host>/collab` — Hocuspocus protocol. Document name = project id.
The client obtains a token via `POST /api/collab/token` and passes it as the
Hocuspocus `token`. Viewers get a read-only connection. Awareness state:

```ts
{ user: { id, name, color }, view?: string, cursor?: { x, y } | null, selection?: string[], editing?: string /* varId */ }
```

The server persists the document (debounced) into `projects.ydoc` and keeps
`projects.updated_at` current.

## Authentication

- Local accounts (email + password, argon2id). Can be disabled (`AUTH_LOCAL=false`).
- OIDC providers configured by env (`OIDC_PROVIDERS` JSON or `OIDC_<ID>_*`).
  Authentik is the reference IdP; Google login is configured *in Authentik* as a
  source, so WebVensim only speaks OIDC to Authentik. A direct Google OIDC
  provider also works with the same mechanism.
- Users are matched by `(provider, subject)`; on first login an existing local
  user with the same verified email is linked.

## Web app structure (`apps/web/src`)

| Path | Purpose |
|---|---|
| `editor/session/` | `CollabSession` (Y.Doc + Hocuspocus provider + awareness), `ModelStore` (incremental immutable snapshot), `EditorActions` (all mutations, per-user undo), hooks |
| `editor/canvas/` | SVG diagram editor: geometry (arcs through a control point, orthogonal pipe routing), nodes, tools, inline editor, context menu, remote cursors |
| `editor/inspector/` | Variable inspector (CodeMirror equation editor with completion/lint, lookup editor), model panel, SyntheSim |
| `editor/results/` | ECharts graphs, table, causes strip, runs, sensitivity, optimization |
| `editor/analysis/` | Check, causes/uses trees, loops, units, equation document |
| `editor/sim/` | Worker protocol, worker, `SimController` (debounced compile, auto-run, scenarios) |
| `editor/io/` | `.mdl`/JSON import, `.mdl`/JSON/SVG/PNG/CSV export, templates |
| `plugins/` | Plugin registry and engine extension point |
| `i18n/` | i18next setup, `locales/en.ts` and `locales/ja.ts` (type-checked to have the same keys) |

## Tests

| Command | What |
|---|---|
| `pnpm test` | vitest in every package (engine numerics, parser, mdl round trips, server API incl. real WebSocket clients and a mock OIDC provider) |
| `pnpm test:compat` | SDXorg Vensim test models: our `.mdl` parser + engine vs. Vensim's reference output |
| `pnpm e2e` | Playwright browser tests (auth, modeling with the tools, undo/redo, rename, import, two-user collaboration, viewer role) |

## Extensibility

- Engine: `registerFunction` (new builtin functions, with docs in several
  languages), pluggable integrators.
- MDL: importer/exporter are plain functions; other formats (XMILE, JSON) can be
  added next to them.
- Web: a plugin registry (`apps/web/src/plugins`) for result panels,
  exporters/importers and translations. See `docs/EXTENDING.md`.
- Server: REST API + `/simulate` allow headless use from scripts.
