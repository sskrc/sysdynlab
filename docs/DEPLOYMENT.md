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

Google OAuth クライアントのリダイレクト URI を
`<PUBLIC_URL>/api/auth/oidc/google/callback` にし、WebVensim に次を設定します。

```bash
OIDC_GOOGLE_NAME=Google
OIDC_GOOGLE_ISSUER=https://accounts.google.com
OIDC_GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
OIDC_GOOGLE_CLIENT_SECRET=xxxx
```

(または `OIDC_PROVIDERS` に JSON 配列で指定。) Google はメールアドレス検証済みフラグを返すため、
同じメールのローカルアカウントへ自動でリンクされます。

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

Open **http://localhost:5173**. If you use another origin (e.g.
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
upgrades on `/collab` are forwarded.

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

Register `<PUBLIC_URL>/api/auth/oidc/google/callback` as redirect URI and set

```bash
OIDC_GOOGLE_NAME=Google
OIDC_GOOGLE_ISSUER=https://accounts.google.com
OIDC_GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
OIDC_GOOGLE_CLIENT_SECRET=xxxx
```

or use the `OIDC_PROVIDERS` JSON array. Any standards-compliant OpenID provider
works the same way.

See the table in the Japanese section for all environment variables.
