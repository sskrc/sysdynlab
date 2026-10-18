# WebVensim デプロイガイド / Deployment guide

日本語の後に英語版があります。 / English version below.

---

## 日本語

### 構成

WebVensim のサーバー (`apps/server`) は 1 つの Node.js プロセスで次を提供します。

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
WEB_HOST=0.0.0.0 EXTRA_ORIGINS=http://192.168.1.10:5173,http://myhost:5173 pnpm dev:remote
```
`http://127.0.0.1:5173` でアクセスする場合は `EXTRA_ORIGINS=http://127.0.0.1:5173` を設定してください
(CSRF 対策で Origin を検査しているため)。

- 設定項目は `apps/server/.env.example` を参照 (環境変数で渡します)。
- 開発用 DB は `apps/server/data/pglite` に保存されます。消すと初期化されます。
- PostgreSQL を使う場合: `DATABASE_URL=postgres://user:pass@localhost:5433/webvensim pnpm dev:server`
- テスト: `pnpm --filter @webvensim/server test`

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
`docker compose exec postgres pg_dump -U webvensim webvensim > backup.sql`

### 3. Authentik を有効にする (OIDC ログイン)

WebVensim は OpenID Connect で Authentik と連携します。同梱のブループリント
`deploy/authentik/blueprints/webvensim.yaml` が Authentik 側のプロバイダーと
アプリケーションを自動作成します。

1. `deploy/.env` で次を設定します。
   - `AUTHENTIK_SECRET_KEY`, `AUTHENTIK_PG_PASS`, `AUTHENTIK_BOOTSTRAP_PASSWORD` (管理者 `akadmin` のパスワード)
   - `WEBVENSIM_OIDC_CLIENT_SECRET` (長いランダム文字列。Authentik と WebVensim で共有)
   - `OIDC_AUTHENTIK_ISSUER=http://localhost:9000/application/o/webvensim/`
     (ブラウザから見た Authentik の URL + `/application/o/webvensim/`。末尾の `/` も必要)
2. 起動: `docker compose --profile authentik up -d --build`
3. 初回起動後 1〜2 分でブループリントが適用されます。
   管理画面 http://localhost:9000/if/admin/ (ユーザー `akadmin`) の
   「Applications → Applications」に **WebVensim** があることを確認します。
4. WebVensim のログイン画面に「Authentik でログイン」ボタンが表示されます。

補足:

- アプリコンテナは `OIDC_AUTHENTIK_INTERNAL_URL` (既定 `http://authentik-server:9000`) 経由で
  Authentik に接続し、ブラウザ向けの Host ヘッダーを付けて通信します。
  そのため issuer はブラウザ向け URL のままで問題ありません。
- Authentik の既定のメールスコープは `email_verified=false` を返します。既存のローカル
  アカウントへメールアドレスで自動リンクしたい場合のみ `OIDC_AUTHENTIK_TRUST_EMAIL=true`
  にしてください (Authentik のユーザーのメールが信頼できる場合のみ)。リンクしない場合でも、
  ローカルアカウントでログイン中に「Authentik でログイン」を実行すればそのアカウントに紐付けられます。
- Authentik を別ホスト・HTTPS で運用する場合は `OIDC_AUTHENTIK_ISSUER` を
  `https://auth.example.com/application/o/webvensim/` にし、`OIDC_AUTHENTIK_INTERNAL_URL` を空にします。

### 4. Google ログイン (Authentik 経由)

1. Google Cloud Console → 「API とサービス」→「認証情報」→「OAuth クライアント ID を作成」
   (種類: ウェブ アプリケーション)。
2. 承認済みのリダイレクト URI に **`<Authentik の URL>/source/oauth/callback/google/`**
   (例: `http://localhost:9000/source/oauth/callback/google/`) を追加。
3. `deploy/.env` に `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` を設定し、
   `docker compose --profile authentik up -d` で再作成します。
   ブループリントが Google ソースを作成し、Authentik のログイン画面に Google ボタンを追加します。
4. 利用者は WebVensim の「Authentik でログイン」→ Authentik の「Google」ボタンでログインできます。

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
4. 表示されたクライアント ID とシークレットを WebVensim に設定します。開発環境では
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
  pnpm --filter @webvensim/web vendor:python            # PySD・matplotlib・scikit-learn など (約 80 MB)
  pnpm --filter @webvensim/web vendor:python -- --all   # Pyodide の全パッケージ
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
API はセッション Cookie に加えてページだけが読める証明 (`wv_csrf` Cookie を `X-WV-CSRF`
ヘッダーで送る) を要求するため、ノートブックのコードからログイン中のユーザーとして
API を呼ぶことはできません。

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

---

## English

### Overview

The WebVensim server (`apps/server`) is a single Node.js process providing the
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
WEB_HOST=0.0.0.0 EXTRA_ORIGINS=http://192.168.1.10:5173,http://myhost:5173 pnpm dev:remote
```

If you use another origin (e.g.
`http://127.0.0.1:5173`) add it to `EXTRA_ORIGINS` — state-changing requests
are checked against the allowed origins (CSRF protection). All settings are
documented in `apps/server/.env.example`. Tests: `pnpm --filter @webvensim/server test`.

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

The blueprint `deploy/authentik/blueprints/webvensim.yaml` creates the OAuth2/OIDC
provider and the `webvensim` application in Authentik automatically.

1. In `deploy/.env` set `AUTHENTIK_SECRET_KEY`, `AUTHENTIK_PG_PASS`,
   `AUTHENTIK_BOOTSTRAP_PASSWORD` (password of the `akadmin` user),
   `WEBVENSIM_OIDC_CLIENT_SECRET`, and
   `OIDC_AUTHENTIK_ISSUER=http://localhost:9000/application/o/webvensim/`
   (browser-facing Authentik URL + `/application/o/webvensim/`, trailing slash included).
2. `docker compose --profile authentik up -d --build`
3. After a minute or two the blueprint is applied; check *Applications* in
   http://localhost:9000/if/admin/.
4. The WebVensim login page now shows "Log in with Authentik".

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
  pnpm --filter @webvensim/web vendor:python            # PySD, matplotlib, scikit-learn, ... (~80 MB)
  pnpm --filter @webvensim/web vendor:python -- --all   # every Pyodide package
  # Docker: put VENDOR_PYTHON=1 into deploy/.env, then docker compose up -d --build
  ```

- **Reverse proxies must keep** `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless`; interrupting running code needs them
  (without them, "interrupt" restarts Python).
- With a Content-Security-Policy, allow `'wasm-unsafe-eval'` and the CDN in `script-src` and the
  CDN and PyPI in `connect-src` (only `'self'` with the self-hosted copy).

Security: notebook code — possibly written by a collaborator — runs in the browser of whoever
runs it. The API requires, besides the session cookie, a proof only the page can read (the
`wv_csrf` cookie sent as `X-WV-CSRF` header), so notebook code cannot call the API as the
signed-in user.

See the table in the Japanese section for all environment variables.
