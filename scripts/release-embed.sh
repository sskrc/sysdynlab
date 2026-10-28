#!/usr/bin/env bash
# Builds, checks and publishes the embedded editor for a tag (docs/EMBEDDING.md): the release
# workflow runs it on a tag `v*`; without GitHub Actions, run it where that tag is checked out
# (needs pnpm, Google Chrome or PW_CHANNEL=chromium, and gh signed in):
#   scripts/release-embed.sh v0.2.1
set -euo pipefail
tag="${1:?usage: scripts/release-embed.sh <tag>}"
cd "$(dirname "$0")/.."

[[ "$(git rev-parse HEAD)" == "$(git rev-parse "$tag^{commit}")" ]] || { echo "HEAD is not $tag" >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo "the working tree has changes" >&2; exit 1; }

WEBVENSIM_VERSION="$tag" pnpm build:embed
# the contract an embedding page relies on, against the files that go out
pnpm exec playwright test e2e/embed.spec.ts

cd apps/web/release
sha256sum webvensim-embed.tar.gz | tee webvensim-embed.tar.gz.sha256
protocol="$(node -p "require('../dist-embed/webvensim-embed.json').protocol")"
gh release create "$tag" webvensim-embed.tar.gz webvensim-embed.tar.gz.sha256 \
  --title "WebVensim $tag" \
  --notes "Embedded editor (docs/EMBEDDING.md): webvensim-embed.tar.gz, protocol $protocol."
