# SysDynLab architecture

SysDynLab is a collaborative, browser-based system dynamics modeling tool: stock
& flow diagrams, causal loop diagrams, equations, simulation and analysis, with
import and export of Vensim `.mdl` files.

## Repository layout (pnpm monorepo, TypeScript everywhere)

| Path | Package | Purpose |
|------|---------|---------|
| `packages/model`  | `@sysdynlab/model`  | Model schema (types), name rules, Y.Doc <-> JSON mapping. No other deps than `yjs`. |
| `packages/engine` | `@sysdynlab/engine` | Equation parser, compiler, simulator (Euler/RK2/RK4), builtin functions, subscripts, units check, analysis (causes/uses/loops), sensitivity analysis. Isomorphic (browser Web Worker + Node). |
| `packages/mdl`    | `@sysdynlab/mdl`    | Vensim `.mdl` parser -> `Model`, and `Model` -> `.mdl` writer. |
| `packages/edit`   | `@sysdynlab/edit`   | Model editing shared by the editor and the API: refactorings (rename, delete with cascades, kind changes), name-based editing operations with automatic diagram layout and arrows, model diff -> Y.Doc patch, diagnosis and summaries for scripts/AI. |
| `apps/server`     | `@sysdynlab/server` | Fastify REST API, auth (local + OIDC/Authentik), PostgreSQL (Drizzle; PGlite fallback for dev), Hocuspocus (Yjs) collaboration WebSocket, snapshots, MCP server for AI assistants, Agent Skill / Python client downloads. Serves the built SPA in production. |
| `apps/web`        | `@sysdynlab/web`    | React SPA (Vite, Tailwind, Radix, CodeMirror, ECharts, i18next). |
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

`doc.getMap('liveTuning')` (`getSharedSlidersMap`) holds the Live Tuning slider
values shared by everybody who has the project open (constant key → number).
They override constants in the editors' simulations but are not part of the
`Model` (not exported, not in the undo history). Each user can switch to
private slider values in the Live Tuning panel (`sdl-live-tuning-sync` in
localStorage); viewers follow the shared values but cannot change them.

`doc.getMap('notebooks')` holds the project's Python notebooks (see
`packages/model/src/notebook.ts`): notebook id → `{ name, order, createdAt,
cells: Y.Map<cell id, { type, order, source: Y.Text, outputs, executionCount, execution }> }`.
Cell sources are `Y.Text` (edited together through y-codemirror.next), cells are
ordered by a fractional `order`, and outputs use the nbformat 4 structure (lossless
`.ipynb` import/export). Like the Live Tuning map they are not part of the `Model`:
not exported to `.mdl`, untouched by snapshot restores, copied by "duplicate".

## Python notebooks (`apps/web/src/editor/notebook`)

Python runs in the browser, not on the server: every user who runs a cell uses
their own kernel, a Web Worker with [Pyodide](https://pyodide.org) (CPython in
WebAssembly, `kernel/worker.ts`) and an IPython shell (`kernel/python/sdl_kernel.py`)
— magics, `display()`, inline matplotlib (with a Japanese font), completion,
colored tracebacks, `%pip install` through micropip. Outputs stream to the page,
are shown at once and written into the shared document (throttled; very large
values stay local), so collaborators see them without running anything.

| File | Purpose |
|---|---|
| `controller.ts` | `NotebookController`: notebook/cell edits (own undo manager), one kernel per notebook, execution queue, local vs. shared outputs, requests from Python (`set_constant`, `add_run`) |
| `kernel/KernelClient.ts`, `kernel/protocol.ts` | main-thread handle of the worker; interrupt through a `SharedArrayBuffer` (needs cross-origin isolation) |
| `kernel/runtime.ts` | the kernel itself (platform independent, tested in Node): package loading, PySD install, the `_sdl_bridge` module (model → `.mdl` via `@sysdynlab/mdl`, simulations via `@sysdynlab/engine`) |
| `kernel/python/sysdynlab.py` | the `sdl` module users call (`pysd_model`, `results`, `simulate`, `constants`, `variables`, `add_run`, `set_constant`, `save_mdl`, ...) |
| `kernel/config.ts`, `kernel/python-deps.json` | pinned Pyodide/PySD versions; CDN by default, `/python/` when `scripts/vendor-python.mjs` copied them into the app |
| `NotebookView.tsx`, `NotebookCell.tsx`, `CellEditor.tsx`, `Outputs.tsx` | UI: Jupyter-like keys, collaborative CodeMirror cells, sanitized rich output |

PySD 3.14 needs a few pure-Python wheels besides Pyodide's packages (installed
with `deps=False`; `black`, used only to format generated code, is a stub). The
model reaches PySD through our `.mdl` writer; `pnpm --filter @sysdynlab/web test kernel`
runs the kernel, PySD and the starter notebook with a real Pyodide when
`fixtures-external/pyodide-cache` exists.

Security: notebook output can come from any collaborator, so HTML is sanitized
(DOMPurify) and rendered in a shadow root with `contain: content`; Markdown is
sanitized. Notebook code runs with the page's origin, so the API ignores the
session cookie unless the request also carries the session's proof (see
*Authentication*), which a Web Worker cannot read.

## Engine API (`@sysdynlab/engine`)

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
  constants: ConstantInfo[];        // tunable constants: { name, key, varId, value, range? } (Live Tuning sliders, sensitivity)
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

All bodies JSON. Auth by session cookie `sdl_session` (httpOnly, SameSite=Lax).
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
| POST | `/api/users/me/tokens` | `{ name, expiresInDays?, readOnly? }` (browser session only) | `{ token, info }` — token shown once |
| DELETE | `/api/users/me/tokens/:id` | browser session only | `{ ok }` |
| GET  | `/api/users/me/editors` | — | `{ editors: OpenEditor[] }` — what the user has open in SysDynLab, most recently used window first (see *What the user has open*) |

Scripts authenticate with `Authorization: Bearer sdlt_...` (personal API token) instead of the cookie.
`ApiToken = { id, name, prefix, readOnly, createdAt, lastUsedAt, expiresAt }`. A read-only token may only
make GET requests and `POST …/simulate`, `POST …/edit` with `dryRun`, and `POST /api/mcp` (reading tools);
anything else is `403 read_only_token`.

`User = { id, email, name, color, locale, hasPassword, providers: string[], createdAt }`

### Projects
| Method | Path | Body | Response |
|---|---|---|---|
| GET    | `/api/projects` | – | `{ projects: ProjectSummary[] }` |
| POST   | `/api/projects` | `{ name, description?, model?: Model, mdl?: string }` | `{ project }` |
| GET    | `/api/projects/:id` | – | `{ project }` |
| PATCH  | `/api/projects/:id` | `{ name?, description? }` (editor+) | `{ project }` |
| DELETE | `/api/projects/:id` | owner only | `{ ok }` |
| POST   | `/api/projects/:id/duplicate` | `{ name? }` | `{ project }` |
| GET    | `/api/projects/:id/model` | – | `Model` (JSON) |
| PUT    | `/api/projects/:id/model` | `Model` (JSON) or `.mdl` text (`text/plain`) (editor+) | `{ ok, warnings, diagnosis }` (snapshot of the previous state first) |
| GET    | `/api/projects/:id/summary` | – | `ModelSummary & { diagnosis }` (variables by name, flows with their stocks, no geometry) |
| POST   | `/api/projects/:id/edit` | `{ ops: EditOp[], dryRun?, links?: 'sync'\|'add'\|'none' }` (editor+; dry run: viewer+) | `{ changed, dryRun, results, warnings, diagnosis }` |
| GET    | `/api/projects/:id/export?format=mdl\|json` | – | file download |
| POST   | `/api/projects/:id/simulate` | `{ overrides?, settings?, variables? }` | `{ time: number[], series: Record<string, number[]>, diagnostics, error?, unknownOverrides? }` |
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
| GET    | `/api/events` | browser session | Server-Sent Events stream of the user's events (see below) |
| GET    | `/api/projects/:id/notebooks[/:nb]` | – | notebooks / one notebook (`:nb` = id or name) with sources and output text |
| POST   | `/api/projects/:id/notebooks/:nb/cells` | `{ cells, after?, run?, timeoutSeconds? }` (editor+) | `{ notebook, cellIds, created, run? }` |
| PATCH/DELETE | `/api/projects/:id/notebooks/:nb/cells/:cellId` | `{ source }` (editor+) | `{ ok }` |
| POST   | `/api/projects/:id/notebooks/:nb/run` | `{ cellIds?, timeoutSeconds? }` (editor+) | outputs from the user's browser (see *Notebook runs*) |
| POST   | `/api/notebook-runs/:rid/claim`, `/api/notebook-runs/:rid/result` | browser session | the editor's side of a notebook run |
| POST   | `/api/mcp` | JSON-RPC (Model Context Protocol) | see *MCP server* below |
| GET    | `/api/integrations/skill.zip`, `/api/integrations/sysdynlab.py` | public | Agent Skill / Python client for this server |
| POST   | `/api/integrations/skill.zip`, `/api/integrations/sysdynlab.py` | `{ token }` (browser session; one of the user's tokens) | the same with the token written into the script (`Cache-Control: no-store`) |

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

### Editing operations (`@sysdynlab/edit`)

`EditOp` (`packages/edit/src/ops.ts`, zod schemas with descriptions) addresses variables by
name: `addVariable`, `updateVariable`, `renameVariable`, `deleteVariable`, `connectFlow`,
`addLink`, `deleteLink`, `moveVariable`, `moveElement`, `deleteElement`, `addComment`,
`addGraph`, `addView`, `renameView`, `deleteView`, `setSettings`, `setInfo`, `addDimension`,
`updateDimension`, `deleteDimension`, `setScenario`, `deleteScenario`. `applyOps(model, ops)`
validates them (strict objects: unknown fields are errors), applies them to a copy, draws the
arrows of changed equations, places new elements (`layout.ts`: stocks in rows, pipes routed
around obstacles, auxiliaries next to related variables, room for Live Tuning sliders and
sparklines) and returns the result with a `ModelPatch`. The server writes the patch inside
`collab.mutate` (computed from the live document in the same synchronous step), notifies the
open editors (`model-edited` stateless message → toast) and, at most every 10 minutes per
project, saves a snapshot first. The notebook kernel applies the same operations to its copy
of the model and posts the patch to the page, which writes it as a local, undoable change.

### MCP server

`POST /api/mcp` implements the Model Context Protocol (JSON-RPC 2.0, Streamable HTTP
transport, stateless: every POST gets a JSON response; `GET`/`DELETE` → 405; protocol versions
2024-11-05 … 2025-11-25) in `apps/server/src/mcp`. It needs an API token (401 with
`WWW-Authenticate: Bearer` otherwise). Tools: `get_current_context`, `list_projects`, `create_project`, `get_model`,
`edit_model`, `simulate`, `analyze_loops`, `export_mdl`, `list_functions`, `list_snapshots`,
`create_snapshot`, `restore_snapshot`, `list_notebooks`, `read_notebook`, `add_notebook_cells`,
`update_notebook_cell`, `run_notebook_cells` (outputs as text, plots as image content); tools that
write are hidden from read-only tokens. Projects are given by
id, editor URL or exact name; without one, the tools use the project the user has open, the notebook
tools the notebook that is open (or the one that has the given cell), and `edit_model` draws new
variables in the view the user is looking at. New notebooks only with `create: true`. Tool errors (invalid operations, unknown names) are returned as
results with `isError: true` so that the model can correct itself. The server instructions
(`apps/server/src/integrations/guide.ts`) are shared with the Agent Skill's `SKILL.md`.

### What the user has open

So that an assistant works on what the user sees (and not on another project with a similar name), each
editor window publishes in its awareness state the view (`view`), the notebook (`notebook`), `layout`
(diagram / notebook / split), the selection, the variable being edited, and `activeAt`, the time the window
was last used (focus, click, key; `EditorSession` in `apps/web/src/editor/session/collab.ts`).
`apps/server/src/collab/presence.ts` keeps these states per connection: awareness updates are relayed
between clients unchecked, so a collaborator could overwrite somebody else's state in the shared awareness;
the tracker files every update under the connection that sent it, a connection only speaks for the clients
it introduced, and a user's windows are read from that user's own connections only. `activeAt` is never
later than when the server heard of it. The page, for its part, publishes its own state again when another
client sends one for it, instead of adopting it. `apps/server/src/projects/openEditors.ts` turns the windows
into project, view and notebook names and selected variables for MCP `get_current_context`,
`GET /api/users/me/editors` and the skill's `context` command; edits (`editProject`) and the notebook
kernel (`sdl.edit`) pass the view to the operations as their `defaultView`.

### Notebook runs

Python runs in the browser, so `…/notebooks/:nb/run` (and MCP `run_notebook_cells`) hands the run
to a browser of the same user (`apps/server/src/notebooks/runs.ts`): the server sends the user's
editor connections of the project a `notebook-run` stateless message carrying only a request id;
a page claims it with its session (first one wins; the others get 409), gets the cell ids, runs
them through its `NotebookController` like the Run button, and posts the outputs back (text, errors,
PNG/JPEG; HTML dropped). Because clients can broadcast stateless messages, the message itself
never makes a page run anything: a request must be claimable by that page's own user. No editor
connection → `409 no_browser`; not claimed within 20 s → `409 no_browser`; no result within the
timeout → `{ status: 'timeout' }` (the cells keep running; outputs land in the notebook).

### User events (Server-Sent Events)

`GET /api/events` keeps a `text/event-stream` open for the signed-in user
(one per tab; heartbeat comments every 25 s). The page reads it with fetch
(`apps/web/src/lib/sse.ts`) to send the session proof in its header, reconnects
after 3 s when it drops (30 s when refused) and then refetches the project list; tabs hidden for 30 s close
their stream to free the browser's HTTP/1.1 connections and catch up when shown
again). Event names equal `type`:

```ts
type Actor = { id, name } | null              // null: the user did it themselves
{ type: 'project-added', projectId, projectName, by: Actor }        // created, duplicated, shared, invitation accepted
{ type: 'project-updated', projectId, reason: 'meta' | 'members' | 'content' }
{ type: 'project-removed', projectId, projectName, by: Actor, deleted: boolean }
```

`apps/web/src/lib/serverEvents.tsx` refreshes the affected queries, highlights
projects that appear in the list and tells the user when somebody else shared
or unshared a project. The fan-out (`apps/server/src/events/hub.ts`) is in
process; several server instances would need a pub/sub channel behind it.

### Collaboration WebSocket

`ws(s)://<host>/collab` — Hocuspocus protocol. Document name = project id.
The client obtains a token via `POST /api/collab/token` and passes it as the
Hocuspocus `token`. Viewers get a read-only connection. Awareness state:

```ts
{ user: { id, name, color }, view?: string, cursor?: { x, y } | null, selection?: string[], editing?: string /* varId */,
  slider?: string /* constant key of the shared Live Tuning slider being moved */ }
```

The server persists the document (debounced) into `projects.ydoc` and keeps
`projects.updated_at` current.

## Built-in AI features (optional, `apps/server/src/ai`, `apps/web/src/editor/ai`)

With `AI_ROUTER_URL` and `AI_ROUTER_TOKEN` set, the server offers an AI assistant and equation
predictions through an [AI-Router](https://github.com/sskrc/ai-router) (OpenAI-compatible
`/v1/chat/completions`). Without them no route is registered, `/api/auth/config` says `ai: null` and
the editor shows nothing of it (the embedded editor never has it: `EditorFeatures.ai`).

- Only the server talks to the AI-Router (it refuses browser origins; the token is a secret). The
  routes accept signed-in users of the editor only, not API tokens: `GET /api/ai/status`,
  `POST /api/ai/chat` (one answer, streamed as newline-delimited JSON: `text`, `reasoning`, `wait`,
  `tool_calls`, `done`, `error`) and `POST /api/ai/suggest` (one predicted expression).
  Limits: per user and hour, and `AI_REQUESTS_PER_HOUR` for all users together (accounts are free
  where registration is open), counted only for requests the server would answer.
- The server writes the instructions and offers the tools of `@sysdynlab/edit/assistant`
  (`get_variables`, `edit_model` — the editing operations of `ops.ts` —, `simulate`,
  `analyze_loops`, `list_functions`; viewers do not get `edit_model`). **The browser runs the
  tools** on the open model and sends their results with the next request: `edit_model` is
  `applyOps` + `EditorActions.applyPatch`, i.e. one undo step of the user, like the notebooks'
  `sdl.edit()`. The model reaches the language model as compact text (`modelContextText`).
- Predictions are CodeMirror "ghost text" (`ai/ghost.ts`) in the inspector's equation and initial
  value fields: asked for after a pause with the cursor at the end, never part of the document
  until Tab (or a tap) accepts them; the editor drops predictions that do not parse or use names
  the model does not have.
- Tests: `apps/server/test/ai.test.ts` with a stand-in AI-Router (`test/fakeAiRouter.ts`); the
  end-to-end tests run the same stand-in for every test (`e2e/fakeAiRouter.ts`, scripted through
  `POST /__script` in `e2e/assistant.spec.ts`).

## Authentication

- Local accounts (email + password, argon2id). Can be disabled (`AUTH_LOCAL=false`).
- OIDC providers configured by env (`OIDC_PROVIDERS` JSON or `OIDC_<ID>_*`).
  Authentik is the reference IdP; Google login is configured *in Authentik* as a
  source, so SysDynLab only speaks OIDC to Authentik. A direct Google OIDC
  provider also works with the same mechanism.
- Users are matched by `(provider, subject)`; on first login an existing local
  user with the same verified email is linked.
- Session proof: besides the httpOnly `sdl_session` cookie the server sets a
  readable `sdl_csrf` cookie (an HMAC of the session token). Requests authenticated
  by the session cookie must echo it in the `X-SDL-CSRF` header (never in the URL: the
  page reads the event stream `/api/events` with fetch, not EventSource); otherwise
  they are treated as anonymous. Only the
  page can read the cookie — not Python running in a notebook's Web Worker. API
  tokens (`Authorization: Bearer`) are unaffected.
- Every response carries `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless` (cross-origin isolation for the
  notebook kernel's interrupt buffer).

## Web app structure (`apps/web/src`)

| Path | Purpose |
|---|---|
| `editor/session/` | `EditorSession` (Y.Doc, model snapshot, connection state, presence) with `CollabSession` (a project on the server, through Hocuspocus) and `LocalSession` (a document in the page, for the embedded editor); `ModelStore` (incremental immutable snapshot), `EditorActions` (all mutations, per-user undo; refactorings and patches from `@sysdynlab/edit`), transaction `origins`, hooks |
| `editor/features.ts` | `EditorFeatures`: what the editor shows besides the model (server features, notebooks, language/theme menus, tour); `APP_FEATURES` / `EMBED_FEATURES` |
| `embed/` | The editor for other applications (`embed.html`, `pnpm build:embed`): `EmbedApp` (one file at a time over `postMessage`), `EmbeddedFile` (dirty state, save, changes made elsewhere as patches), `protocol.ts` (`sdl-embed/1`). See docs/EMBEDDING.md |
| `editor/canvas/` | SVG diagram editor: geometry (arcs through a control point, orthogonal pipe routing), nodes, tools, inline editor, context menu, remote cursors; touch gestures (two-finger pinch/pan, long press for the menu or an area, double tap, a wider hit area for fingers) and the phone's selection bar |
| `lib/media.ts` | `useCompact()` (`COMPACT_QUERY`: phones and small windows) and `useCoarsePointer()`. Compact, `EditorLayout` shows the diagram or a notebook alone, the tools in a row at the bottom, and the side and results panels as sheets, one at a time (opening one closes the other, see `uiStore`), below the diagram or — a phone on its side — next to it; the top bar keeps undo and run and moves the rest into its menu. The compact layout always starts with the diagram alone (`setCompactLayout` keeps the large layout's panels for when the window is large again), and its sheets are not saved over the large layout's preferences. In a low window of the large layout the tool column becomes a row and the results panel takes at most half of the height |
| `editor/inspector/` | Variable inspector (CodeMirror equation editor with completion/lint, lookup editor), model panel, Live Tuning |
| `editor/results/` | ECharts graphs, table, causes strip, runs, sensitivity, optimization |
| `editor/analysis/` | Check, causes/uses trees, loops, units, equation document |
| `editor/sim/` | Worker protocol, worker, `SimController` (debounced compile, auto-run, scenarios) |
| `editor/io/` | `.mdl`/JSON import, `.mdl`/JSON/SVG/PNG/CSV export, templates |
| `editor/notebook/` | Python notebooks: controller, Pyodide kernel (Web Worker), UI (see *Python notebooks*) |
| `plugins/` | Plugin registry and engine extension point |
| `i18n/` | i18next setup, `locales/en.ts` and `locales/ja.ts` (type-checked to have the same keys) |

## Tests

| Command | What |
|---|---|
| `pnpm test` | vitest in every package (engine numerics, parser, mdl round trips, editing operations and layout, server API incl. real WebSocket clients, a mock OIDC provider, the official MCP SDK client and the Python client) |
| `pnpm test:compat` | SDXorg Vensim test models: our `.mdl` parser + engine vs. Vensim's reference output |
| `pnpm e2e` | Playwright browser tests (auth, modeling with the tools, undo/redo, rename, import, two-user collaboration, viewer role, Python notebook with PySD, a phone with touch gestures: `e2e/mobile.spec.ts`) |

## Extensibility

- Engine: `registerFunction` (new builtin functions, with docs in several
  languages), pluggable integrators.
- MDL: importer/exporter are plain functions; other formats (XMILE, JSON) can be
  added next to them.
- Web: a plugin registry (`apps/web/src/plugins`) for result panels,
  exporters/importers and translations. See `docs/EXTENDING.md`.
- Embedding: the editor runs without the server in a frame of another application
  (`embed.html`, protocol `sdl-embed/1`, released as `sysdynlab-embed.tar.gz`; docs/EMBEDDING.md).
- Server: REST API (`/edit`, `/simulate`, …), MCP server for AI assistants, Agent Skill and a
  Python client allow headless use from scripts and AI agents (`docs/EXTENDING.md` §5).
