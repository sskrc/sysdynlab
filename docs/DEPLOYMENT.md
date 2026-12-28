# SysDynLab デプロイガイド / Deployment guide

日本語の後に英語版があります。 / English version below.

---

## 日本語

### 構成

SysDynLab のサーバー (`apps/server`) は 1 つの Node.js プロセスで次を提供します。

- REST API (`/api/...`)
- 同時編集用 WebSocket (`/collab`, Hocuspocus/Yjs)
- 本番ではビルド済みの Web アプリ (SPA)

データベースは PostgreSQL です。`DATABASE_URL` を指定しない場合は組み込みの
PGlite (WASM 版 PostgreSQL) が `PGLITE_DIR` に保存されるため、開発時は Docker 不要です。

### 1. ローカル開発

```bash
pnpm install
pnpm dev            # サーバー (http://localhost:4000) と Vite (http://localhost:5173) を同時起動
```

ブラウザで **http://localhost:5173** を開きます (Vite が `/api` と `/collab` をサーバーへ転送します)。

ブラウザが別のマシンにある場合 (VS Code のポート転送、SSH トンネルなど) は `pnpm dev:remote` を使います。
Vite の開発サーバーはモジュールを 1 つずつ (約 900 リクエスト・15〜30 MB) 配信するため、転送経路が遅いと
初回表示に数十秒かかります。`pnpm dev:remote` は本番用ビルドを監視モードで作り直しながら同じ
:5173 で gzip 圧縮して配信します (HMR はないので、変更はブラウザの再読み込みで反映されます)。

他のマシンから IP アドレスやホスト名で直接開く場合は、待ち受けアドレスと、そのアドレスでの Origin を指定します
(`pnpm dev` / `pnpm dev:remote` 共通。ここに無いホスト名でのアクセスは Vite が拒否します):

```bash
WEB_HOST=0.0.0.0 EXTRA_ORIGINS=http://192.0.2.10:5173,http://myhost:5173 pnpm dev:remote
```
`http://127.0.0.1:5173` でアクセスする場合は `EXTRA_ORIGINS=http://127.0.0.1:5173` を設定してください
(CSRF 対策で Origin を検査しているため)。

- 設定項目は `apps/server/.env.example` を参照 (環境変数で渡します)。
- 開発用 DB は `apps/server/data/pglite` に保存されます。消すと初期化されます。
- PostgreSQL を使う場合: `DATABASE_URL=postgres://user:pass@localhost:5433/sysdynlab pnpm dev:server`
- テスト: `pnpm --filter @sysdynlab/server test`

### 2. Docker Compose (本番相当)

```bash
cd deploy
cp .env.example .env      # SESSION_SECRET / POSTGRES_PASSWORD などを必ず変更
docker compose up -d --build
```

http://localhost:4000 (`APP_PORT`) で起動します。`PUBLIC_URL` には利用者がブラウザで
入力する URL を設定してください (Cookie・OIDC のリダイレクト URI に使われます)。
HTTPS のリバースプロキシ (nginx / Caddy / Traefik など) の背後に置く場合は
`PUBLIC_URL=https://...`、`TRUST_PROXY=true` とし、プロキシで WebSocket
(`/collab`) の Upgrade ヘッダーを転送してください。
Web アプリの JS/CSS はビルド時に Brotli / gzip で圧縮済みのファイルも作られ、サーバーが
ブラウザに合わせて配信します (ハッシュ付きファイルは長期キャッシュ)。プロキシ側での圧縮は不要です。
`/api/events` は Server-Sent Events (プロジェクト一覧のリアルタイム更新) なので、プロキシでバッファリングしないでください
(nginx はアプリが返す `X-Accel-Buffering: no` に従います。HTTP/2 で配信すると同時接続数の制限も気になりません)。

データは名前付きボリューム `postgres-data` に保存されます。バックアップ例:
`docker compose exec postgres pg_dump -U sysdynlab sysdynlab > backup.sql`

### 3. Authentik を有効にする (OIDC ログイン)

SysDynLab は OpenID Connect で Authentik と連携します。同梱のブループリント
`deploy/authentik/blueprints/sysdynlab.yaml` が Authentik 側のプロバイダーと
アプリケーションを自動作成します。

1. `deploy/.env` で次を設定します。
   - `AUTHENTIK_SECRET_KEY`, `AUTHENTIK_PG_PASS`, `AUTHENTIK_BOOTSTRAP_PASSWORD` (管理者 `akadmin` のパスワード)
   - `SYSDYNLAB_OIDC_CLIENT_SECRET` (長いランダム文字列。Authentik と SysDynLab で共有)
   - `OIDC_AUTHENTIK_ISSUER=http://localhost:9000/application/o/sysdynlab/`
     (ブラウザから見た Authentik の URL + `/application/o/sysdynlab/`。末尾の `/` も必要)
2. 起動: `docker compose --profile authentik up -d --build`
3. 初回起動後 1〜2 分でブループリントが適用されます。
   管理画面 http://localhost:9000/if/admin/ (ユーザー `akadmin`) の
   「Applications → Applications」に **SysDynLab** があることを確認します。
4. SysDynLab のログイン画面に「Authentik でログイン」ボタンが表示されます。

補足:

- アプリコンテナは `OIDC_AUTHENTIK_INTERNAL_URL` (既定 `http://authentik-server:9000`) 経由で
  Authentik に接続し、ブラウザ向けの Host ヘッダーを付けて通信します。
  そのため issuer はブラウザ向け URL のままで問題ありません。
- Authentik の既定のメールスコープは `email_verified=false` を返します。既存のローカル
  アカウントへメールアドレスで自動リンクしたい場合のみ `OIDC_AUTHENTIK_TRUST_EMAIL=true`
  にしてください (Authentik のユーザーのメールが信頼できる場合のみ)。リンクしない場合でも、
  ローカルアカウントでログイン中に「Authentik でログイン」を実行すればそのアカウントに紐付けられます。
- Authentik を別ホスト・HTTPS で運用する場合は `OIDC_AUTHENTIK_ISSUER` を
  `https://auth.example.com/application/o/sysdynlab/` にし、`OIDC_AUTHENTIK_INTERNAL_URL` を空にします。

### 4. Google ログイン (Authentik 経由)

1. Google Cloud Console → 「API とサービス」→「認証情報」→「OAuth クライアント ID を作成」
   (種類: ウェブ アプリケーション)。
2. 承認済みのリダイレクト URI に **`<Authentik の URL>/source/oauth/callback/google/`**
   (例: `http://localhost:9000/source/oauth/callback/google/`) を追加。
3. `deploy/.env` に `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` を設定し、
   `docker compose --profile authentik up -d` で再作成します。
   ブループリントが Google ソースを作成し、Authentik のログイン画面に Google ボタンを追加します。
4. 利用者は SysDynLab の「Authentik でログイン」→ Authentik の「Google」ボタンでログインできます。

手動で設定する場合: Authentik 管理画面 → Directory → Federation and Social login →
Create → Google OAuth Source。作成後、Flows and Stages → Stages →
`default-authentication-identification` の「Sources」に追加します。

### 5. 代替: Google に直接接続 (Authentik なし)

Docker も Authentik も不要で、すべて無料の範囲で使えます (請求先アカウントの登録も不要)。

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成します。
2. 「Google Auth Platform」→「ブランディング」でアプリ名・サポートメールを設定し、
   「対象」でユーザーの種類を選びます (**外部**: Google アカウントを持つ全員 / **内部**: Workspace の組織内のみ)。
   外部の場合は「アプリを公開」で本番環境にします (テスト中のままだと登録したテストユーザーしかログインできません)。
   スコープは `openid` / `email` / `profile` だけなので Google の審査は不要です。
3. 「クライアント」→「クライアントを作成」で種類「ウェブ アプリケーション」を選び、
   承認済みのリダイレクト URI に **`<PUBLIC_URL>/api/auth/oidc/google/callback`**
   (開発環境では `http://localhost:5173/api/auth/oidc/google/callback`) を追加します。
   Google は `localhost` 以外では `https://` とドメイン名を要求します (IP アドレスは不可)。
4. 表示されたクライアント ID とシークレットを SysDynLab に設定します。開発環境では
   `apps/server/.env` (Git 管理外。サーバー起動時に読み込まれます) に書けば十分です。

```bash
OIDC_GOOGLE_NAME=Google
OIDC_GOOGLE_ISSUER=https://accounts.google.com
OIDC_GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
OIDC_GOOGLE_CLIENT_SECRET=GOCSPX-xxxx
```

(または `OIDC_PROVIDERS` に JSON 配列で指定。Docker Compose では `deploy/.env` に
`OIDC_PROVIDERS='[{"id":"google","name":"Google","issuer":"https://accounts.google.com","clientId":"...","clientSecret":"..."}]'`
と書きます。) サーバーを再起動するとログイン画面に
「Google で続ける」ボタンが表示されます。Google はメールアドレス検証済みフラグを返すため、
同じメールのローカルアカウントへ自動でリンクされます。

### 6. Python ノートブック (Pyodide / PySD)

ノートブックの Python は**利用者のブラウザ内** (Web Worker 上の Pyodide) で動くため、
サーバー側に Python や追加の設定は不要です。必要な条件は次のとおりです。

- **ブラウザから CDN に接続できること。** 既定では Pyodide とパッケージを
  `cdn.jsdelivr.net` から、PySD などのホイールを `files.pythonhosted.org` から読み込みます
  (初回のみ約 30〜60 MB。以降はブラウザのキャッシュ)。
- **インターネットに出られない環境**では、ビルド前に次を実行してサーバーから配信します。
  アプリは `/python/manifest.json` があれば自動的にこちらを使います。

  ```bash
  pnpm --filter @sysdynlab/web vendor:python            # PySD・matplotlib・scikit-learn など (約 80 MB)
  pnpm --filter @sysdynlab/web vendor:python -- --all   # Pyodide の全パッケージ
  # Docker では deploy/.env に VENDOR_PYTHON=1 を書いて docker compose up -d --build
  ```

- **リバースプロキシは次の応答ヘッダーを消さないこと。** 実行中のコードを中断する機能に必要です
  (無い場合は「中断」が Python の再起動になります)。

  ```
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: credentialless
  ```

- Content-Security-Policy を付ける場合は `script-src` に `'wasm-unsafe-eval'` と CDN、
  `connect-src` に CDN と PyPI を許可してください (自前配信なら `'self'` のみで可)。

セキュリティ: ノートブックのコードは共同編集者が書いたものでも、実行した人のブラウザで動きます。
API はセッション Cookie に加えてページだけが読める証明 (`sdl_csrf` Cookie を `X-SDL-CSRF`
ヘッダーで送る) を要求するため、ノートブックのコードからログイン中のユーザーとして
API を呼ぶことはできません。

### 7. AI 機能 (AI-Router、任意)

[AI-Router](https://github.com/sskrc/ai-router) を設定すると、エディタに 2 つの AI 機能が加わります。
設定しなければ AI の画面は出ず、ほかの機能は何も変わりません。

- **AI アシスタント** (右パネルの「AI」タブ、上部の「AI」ボタン): 開いているモデルについて質問したり、
  「出生率を追加して」のように指示したりできます。AI は開いているモデルを直接編集し
  (変数・フロー・矢印・設定など、編集 API と同じ操作)、シミュレーションやループ分析の結果も読みます。
  編集は操作した人の 1 回の変更として記録されるので、Ctrl+Z や会話の「元に戻す」で戻せます。
  閲覧者には編集の道具を渡しません。
- **式の予測**: 変数の式・初期値を入力中、AI が候補を灰色で表示します (Tab で採用、Esc で非表示)。
  変数名・単位・入ってくる矢印・モデル全体から予測し、モデルに無い名前を使う候補や構文の誤った候補は表示しません。
  各ユーザーが AI タブで切り替えられます。

設定 (どちらも必要):

```bash
AI_ROUTER_URL=http://<AI-Router のホスト>:28090   # AI-Router の公開 URL
AI_ROUTER_TOKEN=air_...                          # AI-Router のアプリ用トークン
# 任意
AI_ROUTER_MODEL=gemma                            # GET /v1/models の id。未設定ならツールを呼べる最初のモデル
AI_ROUTER_SUGGEST_MODEL=small                    # 式の予測用 (小さく速いモデル)。未設定なら AI_ROUTER_MODEL
AI_SUGGEST=false                                 # 式の予測を止める (アシスタントは残る)
AI_REQUESTS_PER_HOUR=3000                        # 全ユーザー合計の AI-Router へのリクエスト数/時
```

- トークンは AI-Router の管理者が作ります。方針の `services` に `llm` があれば足ります
  (`AI_ROUTER_APP_TOKENS = "sysdynlab:app"` で作る `app` 型でも可)。アシスタント用のモデルは
  ツール呼び出し (`tools: true`) ができるものを選んでください。
- 通信は SysDynLab のサーバーから AI-Router へだけ行います。ブラウザは AI-Router の URL もトークンも知りません。
  リクエストには `X-AI-End-User` (ユーザー ID) と `X-AI-Priority: interactive` を付けます。
- AI に送るのは、開いているモデルの内容 (変数名・式・単位・説明)、選択中の変数名と会話です。
  外部の API (`external: true` のモデル) を使う場合は、画面に注意を表示します。
- 1 ユーザーあたりの上限: アシスタント 400 リクエスト/時、予測 1500 リクエスト/時。
  API トークン (`sdlt_...`) からは使えません (スクリプトや外部の AI は MCP サーバーを使います)。
- **誰が AI を使えるか**: サインインしたすべてのユーザーです (自分のプロジェクトを作れば使えます)。
  `AUTH_REGISTRATION=true` (既定値) では誰でもアカウントを作れるので、無関係な人も AI-Router の枠を使えます。
  OIDC でも、プロバイダーにサインインできる人なら誰でもアカウントが作られます (例えば Google をそのまま使う場合)。
  一般公開しないサーバーでは `AUTH_REGISTRATION=false` にし、OIDC はプロバイダー側で利用者を絞ってください
  (この組み合わせで AI を有効にすると、起動時に警告を出します)。どの構成でも、全ユーザー合計のリクエスト数は
  `AI_REQUESTS_PER_HOUR` (既定 3000/時、アシスタントと予測の合計) で止まり、超えると AI タブにその旨を表示します。
- AI-Router が止まっている・混んでいるときは、AI タブにその旨を表示するだけで、ほかの機能は動き続けます。

### 環境変数一覧

| 変数 | 既定値 | 説明 |
|---|---|---|
| `PORT` / `HOST` | `4000` / `0.0.0.0` | 待ち受け |
| `PUBLIC_URL` | `http://localhost:5173` | ブラウザ向け URL (Cookie, CSRF, OIDC) |
| `EXTRA_ORIGINS` | – | 追加で許可する Origin (カンマ区切り) |
| `DATABASE_URL` | – | PostgreSQL。未設定なら PGlite |
| `PGLITE_DIR` | `./data/pglite` | PGlite の保存先 (`memory://` でメモリ) |
| `SESSION_SECRET` | 開発用固定値 | 32 文字以上。本番必須 |
| `AUTH_LOCAL` | `true` | メール/パスワード認証 |
| `AUTH_REGISTRATION` | `true` | 新規登録の許可 |
| `AUTH_REGISTRATION_LIMIT` | `20` | 同じ IP アドレスからの 1 時間あたりの新規登録数の上限 |
| `OIDC_<ID>_ISSUER` ほか | – | OIDC プロバイダー (`_NAME`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_SCOPES`, `_INTERNAL_URL`, `_TRUST_EMAIL`) |
| `OIDC_PROVIDERS` | – | OIDC プロバイダーの JSON 配列 |
| `WEB_DIST` | – | ビルド済み SPA のディレクトリ (Docker では設定済み) |
| `TRUST_PROXY` | `false` | X-Forwarded-* を信頼 |
| `LOG_LEVEL` | `info` | ログレベル |
| `AI_ROUTER_URL` / `AI_ROUTER_TOKEN` | – | AI 機能に使う AI-Router の URL とトークン (両方設定すると有効) |
| `AI_ROUTER_MODEL` | ツールを呼べる最初のモデル | AI アシスタントのモデル |
| `AI_ROUTER_SUGGEST_MODEL` | `AI_ROUTER_MODEL` | 式の予測のモデル |
| `AI_SUGGEST` | `true` | 式の予測 |
| `AI_REQUESTS_PER_HOUR` | `3000` | 全ユーザー合計の AI-Router へのリクエスト数の上限 (1 時間あたり) |

---

## English

### Overview

The SysDynLab server (`apps/server`) is a single Node.js process providing the
REST API (`/api`), the collaboration WebSocket (`/collab`, Hocuspocus/Yjs) and,
in production, the built single-page app. Data lives in PostgreSQL; without
`DATABASE_URL` an embedded PGlite database is stored in `PGLITE_DIR`, so local
development needs no Docker.

### 1. Local development

```bash
pnpm install
pnpm dev        # server on :4000 + Vite on :5173 (proxies /api and /collab)
```

Open **http://localhost:5173**. When the browser runs on another machine (VS Code port
forwarding, SSH tunnels), use `pnpm dev:remote` instead: Vite's dev server sends every
module separately (~900 requests, 15-30 MB), which takes tens of seconds over a slow
tunnel. `dev:remote` serves the optimized build, gzip-compressed, on the same port and
rebuilds it on changes (no HMR — reload the page to see them).

To open the app from other machines by IP address or host name, set the listen
address and add those origins (works for `pnpm dev` and `pnpm dev:remote`; Vite
rejects host names that are not listed):

```bash
WEB_HOST=0.0.0.0 EXTRA_ORIGINS=http://192.0.2.10:5173,http://myhost:5173 pnpm dev:remote
```

If you use another origin (e.g.
`http://127.0.0.1:5173`) add it to `EXTRA_ORIGINS` — state-changing requests
are checked against the allowed origins (CSRF protection). All settings are
documented in `apps/server/.env.example`. Tests: `pnpm --filter @sysdynlab/server test`.

### 2. Docker Compose

```bash
cd deploy
cp .env.example .env     # change every secret
docker compose up -d --build
```

The app listens on http://localhost:4000. Set `PUBLIC_URL` to the URL users
type in the browser. Behind a TLS-terminating reverse proxy use
`PUBLIC_URL=https://...` and `TRUST_PROXY=true`, and make sure WebSocket
upgrades on `/collab` are forwarded. The web build also writes Brotli/gzip
versions of its JS/CSS, which the server sends to browsers that accept them
(hashed assets are cached long-term), so the proxy does not need to compress.
`/api/events` is a Server-Sent Events stream (live project list): do not buffer
it (nginx honors the `X-Accel-Buffering: no` header the app sends); serving over
HTTP/2 also avoids the browser's per-host connection limit.

### 3. Enabling Authentik

The blueprint `deploy/authentik/blueprints/sysdynlab.yaml` creates the OAuth2/OIDC
provider and the `sysdynlab` application in Authentik automatically.

1. In `deploy/.env` set `AUTHENTIK_SECRET_KEY`, `AUTHENTIK_PG_PASS`,
   `AUTHENTIK_BOOTSTRAP_PASSWORD` (password of the `akadmin` user),
   `SYSDYNLAB_OIDC_CLIENT_SECRET`, and
   `OIDC_AUTHENTIK_ISSUER=http://localhost:9000/application/o/sysdynlab/`
   (browser-facing Authentik URL + `/application/o/sysdynlab/`, trailing slash included).
2. `docker compose --profile authentik up -d --build`
3. After a minute or two the blueprint is applied; check *Applications* in
   http://localhost:9000/if/admin/.
4. The SysDynLab login page now shows "Log in with Authentik".

The app container talks to Authentik through `OIDC_AUTHENTIK_INTERNAL_URL`
(default `http://authentik-server:9000`) while sending the public Host header,
so the issuer stays the browser-facing URL. Authentik's default email scope
returns `email_verified=false`; set `OIDC_AUTHENTIK_TRUST_EMAIL=true` only if
you want existing local accounts to be linked by email automatically. A
logged-in user can always link an identity by using "Log in with Authentik".

### 4. Google login through Authentik

1. Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID
   (Web application).
2. Authorized redirect URI: `<authentik URL>/source/oauth/callback/google/`.
3. Put `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` into `deploy/.env` and run
   `docker compose --profile authentik up -d`. The blueprint creates the Google
   source and adds it to Authentik's login page.

Manual alternative: Authentik admin → Directory → Federation and Social login →
Create → Google OAuth Source, then add it to the *Sources* of the stage
`default-authentication-identification`.

### 5. Alternative: Google directly (no Authentik)

Needs neither Docker nor Authentik and stays within Google's free tier (no billing account).
In Google Cloud Console create a project, then under *Google Auth Platform* fill in
*Branding*, choose the *Audience* (External = any Google account, Internal = your
Workspace organization; publish an External app to production, otherwise only test users
can sign in — the `openid email profile` scopes need no verification) and create a
*Client* of type *Web application*. Register `<PUBLIC_URL>/api/auth/oidc/google/callback`
(in development `http://localhost:5173/api/auth/oidc/google/callback`) as redirect URI —
Google requires `https://` and a domain name for anything but `localhost` — and set
the following, e.g. in `apps/server/.env` (git-ignored, read when the server starts):

```bash
OIDC_GOOGLE_NAME=Google
OIDC_GOOGLE_ISSUER=https://accounts.google.com
OIDC_GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
OIDC_GOOGLE_CLIENT_SECRET=xxxx
```

or use the `OIDC_PROVIDERS` JSON array. Any standards-compliant OpenID provider
works the same way.

### 6. Python notebooks (Pyodide / PySD)

Notebook code runs **in the user's browser** (Pyodide in a Web Worker); the server needs no
Python and no configuration. Requirements:

- **Browsers reach the CDNs.** By default Pyodide and its packages come from `cdn.jsdelivr.net`
  and PySD's wheels from `files.pythonhosted.org` (30–60 MB on first use, then cached).
- **Without internet access**, copy them into the app before building; the app uses the copy
  whenever `/python/manifest.json` exists:

  ```bash
  pnpm --filter @sysdynlab/web vendor:python            # PySD, matplotlib, scikit-learn, ... (~80 MB)
  pnpm --filter @sysdynlab/web vendor:python -- --all   # every Pyodide package
  # Docker: put VENDOR_PYTHON=1 into deploy/.env, then docker compose up -d --build
  ```

- **Reverse proxies must keep** `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless`; interrupting running code needs them
  (without them, "interrupt" restarts Python).
- With a Content-Security-Policy, allow `'wasm-unsafe-eval'` and the CDN in `script-src` and the
  CDN and PyPI in `connect-src` (only `'self'` with the self-hosted copy).

Security: notebook code — possibly written by a collaborator — runs in the browser of whoever
runs it. The API requires, besides the session cookie, a proof only the page can read (the
`sdl_csrf` cookie sent as `X-SDL-CSRF` header), so notebook code cannot call the API as the
signed-in user.

### 7. AI features (AI-Router, optional)

With an [AI-Router](https://github.com/sskrc/ai-router) configured, the editor gets two AI features; without
one, no AI UI is shown and nothing else changes.

- **AI assistant** ("AI" tab of the side panel, "AI" button in the top bar): ask about the open model or tell it
  what to change. It edits the open model directly (the operations of the editing API), and reads simulation
  and loop results. Each edit is one undo step of the user (Ctrl+Z, or "Undo" in the conversation). Viewers get
  no editing tool.
- **Equation predictions**: while a user writes an equation or initial value, the AI proposes one in grey
  (Tab accepts, Esc hides). Predictions that do not parse or use names the model does not have are not shown.
  Each user can turn them off in the AI tab.

Settings: `AI_ROUTER_URL` and `AI_ROUTER_TOKEN` (both required), optionally `AI_ROUTER_MODEL` (an id of
`GET /v1/models`; default: the first model that can call tools), `AI_ROUTER_SUGGEST_MODEL` (a small, fast model
for predictions; default: `AI_ROUTER_MODEL`) and `AI_SUGGEST=false` (no predictions). The token needs the `llm`
service in its AI-Router policy. Only the SysDynLab server talks to the AI-Router; browsers never see its URL or
token. What is sent: the open model (names, equations, units, documentation), the selected variables and the
conversation. Limits per user: 400 assistant requests and 1500 predictions per hour; API tokens cannot use them.

Every signed-in user can use the AI features. With `AUTH_REGISTRATION=true` (the default) anyone can create an
account, and an OIDC provider creates one for anyone who can sign in there (e.g. Google as is), so strangers can
spend the AI-Router's budget: for a server that is not for the public set `AUTH_REGISTRATION=false` and restrict
users at the identity provider (the server warns on startup when the AI is on and registration is open). In every
setup `AI_REQUESTS_PER_HOUR` (default 3000, assistant and predictions together) caps all users together.

See the table in the Japanese section for all environment variables.
