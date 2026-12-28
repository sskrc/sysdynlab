# Embedding the editor in another application / 他のアプリへの埋め込み

SysDynLab's editor can run inside another web application — a file manager, a document
system — without the SysDynLab server. The application owns the file: it sends the `.mdl`
bytes to the editor, and stores what the editor gives back when the user saves. Accounts,
permissions, storage and collaboration stay the application's.

日本語の要約は末尾にあります。

## What it is

`embed.html` (built by `pnpm build:embed`) is the editor with a document that lives in the
page (`LocalSession`, see `apps/web/src/editor/session/collab.ts`) instead of a project on the
server. It has the diagram editor, equations, simulation, Live Tuning, graphs and tables,
analysis, sensitivity, optimization, import and export. It has none of what needs the server
or is not part of a `.mdl` file:

| Not in the embedded editor | Why |
|---|---|
| projects, sharing, members, version history, presence | the server's; the application has its own |
| Python notebooks | they live in the project document, not in a `.mdl` file |
| language and theme menus, the first-time tour | the application sets the look (`lang`, `theme`) |

The differences are the feature flags of `EMBED_FEATURES` (`apps/web/src/editor/features.ts`).

Nothing in the embedded editor talks to a server: it runs under `connect-src 'none'`.

## Getting the files

Every tag `v*` publishes a release with `sysdynlab-embed.tar.gz`
(`.github/workflows/release-embed.yml` runs `scripts/release-embed.sh <tag>` after the type
check and the unit tests; the script builds the archive, runs the embedding test
`e2e/embed.spec.ts` on the files that go out and uploads them. Without GitHub Actions, run the
script where the tag is checked out). The archive holds the built files at
its top, with `LICENSES.txt` (SysDynLab's license and those of the bundled packages: keep it with
the files) and `sysdynlab-embed.json`:

```json
{ "name": "sysdynlab-embed", "protocol": "sdl-embed/1", "version": "v0.4.0", "commit": "…" }
```

Pin the tag and the archive's sha256 in your application and unpack it under a path of your
own (e.g. `/libs/sysdynlab/`): the files use relative paths. To build it yourself:
`pnpm install && pnpm build:embed` (writes `apps/web/release/sysdynlab-embed.tar.gz`; the same
sources give the same archive).

### Updating

As long as `protocol` stays the same, a new release is a drop-in replacement: change the
pinned tag and sha256, and nothing else. A change an embedding page would have to follow
gets a new protocol name (`sdl-embed/2`); adding an optional field or a message a page may
ignore does not.

## Serving

| Path | Content-Security-Policy |
|---|---|
| `…/assets/sim-worker-*.js` | `script-src 'self' 'unsafe-eval'; connect-src 'none'; object-src 'none'; base-uri 'self'` |
| everything else | `default-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'` |

The simulation compiles a model's equations into JavaScript with `new Function`, in a worker
(`assets/sim-worker-<hash>.js`, the only file that needs `'unsafe-eval'`; a worker runs under
its own script's policy). `style-src 'unsafe-inline'` is for the style attributes of the
diagram and the menus. No cross-origin isolation headers are needed (they are for the
notebooks' interrupt).

`embed.html?theme=dark&lang=ja` gives the first paint the page's look.

Give the frame the size of its box and do not scale it: the editor lays itself out for its own
window. A frame narrower than 768px (or lower than 500px on a touch screen) gets the phone
layout — the diagram on the whole frame, the tools along the bottom, the panels as sheets
(`apps/web/src/lib/media.ts`).

### Who may embed it

The editor trusts the window that frames it: the first `sdl:load` fixes the origin it talks to, and
it has no list of allowed origins of its own. That is safe because it holds nothing but what that
page gave it — no account, cookie or server, and `connect-src 'none'` — so a page can only get
back the file it loaded itself. Which pages may frame it is decided by the `frame-ancestors` of the
policy above: `'self'` lets only pages of the same origin do it. To embed it from other hosts, list
them there (`frame-ancestors 'self' https://files.example.com`); never serve it without that
directive, or any site could frame your copy (still only with its own files).

## Protocol `sdl-embed/1`

`postMessage` between the page and the frame (`apps/web/src/embed/protocol.ts` has the types).
The editor only takes messages from its parent window, and after the first `sdl:load` only
from that message's origin; it answers to that origin. Files are bytes (`ArrayBuffer`): a
`.mdl` file may be Shift_JIS. The editor writes UTF-8 with Vensim's `{UTF-8}` mark.

page → editor:

| Message | |
|---|---|
| `sdl:load { data, name, readOnly?, lang?, theme? }` | open a file (again: replace it, unsaved changes are dropped) |
| `sdl:config { lang?, theme? }` | change the look |
| `sdl:save { requestId }` | ask for the file as it is now |
| `sdl:saved { requestId }` | the page stored that `sdl:save-data`: it is the file now |
| `sdl:external-change { data }` | the file was changed elsewhere |

editor → page:

| Message | |
|---|---|
| `sdl:ready { protocol, version }` | listening (sent once, to any origin; it holds nothing) |
| `sdl:loaded { warnings }` / `sdl:load-error { message }` | the result of `sdl:load` (warnings: what the editor does not support, e.g. macros) |
| `sdl:changed { dirty }` | whether the document differs from the file, when that changes |
| `sdl:save-data { requestId, data }` / `sdl:save-error { requestId, message }` | the answer to `sdl:save` |
| `sdl:save-shortcut` | Ctrl+S / Cmd+S was pressed in the editor |
| `sdl:external-applied { changed }` | a `sdl:external-change` was applied |

A change made elsewhere is applied as a patch: the entities of the new file are matched to the
open ones by what the file says about them (variables by name, diagram elements by view,
type and variable, arrows by their ends; `alignIds` in `packages/edit/src/align.ts`), and only
what differs is written. The user's unsaved changes to other things stay, and so do the
selection, the view and the undo history. Sending the bytes the editor saved itself changes
nothing. Edits made while the page stores a save stay unsaved (`sdl:changed` stays `true`).

```js
const frame = document.querySelector('iframe'); // src="/libs/sysdynlab/embed.html"
const editor = frame.contentWindow;
let pending = new Map();

addEventListener('message', async (e) => {
  if (e.source !== editor) return;
  const m = e.data;
  if (m.type === 'sdl:ready') {
    if (m.protocol !== 'sdl-embed/1') return showError('unsupported editor');
    const data = await (await fetch(fileUrl)).arrayBuffer();
    editor.postMessage({ type: 'sdl:load', data, name: 'model.mdl', theme: 'dark', lang: 'ja' }, location.origin, [data]);
  }
  if (m.type === 'sdl:changed') setUnsaved(m.dirty);
  if (m.type === 'sdl:save-shortcut') save();
  if (m.type === 'sdl:save-data') pending.get(m.requestId)?.(m.data);
});

async function save() {
  const requestId = crypto.randomUUID();
  const data = await new Promise((resolve) => {
    pending.set(requestId, resolve);
    editor.postMessage({ type: 'sdl:save', requestId }, location.origin);
  });
  pending.delete(requestId);
  await fetch(fileUrl, { method: 'PUT', body: data });
  editor.postMessage({ type: 'sdl:saved', requestId }, location.origin);
}
```

## Tests

`e2e/embed.spec.ts` serves the built files with the policies above, frames them from a page
that speaks the protocol and checks loading, simulation in the worker, editing, saving,
changes made elsewhere, Ctrl+S, read-only, theme and language — and that the console has no
error (a policy violation would show there) — and that a frame as narrow as a phone gets the
phone layout. `apps/web/test/embeddedFile.test.ts` and
`packages/edit/test/align.test.ts` cover the dirty state and the patches.

---

> 日本語: エディタは SysDynLab のサーバー無しで、他の Web アプリ（ファイル管理など）の iframe の中で動きます
> （`embed.html`、`pnpm build:embed`）。ファイルはそのアプリのもので、アプリが `.mdl` のバイト列を `sdl:load` で渡し、
> 保存のときは `sdl:save` で受け取って自分で保存します。アカウント・共有・履歴・ノートブック・言語とテーマのメニューは
> 出しません。タグ `v*` を打つと Release に `sysdynlab-embed.tar.gz`（直下に `sysdynlab-embed.json`）が上がるので、
> 使う側はタグと sha256 を固定して取り込みます。`protocol`（今は `sdl-embed/1`）が同じ間は差し替えるだけで済みます。
> 外で変わったファイルは `sdl:external-change` で渡すと、名前などで要素を対応づけて差分だけを当てます
> （未保存の他の変更・選択・取り消しの履歴は残ります）。CSP はシミュレーションの Worker
> （`assets/sim-worker-*.js`）だけに `'unsafe-eval'` が要り、通信は一切しません（`connect-src 'none'`）。
> iframe は箱の大きさのまま渡し、外から縮めないでください。幅 768px 未満（タッチ画面では高さ 500px 未満も）では
> エディタが自分でスマートフォン向けの配置になります。
> エディタは自分を frame したページ（最初の `sdl:load` のオリジン）を信頼し、許可オリジンの一覧は持ちません。
> アカウントもサーバーも通信も持たず、ページは自分が渡したファイルしか受け取れないためです。どのページが frame
> できるかは CSP の `frame-ancestors` で決めます（`'self'` なら同じオリジンだけ。別のホストから使うならそこに列挙）。
