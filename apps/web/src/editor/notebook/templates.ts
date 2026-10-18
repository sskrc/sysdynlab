import type { NewCell } from '@webvensim/model';
import type { LanguageCode } from '@/i18n';

/** Cells of a new notebook: a short guide and a PySD walkthrough that works with any model. */
export function starterCells(lang: LanguageCode): NewCell[] {
  const ja = lang === 'ja';
  const md = ja
    ? `# Python ノートブック

このノートブックの Python はブラウザの中で動きます（[Pyodide](https://pyodide.org)）。
\`wv\`（\`webvensim\` モジュール）から、エディタで開いているモデルを**いつでも最新の状態で**使えます。

| 関数 | 内容 |
|---|---|
| \`wv.pysd_model()\` | 現在のモデルを [PySD](https://pysd.readthedocs.io) に変換して読み込む |
| \`wv.results()\` | WebVensim の現在の実行結果（SyntheSim の値を含む）を DataFrame で取得 |
| \`wv.simulate(params)\` | WebVensim のエンジンで高速にシミュレーション |
| \`wv.constants()\` / \`wv.variables()\` | 定数・変数の一覧 |
| \`wv.add_run(df, "名前")\` | DataFrame を WebVensim のグラフに実行結果として追加 |
| \`wv.set_constant("名前", 値)\` | モデルの定数を変更（共同編集者にも反映） |
| \`wv.add_stock(...)\` / \`wv.add_flow(...)\` / \`wv.edit([...])\` | 変数の追加・式の変更など、モデルを編集（Ctrl+Z で元に戻せます） |

**Shift+Enter** でセルを実行します。パッケージは \`import\` すると自動で読み込まれ、\`%pip install パッケージ名\` で追加もできます。`
    : `# Python notebook

Python in this notebook runs inside your browser ([Pyodide](https://pyodide.org)).
\`wv\` (the \`webvensim\` module) gives you the model open in the editor, **always in its current state**.

| Function | What it does |
|---|---|
| \`wv.pysd_model()\` | translates the current model with [PySD](https://pysd.readthedocs.io) |
| \`wv.results()\` | WebVensim's current run (incl. SyntheSim values) as a DataFrame |
| \`wv.simulate(params)\` | fast simulation with WebVensim's engine |
| \`wv.constants()\` / \`wv.variables()\` | constants and variables of the model |
| \`wv.add_run(df, "name")\` | shows a DataFrame as a run in WebVensim's graphs |
| \`wv.set_constant("name", value)\` | changes a constant of the model (for everybody) |
| \`wv.add_stock(...)\` / \`wv.add_flow(...)\` / \`wv.edit([...])\` | builds and edits the model (undo with Ctrl+Z) |

Press **Shift+Enter** to run a cell. Packages load automatically on \`import\`; add others with \`%pip install package\`.`;

  const c = ja
    ? {
        load: '# 現在のモデルを PySD で読み込んで実行する',
        plot: '# ストック（積分変数）の推移',
        compare: '# 定数を変えた実行を PySD で計算し、WebVensim のグラフにも追加する',
        sweep: '# WebVensim のエンジンでパラメータを掃引する（PySD より高速）',
        noConst: '定数がありません',
        title: '最終時刻の値',
      }
    : {
        load: '# Translate the current model with PySD and run it',
        plot: '# Behavior of the stocks',
        compare: '# Run PySD with other values of a constant and add the runs to WebVensim’s graphs',
        sweep: '# Sweep a constant with WebVensim’s engine (much faster than PySD)',
        noConst: 'The model has no constants',
        title: 'Value at the final time',
      };

  return [
    { type: 'markdown', source: md },
    {
      type: 'code',
      source: `${c.load}
model = wv.pysd_model()
run = model.run()
run.head()`,
    },
    {
      type: 'code',
      source: `${c.plot}
stocks = set(wv.variables().query("kind == 'stock'").index)
cols = [col for col in run.columns if col.split("[")[0] in stocks]
run[cols].plot(title="PySD", figsize=(8, 4));`,
    },
    {
      type: 'code',
      source: `${c.compare}
constants = wv.constants()
scalars = [k for k in constants.index if "[" not in k]
if scalars:
    name = scalars[0]
    for factor in (0.5, 2.0):
        r = wv.pysd_model().run(params={name: constants[name] * factor})
        wv.add_run(r, f"PySD: {name} ×{factor}")
else:
    print("${c.noConst}")
constants.to_frame()`,
    },
    {
      type: 'code',
      source: `${c.sweep}
import numpy as np
import pandas as pd

if scalars:
    values = np.linspace(constants[name] * 0.5, constants[name] * 1.5, 11)
    final = pd.DataFrame({v: wv.simulate({name: v}).iloc[-1] for v in values}).T
    final.index.name = name
    final[[col for col in final.columns if col.split("[")[0] in stocks]].plot(marker="o", title="${c.title}");`,
    },
  ];
}
