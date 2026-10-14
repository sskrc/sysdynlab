# Extending WebVensim / 拡張ガイド

WebVensim is built from small packages with explicit extension points.
日本語の要約は各節の末尾にあります。

## 1. New equation functions (engine)

Functions are registered with `registerFunction` from `@webvensim/engine`. Because
simulations run in a Web Worker, register them in
`apps/web/src/plugins/engineExtensions.ts` — that module is imported by both the main
thread (for autocomplete and the function reference) and the worker (for simulation).
The server can register the same functions before calling `compile`.

```ts
import { registerFunction } from '@webvensim/engine';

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

> 日本語: 関数は `apps/web/src/plugins/engineExtensions.ts` で `registerFunction` を呼んで追加します。
> このファイルは画面側とシミュレーション用 Worker の両方で読み込まれます。

## 2. Importers, exporters and result panels (web)

`apps/web/src/plugins/registry.ts` defines `WebVensimPlugin`:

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
groups them into undo steps per user. When adding a field:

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

## 5. REST API for scripts

Everything the UI does is available over HTTP (`docs/ARCHITECTURE.md`). For scripts,
create a personal API token in *Account settings ▸ API tokens* and send it as a
Bearer token (no cookies or CSRF headers needed):

```bash
TOKEN=wvt_...   # shown once when you create it

# list your projects
curl -H "Authorization: Bearer $TOKEN" http://localhost:4000/api/projects

# run a simulation on the server with constant overrides
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"overrides":{"contact rate":8}}' http://localhost:4000/api/projects/<id>/simulate

# export as Vensim .mdl / get the model as JSON
curl -H "Authorization: Bearer $TOKEN" -o model.mdl 'http://localhost:4000/api/projects/<id>/export?format=mdl'
curl -H "Authorization: Bearer $TOKEN" http://localhost:4000/api/projects/<id>/model
```

Tokens act with the permissions of their owner and can be revoked at any time. A token
cannot create other tokens (that requires a browser session).

> 日本語: 「アカウント設定 ▸ API トークン」で個人用トークンを作成し、
> `Authorization: Bearer <トークン>` を付けて REST API を呼び出せます（シミュレーション実行、`.mdl` 出力など）。

## 6. Tests

- Unit tests: `pnpm test` (vitest in every package)
- Browser tests: `pnpm e2e` (Playwright, isolated ports and in-memory DB)
- Vensim compatibility: `pnpm test:compat` after cloning the SDXorg test models
  into `fixtures-external/test-models`
