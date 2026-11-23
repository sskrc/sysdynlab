# WebVensim

ブラウザで動く、共同編集できるシステムダイナミクス（SD）モデリングツールです。
Vensim と同等以上の機能を目標にしており、Vensim の `.mdl` ファイルをそのまま読み込めます。

*A collaborative, browser-based system dynamics modeling tool with Vensim-level features and `.mdl` import/export. English summary [below](#english).*

![エディタ](docs/images/editor-en.png)

| SyntheSim（日本語 UI） | ループ分析（ダークモード） |
|---|---|
| ![SyntheSim](docs/images/synthesim-ja.png) | ![Loops](docs/images/loops-dark.png) |

## 主な機能

**モデリング**
- ストック＆フロー図・因果ループ図（ストック、フロー（バルブ＋パイプ）、補助変数、雲、矢印、シャドー変数、コメント、ループ記号 R/B）
- 矢印の曲げ・極性（+ / − / ?）・遅れ記号、ラベル位置、色・太字などの見た目
- 複数ビュー、グリッド吸着、整列・均等配置、コピー＆ペースト、元に戻す/やり直し（ユーザーごと）
- 数式エディタ：構文ハイライト、変数名・関数の補完、関数の説明（日英）、リアルタイムのエラー表示
- グラフ関数（ルックアップ）のグラフィカル編集、データ変数、添字（配列）、単位

**シミュレーションと分析**
- Euler / RK2 / RK4、Vensim の組み込み関数（DELAY1/3/N/FIXED、SMOOTH 系、TREND、FORECAST、PULSE TRAIN、RANDOM 系、SUM/VMAX など）
- 変更のたびに自動で再計算（Web Worker で実行、UI は止まりません）
- **SyntheSim**（標準でオン）：図の定数の横のスライダーを動かすと、グラフと図の中のミニグラフが即座に変化
- グラフ・表・原因ストリップグラフ、図の上に置ける大きなグラフ・表（位相図にも対応）、実行結果の保存と比較、シナリオ（チームで共有）
- 原因ツリー / 使用先ツリー、フィードバックループの検出と図での強調表示、単位チェック、式一覧
- **モンテカルロ感度分析**（一様・正規・三角分布、ラテン超方格、信頼区間の帯グラフ）
- **最適化・キャリブレーション**（Nelder–Mead。最大化・最小化・データへの当てはめ）

**Python ノートブック（PySD 連携）**
- Jupyter のようなノートブックをプロジェクトに追加できます（画面上部の「Python」ボタン）。Python はブラウザ内で動くので（[Pyodide](https://pyodide.org)）、サーバー側の準備は不要です
- 開いているモデルを `wv` モジュールでいつでも最新の状態のまま利用：`wv.pysd_model()` で [PySD](https://pysd.readthedocs.io) に変換・実行、`wv.results()` で WebVensim の実行結果（SyntheSim の値を含む）を pandas DataFrame で取得、`wv.simulate(params)` で高速な再計算
- 結果をエディタに戻せます：`wv.add_run(df, "名前")` で PySD などの結果を WebVensim のグラフに追加して比較、`wv.set_constant("名前", 値)` でモデルの定数を変更
- numpy・pandas・SciPy・matplotlib（日本語ラベル対応）・scikit-learn など。`import` で自動読み込み、`%pip install` で追加
- セルは共同編集（相手のカーソルも表示）、出力は共有。IPython 互換（`%time`、`?` ヘルプ、補完、色付きトレースバック）、中断・再起動、Markdown セル、`.ipynb` の読み込み・書き出し、図とノートブックの左右並べ表示

**AI アシスタント・スクリプト連携**
- **組み込みの AI アシスタント（任意）**：[AI-Router](https://github.com/sskrc/ai-router) を設定すると、エディタの「AI」タブで、開いているモデルについて質問したり「出生率を追加して」のように指示して直接編集させたりできます（変更は Ctrl+Z で元に戻せます）。式を入力中は AI が式の候補を灰色で表示し、Tab で採用できます（[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) の「AI 機能」）
- お使いの AI（Claude Code、Claude Desktop、Cursor、VS Code など）を WebVensim の **MCP サーバー**（`/api/mcp`）に接続すると、AI がモデルを読み、ストック・フロー・変数を追加・変更し、シミュレーションやループ分析まで行えます。変更はエディタにリアルタイムで反映され、変更前の状態は履歴に自動保存されます
- **編集 API**（`POST /api/projects/:id/edit`）：変数名で指定する「操作」のリストでモデルを編集（全件成功か全件失敗）。新しい要素は関連する変数の近くに自動配置され、式に必要な矢印も自動で描かれます。結果としてモデルの診断（エラー・警告）が返ります
- **Agent Skill**（Claude Code などのエージェント向け）と、依存パッケージ不要の **Python クライアント**（ライブラリ兼コマンドラインツール）を設定画面からダウンロード可能
- ノートブックの Python からも `wv.add_stock()`、`wv.add_flow()`、`wv.edit([...])` などでモデルを直接編集（Ctrl+Z で元に戻せます）
- API トークンは読み取り専用にもできます。設定方法は「アカウント設定 ▸ AI アシスタント・スクリプト連携」に表示されます（詳細: [docs/EXTENDING.md](docs/EXTENDING.md)）

**共同作業とアカウント**
- 同じプロジェクトを複数人でリアルタイム編集（Yjs CRDT）。相手のカーソル・選択・編集中の変数が見えます
- SyntheSim のスライダーの値も全員で共有（誰が動かしているか表示。パネルで自分だけの値に切り替え可能）
- プロジェクト一覧はリアルタイムに更新（SSE）。共有されたプロジェクトがすぐに現れ、通知が表示されます
- アカウント（メール＋パスワード）と OIDC ログイン。**Authentik 経由で Google ログイン**に対応
- メンバー招待（編集者/閲覧者）、招待リンク、バージョン履歴（保存・復元）

**互換性・入出力**
- Vensim `.mdl` の読み込み（式・添字・ルックアップ・スケッチ・図上のグラフ/表/スライダー・カスタムグラフ）と書き出し
- SDXorg の Vensim テストモデル 125 個で、Vensim の出力と 0.1% 以内で一致することを自動テストで確認
- JSON、図の SVG / PNG、結果の CSV、式ドキュメント（Markdown）

**その他**
- 日本語 / 英語 UI（切替可能、ユーザーごとに保存）、ライト / ダークテーマ
- **スマートフォン・タブレット対応**：小さな画面では図を全画面に表示し、ツールは画面下に、パネル（プロパティ・結果）は下から（横向きでは右から）出るシートに切り替わります。2 本指でズーム、長押しでメニュー、ダブルタップで名前の変更
- プラグイン機構（関数・インポーター・エクスポーター・結果パネル）と REST API・MCP
- **他のアプリへの埋め込み**：サーバー無しで動くエディタ（`embed.html`）を、タグごとに Release の `webvensim-embed.tar.gz` として配布。ファイル管理などのアプリが iframe に入れ、`.mdl` を postMessage で渡して保存します（[docs/EMBEDDING.md](docs/EMBEDDING.md)）

## すぐに試す（開発環境）

必要なもの: Node.js 20 以上、pnpm 9 以上（Docker は不要。DB は組み込みの PGlite を使います）

```bash
pnpm install
pnpm dev          # API サーバー (:4000) と Web (:5173) を起動
```

ブラウザで http://localhost:5173 を開き、「新規登録」からアカウントを作成します。

VS Code のポート転送や SSH 越しなど、ブラウザが別のマシンにある場合は `pnpm dev` の代わりに
`pnpm dev:remote` を使ってください。最適化済みのビルドを圧縮して配信するため、初回表示が大幅に速くなります
（開発サーバーは約 900 個・15〜30 MB のファイルを読み込みますが、こちらは数個・1 MB 未満）。
コードを変更すると自動で再ビルドされます（ブラウザの再読み込みで反映）。
テンプレート（ティーカップの冷却、人口モデル、日本語の SIR モデル）から始めるか、Vensim の `.mdl` を読み込んでください。

## 本番環境（Docker Compose）

```bash
cd deploy
cp .env.example .env              # SESSION_SECRET / POSTGRES_PASSWORD などを設定
docker compose up -d --build      # アプリ + PostgreSQL
docker compose --profile authentik up -d --build   # Authentik（Google ログイン）も起動
```

Authentik と Google ログインの設定手順は [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) を参照してください。

## 使い方のヒント

| 操作 | 方法 |
|---|---|
| ストック / フロー / 変数 / 矢印 | ツール `S` / `F` / `A` / `C` を選んでクリック・ドラッグ |
| 変数をすばやく追加 | キャンバスの空白をダブルクリック |
| 名前の変更 | ダブルクリック または `F2`（式の中の参照も自動で書き換わります） |
| 式の編集 | 変数を選択すると右パネルに式エディタ。`Ctrl+Enter` で確定 |
| 雲をストックにつなぐ | 雲をストックの上にドラッグ |
| 矢印を曲げる | 矢印を選択して中央の丸いハンドルをドラッグ |
| パン / ズーム | `Space`＋ドラッグ、ホイール / `Ctrl`＋ホイール |
| 実行 | `Ctrl+Enter`（自動実行もオン） |
| Python ノートブック | 上部の「Python」ボタン。セルの実行は `Shift+Enter`、補完は `Tab`、`Esc` のあと `A`/`B` でセル追加 |
| スマートフォン（タッチ） | 2 本指でつまんでズーム、空白を 1 本指でドラッグして移動、要素をタップで選択（下に「編集・グラフ・削除」のボタン）、ダブルタップで名前の変更、長押しでメニュー、空白を長押ししてからドラッグで範囲選択 |

その他のショートカットは画面右上の「…」→「キーボードショートカット」、関数一覧は「関数リファレンス」にあります。

## 構成

| パス | 内容 |
|---|---|
| `packages/model` | モデルのスキーマと Yjs ドキュメントとの変換 |
| `packages/engine` | 式パーサ、コンパイラ、シミュレーター、関数、単位、分析、感度分析、最適化 |
| `packages/mdl` | Vensim `.mdl` の読み込み・書き出し、サンプルモデル |
| `packages/edit` | モデル編集の共通ロジック（名前変更・削除などのリファクタリング、編集操作、自動レイアウト）。エディタ・API・ノートブックで共用 |
| `apps/server` | Fastify + Drizzle（PostgreSQL / PGlite）、認証、REST API、Hocuspocus（同時編集）、MCP サーバー |
| `apps/web` | React + Vite + Tailwind の Web アプリ（`src/editor/notebook` が Python ノートブックとカーネル） |
| `deploy/` | Docker Compose、Authentik ブループリント |

詳しくは [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、拡張方法は [docs/EXTENDING.md](docs/EXTENDING.md) を参照してください。

## テスト

```bash
pnpm test         # 全パッケージの単体テスト（エンジン・MDL・サーバー・Web）
pnpm e2e          # ブラウザでの E2E テスト（インストール済みの Google Chrome を使用）

# Vensim 互換テスト（任意。テストモデルを取得してから実行）
git clone --depth 1 https://github.com/SDXorg/test-models fixtures-external/test-models
pnpm test:compat
```

## 未対応の機能

外部データ関数（GET XLS DATA など）、マクロ、ALLOCATE / VECTOR / 行列関数、Reality Check は未対応です
（読み込み時に警告が表示されます）。詳細は [packages/engine/README.md](packages/engine/README.md) を参照してください。

---

## English

WebVensim is a browser-based system dynamics modeling tool for teams.

- **Modeling:** stock & flow and causal loop diagrams, curved arrows with polarity, shadow variables, multiple views,
  equation editor with completion and live errors, graphical lookups, data variables, subscripts, units.
- **Simulation & analysis:** Euler/RK2/RK4 with Vensim's builtin functions (delays, smooths, pulses, random, arrays),
  automatic re-simulation in a Web Worker, **SyntheSim** sliders, graphs/tables/causes strips, live graphs and tables
  (incl. phase plots) placed on the diagram, saved runs and shared
  scenarios, causes/uses trees, loop detection with highlighting, units check, **Monte Carlo sensitivity** and
  **optimization/calibration**.
- **Python notebooks:** Jupyter-like notebooks in each project, running Python in the browser (Pyodide):
  `wv.pysd_model()` translates the current model with [PySD](https://pysd.readthedocs.io), `wv.results()` / `wv.simulate()`
  give WebVensim's results as pandas DataFrames, and `wv.add_run()` / `wv.set_constant()` send results and changes back
  to the editor. IPython-compatible (magics, help, completion, matplotlib), collaborative cells with shared outputs,
  `.ipynb` import/export.
- **AI assistants & scripts:** an **MCP server** (`/api/mcp`) lets AI assistants (Claude Code, Claude Desktop, Cursor,
  VS Code, …) read, build, edit and simulate models, live in front of the user; a name-based **editing API**
  (`POST /api/projects/:id/edit`) with automatic diagram layout and arrows; a downloadable **Agent Skill** and a
  dependency-free **Python client** (the settings page creates a token first and puts it into the commands, config
  files and downloads); notebooks edit the open model with `wv.add_stock()`, `wv.edit([...])`, …
  (undoable). Read-only API tokens.
- **Built-in AI assistant (optional):** with an [AI-Router](https://github.com/sskrc/ai-router) configured, the editor's
  "AI" tab answers questions about the open model and edits it on request (every change can be undone), and equations
  are predicted while you type (grey text, Tab accepts). See *AI features* in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **Collaboration:** real-time co-editing (Yjs) with live cursors and selections, shared SyntheSim slider values
  (with who is moving them; private values on request), a project list that updates live over Server-Sent Events
  (projects shared with you appear right away, with a notification), accounts, OIDC login
  (**Google via Authentik**), editor/viewer roles, invitation links, version history.
- **Compatibility:** Vensim `.mdl` import/export (including graphs, tables and sliders placed on the sketch and custom graphs); 125 SDXorg test models match Vensim's output within 0.1 %.
- **i18n & extensibility:** English/Japanese UI, light/dark theme, plugin registry and REST API.
- **Phones and tablets:** on a small screen the diagram fills the screen, the tools move to the bottom and the panels
  become sheets that slide up (in from the right on a phone on its side) one at a time; pinch to zoom, hold a finger for the context menu, double-tap to rename.
- **Embedding:** the editor without the server (`embed.html`, released as `webvensim-embed.tar.gz` for every tag) runs in
  a frame of another application, which sends and stores the `.mdl` file over `postMessage` ([docs/EMBEDDING.md](docs/EMBEDDING.md)).

Quick start: `pnpm install && pnpm dev`, then open http://localhost:5173.
When the browser is on another machine (VS Code port forwarding, SSH), use `pnpm dev:remote` instead: it serves the
optimized, compressed build (a few files under 1 MB instead of ~900 modules) and rebuilds on changes (reload to see them).
Production: see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Extending: [docs/EXTENDING.md](docs/EXTENDING.md). Embedding: [docs/EMBEDDING.md](docs/EMBEDDING.md).
