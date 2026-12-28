# Extending SysDynLab / 拡張ガイド

SysDynLab is built from small packages with explicit extension points.
日本語の要約は各節の末尾にあります。

## 1. New equation functions (engine)

Functions are registered with `registerFunction` from `@sysdynlab/engine`. Because
simulations run in a Web Worker, register them in
`apps/web/src/plugins/engineExtensions.ts` — that module is imported by both the main
thread (for autocomplete and the function reference) and the worker (for simulation).
The server can register the same functions before calling `compile`.

```ts
import { registerFunction } from '@sysdynlab/engine';

registerFunction({
  name: 'CLAMP',
  signature: 'CLAMP(x, low, high)',
  category: 'math',
  description: {
    en: 'Limits x to the interval [low, high].',
    ja: 'x を [low, high] の範囲に収めます。',
  },
  minArgs: 3,
  maxArgs: 3,
  units: 'same-as-first', // for the units check
  impl: (x, lo, hi) => Math.min(hi, Math.max(lo, x)),
});
```

- `usesTime: true` appends `time` and `timeStep` to the arguments.
- Functions are pure (stateless). Stateful behavior is best modeled with stocks.
- Note that `.mdl` files containing custom functions cannot be opened by Vensim.
- Registering a name again replaces the function. `unregisterFunction(name)` removes it
  (e.g. when a plugin is switched off, or in tests): models that use it no longer compile.

> 日本語: 関数は `apps/web/src/plugins/engineExtensions.ts` で `registerFunction` を呼んで追加します。
> このファイルは画面側とシミュレーション用 Worker の両方で読み込まれます。
> 同じ名前で登録し直すと置き換わり、`unregisterFunction(name)` で取り除けます（以後その関数を使うモデルは
> コンパイルできません）。

## 2. Importers, exporters and result panels (web)

`apps/web/src/plugins/registry.ts` defines `SysDynLabPlugin`:

```ts
import { registerPlugin } from '@/plugins';

registerPlugin({
  id: 'acme.xmile',
  name: 'XMILE support',
  importers: [
    {
      id: 'xmile',
      label: { en: 'XMILE', ja: 'XMILE' },
      extensions: ['xmile', 'stmx'],
      import: ({ bytes }) => ({ model: parseXmile(new TextDecoder().decode(bytes)), warnings: [] }),
    },
  ],
  exporters: [
    {
      id: 'xmile',
      label: { en: 'XMILE (.xmile)', ja: 'XMILE (.xmile)' },
      extension: 'xmile',
      mime: 'application/xml',
      export: (model, { projectName }) => toXmile(model, projectName),
    },
  ],
  resultPanels: [
    { id: 'phase', label: { en: 'Phase plot', ja: '位相図' }, component: PhasePlot },
  ],
  translations: { en: { acme: { hello: 'Hello' } }, ja: { acme: { hello: 'こんにちは' } } },
});
```

- Importers are picked by file extension (projects page and *More ▸ Import into this project*).
- Exporters appear in *More ▸ Export*.
- Result panels become tabs in the bottom panel. Inside a panel you can use the editor
  hooks (`useModel`, `useEditor`) and the simulation store (`useSim`).
- Register plugins in `registerBuiltinPlugins()` (`apps/web/src/plugins/index.ts`).
  `builtin/markdownDoc.ts` is a complete, small example.

> 日本語: `registerPlugin` でインポーター・エクスポーター・結果パネル・翻訳を追加できます。
> 例として `plugins/builtin/markdownDoc.ts`（式ドキュメントの Markdown 出力）があります。

## 3. Model schema and collaborative editing

The model (`packages/model/src/types.ts`) is stored in a Yjs document. Every entity is a
`Y.Map`, so concurrent edits of different fields merge automatically. All edits in the
web app go through `EditorActions` (`apps/web/src/editor/session/actions.ts`), which
groups them into undo steps per user. Refactorings with cascading effects (renaming,
deleting, changing a variable's kind) live in `packages/edit` and are shared with the
editing API: they change a plain copy of the model, and the difference is written to the
document as a field-level patch (`diffModels` / `applyModelPatch`). When adding a field:

1. add it to the TypeScript type (optional fields keep old documents valid),
2. read/write it through `patchEntity` / `EditorActions`,
3. map it in `packages/mdl` if it has a Vensim equivalent.

> 日本語: 新しい項目は `packages/model/src/types.ts` に任意項目として追加し、
> 編集は `EditorActions` 経由で行ってください（ユーザーごとの Undo とリアルタイム同期が効きます）。

## 4. Adding a UI language

1. Copy `apps/web/src/i18n/locales/en.ts` to e.g. `ko.ts` and translate it
   (`const ko: Translation = { ... }` — the type checker reports missing keys).
2. Register it in `apps/web/src/i18n/index.ts` (`resources` and `LANGUAGES`).
3. Engine function descriptions use `description[locale]` with English fallback;
   engine diagnostics are translated under `diag.codes.<area>.<code>`.

> 日本語: `en.ts` をコピーして翻訳し、`i18n/index.ts` に登録します。キーの漏れは型チェックで検出されます。

## 5. Scripts and AI assistants: REST API, MCP, Agent Skill, Python

Everything the UI does is available over HTTP (`docs/ARCHITECTURE.md`). Create a personal
API token in *Account settings ▸ AI assistants & scripts* and send it as a Bearer token (no cookies or
CSRF headers needed). A **read-only** token can read and simulate projects but not change
them. Tokens act with the permissions of their owner, can be revoked at any time, and
cannot create other tokens (that requires a browser session).

```bash
TOKEN=sdlt_...   # shown once when you create it
API=http://localhost:4000/api

curl -H "Authorization: Bearer $TOKEN" $API/projects                      # your projects
curl -H "Authorization: Bearer $TOKEN" $API/projects/<id>/summary         # variables, settings, problems
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"overrides":{"contact rate":8},"variables":["Infected"]}' $API/projects/<id>/simulate
curl -H "Authorization: Bearer $TOKEN" -o model.mdl "$API/projects/<id>/export?format=mdl"
```

### Editing a model: operations

`POST /api/projects/:id/edit` changes the model with a list of operations. Variables are
addressed by name. The operations are applied in one transaction — collaborators see the
change live, as one update — or, if one is invalid, not at all (`400 invalid_op` with
`opIndex` and a message such as `ops[1] (updateVariable): Unknown variable "Infectd". Did you mean "Infected"?`).

```bash
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' $API/projects/<id>/edit -d '{
  "ops": [
    {"op": "addVariable", "name": "Population", "kind": "stock", "initial": "1000", "units": "people"},
    {"op": "addVariable", "name": "births", "kind": "flow", "to": "Population",
     "equation": "Population * birth rate", "units": "people/Year"},
    {"op": "addVariable", "name": "birth rate", "equation": "0.03", "units": "1/Year"},
    {"op": "setSettings", "finalTime": 50, "timeUnits": "Year"}
  ]}'
# -> { changed, results: [...one per operation...], warnings, diagnosis: { ok, errors, warnings, problems } }
```

- Operations: `addVariable`, `updateVariable` (`null` removes a field), `renameVariable` (references are
  renamed too), `deleteVariable`, `connectFlow`, `addLink` / `deleteLink`, `moveVariable`, `moveElement`,
  `deleteElement`, `addComment`, `addGraph`, `addView` / `renameView` / `deleteView`, `setSettings`, `setInfo`,
  `addDimension` / `updateDimension` / `deleteDimension`, `setScenario` / `deleteScenario`. Their fields are
  defined (and documented) in `packages/edit/src/ops.ts`; the Agent Skill contains the generated reference.
- A flow with `from` / `to` stocks is drawn as a pipe and added to (subtracted from) the stocks' net rate.
- New elements are **placed automatically** next to related ones (give `x`/`y` to override), and the arrows each
  equation needs are drawn — and removed when an equation stops using a variable (`"links": "sync"`, the default;
  `"add"` only draws, `"none"` leaves the diagram alone).
- `"dryRun": true` checks the operations and returns the diagnosis without changing anything (allowed for viewers
  and read-only tokens).
- Before the first API edit of a project in 10 minutes, the previous state is saved as a snapshot
  (*Before API edits by …*), so changes can be undone from the history.
- `PUT /api/projects/:id/model` replaces the whole model with a JSON model or, with `Content-Type: text/plain`, with
  the text of a Vensim `.mdl` file; `POST /api/projects` also accepts `{"name": …, "mdl": "…"}`.

### AI assistants (MCP)

The server is a [Model Context Protocol](https://modelcontextprotocol.io) server at `/api/mcp`
(Streamable HTTP, stateless), authenticated with the API token. AI assistants get tools to see what the user has open
(`get_current_context`: project, view or notebook, selected variables), list and create projects, read models
(`get_model`), edit them with the operations above (`edit_model`), simulate, analyse feedback loops, export
`.mdl`, look up functions, manage snapshots, and read and write notebook cells. Without a `project` the tools use
the project the user has open, and new variables go into the view the user is looking at, so "this model" means
what the user sees. The server's instructions teach the assistant this and the modeling conventions. Read-only tokens only see the reading tools.
In *Account settings ▸ AI assistants & scripts* you first create a token; the page then shows ready-made
commands and configuration files (to copy or download) and the skill and Python client to download, all with that
token in them, e.g.:

```bash
# Claude Code
claude mcp add --transport http sysdynlab https://sysdynlab.example.org/api/mcp \
  --header "Authorization: Bearer $TOKEN"
```

```jsonc
// Cursor (~/.cursor/mcp.json) and most other clients
{ "mcpServers": { "sysdynlab": { "url": "https://sysdynlab.example.org/api/mcp",
                                 "headers": { "Authorization": "Bearer sdlt_..." } } } }
// Claude Desktop (claude_desktop_config.json; needs Node.js): via the mcp-remote bridge
{ "mcpServers": { "sysdynlab": { "command": "npx",
    "args": ["-y", "mcp-remote", "https://sysdynlab.example.org/api/mcp", "--header", "Authorization:${SYSDYNLAB_AUTH}"],
    "env": { "SYSDYNLAB_AUTH": "Bearer sdlt_..." } } } }
```

Web apps such as claude.ai or ChatGPT only connect to MCP servers with OAuth sign-in, which is not implemented yet.
MCP clients that run in a web page (e.g. the MCP Inspector) send an `Origin` header: add their origin to
`EXTRA_ORIGINS`, otherwise the CSRF protection rejects their requests.
The tools live in `apps/server/src/mcp/tools.ts`; a new tool is one `server.tool({...})` call with a zod input schema.

### Agent Skill and Python client

`GET /api/integrations/skill.zip` is an Agent Skill (a folder with `SKILL.md`)
for agents that run commands (unzip into `~/.claude/skills/` for Claude Code): `SKILL.md` with the workflow and
modeling guide, `reference/operations.md` and `reference/functions.md` (generated from the code), and
`scripts/sysdynlab.py`. That script — also at `GET /api/integrations/sysdynlab.py` — is a Python client without
dependencies, usable as a command line tool and as a library. The `GET` downloads contain no token; `POST` with
`{"token": "sdlt_..."}` (browser session, one of your own tokens) writes it into the script (`DEFAULT_TOKEN`), so that
it works without further setup — this is what the settings page downloads. `SYSDYNLAB_TOKEN` / `--token` override it:

```bash
export SYSDYNLAB_URL=https://sysdynlab.example.org SYSDYNLAB_TOKEN=sdlt_...
python3 sysdynlab.py summary "My model"            # id, editor URL or exact name
python3 sysdynlab.py edit "My model" ops.json --dry-run
python3 sysdynlab.py simulate "My model" --set "birth rate=0.05" --vars Population --csv
```

```python
from sysdynlab import Client
sdl = Client()                                          # SYSDYNLAB_URL / SYSDYNLAB_TOKEN
sdl.edit("My model", [{"op": "updateVariable", "name": "birth rate", "equation": "0.04"}])
df = sdl.simulate_frame("My model")                     # pandas DataFrame
```

### Notebooks: writing and running cells

Scripts and assistants can write notebook cells and **run** them. Python runs in the browser
(Pyodide), so a run is handed to a browser where the token's owner has the project open: the
server sends that user's editor windows a `notebook-run` notice (an id only), one window claims the
request with its session (`POST /api/notebook-runs/:id/claim` — so collaborators cannot make
others run code), runs the cells as if the user pressed Run and posts the outputs back. Without an
open window the run fails with `409 no_browser` (the message contains the editor URL).

| Method | Path | |
|---|---|---|
| GET | `/api/projects/:id/notebooks` | notebooks `{ id, name, cells }` |
| GET | `/api/projects/:id/notebooks/:nb` | cells with source and the text of the last outputs (`:nb` = id or name) |
| POST | `/api/projects/:id/notebooks/:nb/cells` | `{ cells: [{ type?, source }], after?, run?, timeoutSeconds?, create? }` — creates the notebook if needed (unless `create: false`) |
| PATCH / DELETE | `/api/projects/:id/notebooks/:nb/cells/:cellId` | `{ source }` / delete |
| POST | `/api/projects/:id/notebooks/:nb/run` | `{ cellIds?, timeoutSeconds? }` → `{ status: 'done' \| 'timeout', cells: [{ id, ran, ok, executionCount, output, images: [{ mimeType, data }] }] }` |

MCP: `add_notebook_cells` (with `run: true`; a new notebook only with `create: true`), `run_notebook_cells`,
`update_notebook_cell`, `read_notebook` (by default the notebook the user has open); plots come back as image
content, so the assistant sees them. Script: `sysdynlab.py add-cell <project> <notebook> --file cell.py --run`
(`--new` creates the notebook), `sysdynlab.py run <project> <notebook>` (plots are saved as PNG files); `.` as
project or notebook means the one the user has open (`sysdynlab.py context` shows it).
The default wait is 60 s (the first run starts Python, which can take longer: raise `timeoutSeconds`, and
the timeouts of a reverse proxy in front of SysDynLab, for long runs).

In a project's Python notebooks no token is needed: `import sysdynlab as sdl` edits the open model directly —
`sdl.add_stock`, `sdl.add_flow(name, equation, source=..., to=...)`, `sdl.add_aux`, `sdl.add_constant`, `sdl.add_lookup`,
`sdl.set_equation`, `sdl.update_variable`, `sdl.rename_variable`, `sdl.delete_variable`, `sdl.add_link`, `sdl.set_settings`,
`sdl.edit([...ops...])` and `sdl.check()`. Each call is one undo step (Ctrl+Z) of the user who ran the cell.

### Adding an operation

1. Define its schema in `packages/edit/src/ops.ts` (`opSchemas`, with `.describe()` texts: they become the MCP tool
   schema and the skill's reference).
2. Implement the method of the same name on `Draft` in `packages/edit/src/apply.ts` (change the plain model copy;
   throw an `Error` with a helpful message for invalid input).
3. Test it in `packages/edit/test/apply.test.ts`. REST, MCP, the skill and the notebooks pick it up automatically.

> 日本語: API トークン（読み取り専用も可）で REST API を使えます。`POST /api/projects/:id/edit` に
> 「操作」のリストを送るとモデルを編集でき（変数名で指定、全件成功か全件失敗、図の配置と矢印は自動）、
> 結果としてモデルの診断が返ります。AI アシスタントは `/api/mcp`（MCP サーバー）に接続でき、設定例は
> 「アカウント設定 ▸ AI アシスタント・スクリプト連携」にあります。そこで先にトークンを作ると、コマンド・設定ファイル・
> Agent Skill（`/api/integrations/skill.zip`）・依存なしの Python クライアント（`/api/integrations/sysdynlab.py`）が
> そのトークン入りで表示・ダウンロードでき、追加の設定なしで使えます。ノートブックの `sdl.add_stock()` や `sdl.edit()` では
> トークン不要で開いているモデルを直接編集できます（Ctrl+Z で元に戻せます）。AI やスクリプトからノートブックの
> セルを追加・実行することもでき、実行はそのユーザーがプロジェクトを開いているブラウザで行われ、出力とグラフが返ります。

## 6. Tests

- Unit tests: `pnpm test` (vitest in every package)
- Browser tests: `pnpm e2e` (Playwright, isolated ports and in-memory DB)
- Vensim compatibility: `pnpm test:compat` after cloning the SDXorg test models
  into `fixtures-external/test-models`
