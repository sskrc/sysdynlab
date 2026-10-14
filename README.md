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

**共同作業とアカウント**
- 同じプロジェクトを複数人でリアルタイム編集（Yjs CRDT）。相手のカーソル・選択・編集中の変数が見えます
- アカウント（メール＋パスワード）と OIDC ログイン。**Authentik 経由で Google ログイン**に対応
- メンバー招待（編集者/閲覧者）、招待リンク、バージョン履歴（保存・復元）

**互換性・入出力**
- Vensim `.mdl` の読み込み（式・添字・ルックアップ・スケッチ・図上のグラフ/表/スライダー・カスタムグラフ）と書き出し
- SDXorg の Vensim テストモデル 125 個で、Vensim の出力と 0.1% 以内で一致することを自動テストで確認
- JSON、図の SVG / PNG、結果の CSV、式ドキュメント（Markdown）

**その他**
- 日本語 / 英語 UI（切替可能、ユーザーごとに保存）、ライト / ダークテーマ
- プラグイン機構（関数・インポーター・エクスポーター・結果パネル）と REST API

## すぐに試す（開発環境）

必要なもの: Node.js 20 以上、pnpm 9 以上（Docker は不要。DB は組み込みの PGlite を使います）

```bash
pnpm install
pnpm dev          # API サーバー (:4000) と Web (:5173) を起動
```

ブラウザで http://localhost:5173 を開き、「新規登録」からアカウントを作成します。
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

その他のショートカットは画面右上の「…」→「キーボードショートカット」、関数一覧は「関数リファレンス」にあります。

## 構成

| パス | 内容 |
|---|---|
| `packages/model` | モデルのスキーマと Yjs ドキュメントとの変換 |
| `packages/engine` | 式パーサ、コンパイラ、シミュレーター、関数、単位、分析、感度分析、最適化 |
| `packages/mdl` | Vensim `.mdl` の読み込み・書き出し、サンプルモデル |
| `apps/server` | Fastify + Drizzle（PostgreSQL / PGlite）、認証、REST API、Hocuspocus（同時編集） |
| `apps/web` | React + Vite + Tailwind の Web アプリ |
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
- **Collaboration:** real-time co-editing (Yjs) with live cursors and selections, accounts, OIDC login
  (**Google via Authentik**), editor/viewer roles, invitation links, version history.
- **Compatibility:** Vensim `.mdl` import/export (including graphs, tables and sliders placed on the sketch and custom graphs); 125 SDXorg test models match Vensim's output within 0.1 %.
- **i18n & extensibility:** English/Japanese UI, light/dark theme, plugin registry and REST API.

Quick start: `pnpm install && pnpm dev`, then open http://localhost:5173.
Production: see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Extending: [docs/EXTENDING.md](docs/EXTENDING.md).
