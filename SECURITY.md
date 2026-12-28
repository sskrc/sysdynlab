# Security / セキュリティ

Please report a vulnerability privately through
[GitHub's private vulnerability reporting](https://github.com/sskrc/sysdynlab/security/advisories/new),
not in a public issue. Only the latest release and `main` get fixes.

脆弱性を見つけたときは、公開の Issue ではなく、上のリンク (GitHub の非公開の報告) から知らせてください。
修正の対象は最新の Release と `main` です。

Before you run a public server / 公開のサーバーで動かす前に:

- Change every secret in `deploy/.env`. The server refuses to start in production with the example `SESSION_SECRET`.
- `AUTH_REGISTRATION` is `true` by default: anyone who reaches the server can create an account. Set it to `false` for a private server.
- Serve it over HTTPS and set `PUBLIC_URL` and `TRUST_PROXY` to match ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).
- Embedding the editor: always send the `frame-ancestors` policy ([docs/EMBEDDING.md](docs/EMBEDDING.md)).
