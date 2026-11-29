---
name: sgrep
description: Use when searching a local codebase or document set by intent rather than by a known name — 「〜している箇所はどこ」「〜の処理を探して」「where is X handled」 — and the exact identifier, string, or regex is not yet known. Not for known names or exact text (use Grep).
---

# sgrep

sgrep はローカルの静的埋め込みと BM25 で、ripgrep の候補を意味で並べ替える CLI です。ネットワーク送信はしません（初回のモデル取得を除く）。

## 使い分け

| 状況 | 手段 |
|---|---|
| 関数名・文字列・正規表現が分かっている | 組み込みの Grep |
| 意図は分かるが名前が分からない | pipe 方式（既定） |
| 候補の識別子を1つも思い付けない | discovery 方式 |

## pipe 方式（既定）

Bash で次の形を実行します。正規表現には、意図に関係しそうな識別子の候補を `|` でつなぎます。

```bash
rg --json -C 3 '<識別子候補1|候補2|候補3>' <dir> | sgrep "<コードが何をするかの英文>" --stdin -n 10
```

- 正規表現は具体的な識別子の断片にする。`dir|path` のような汎用語だけの正規表現は、無関係な候補で埋まり外れる
- 問いは英文で、処理の内容を書く（例 `where the log directory path is decided`）
- rg と sgrep は同じディレクトリで実行する。出力のパスは現在のディレクトリからの相対パスになる
- 結果が的外れなら、正規表現の候補語を差し替えて再実行する

## discovery 方式（予備）

```bash
sgrep "<英文の問い>" <dir> -n 10
```

- 出力のパスは `<dir>` からの相対パスになる。`./src` を検索したら `src/` を前に付けて開く
- 初回はディレクトリごとに索引を作る。モデル取得込みで約9秒、以後は1秒未満
- 索引は `~/.cache/sgrep` にソースの写しを保存する。秘密情報を含むディレクトリには使わない
- pipe 方式より外れやすい。上位10件に正解が無いことがある

## 結果の扱い

- 返る範囲は手掛かりであり、証拠ではない。上位3件を Read で開き、実際の処理を確かめてから結論を書く
- 1位を正解と決めない。正解が2位以下に来ることがある
- 1行だけの範囲（`mod tests {` など）は外れとして読み飛ばす
- 終了コード 1 は結果なし、2 はエラー
- `--json` の各要素は `path` / `start` / `end` / `content` を持つ

## 前提

`sgrep` と `rg` が PATH にあること（`sgrep --version`）。導入は `cargo install --git https://github.com/context-dot-dev/sgrep --locked`。
