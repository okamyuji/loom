---
name: ja-style-rules
description: Use when the user points out an awkward or AI-sounding Japanese expression in generated prose（「この言い方は変」「〜と書かないで」「日本語が不自然」）, asks to register or disable a ja-style rule, or asks which Japanese NG expressions are detected most（検出集計）. Not for general Japanese writing — that is japanese-writing-style.
---

# ja-style ルール登録

書き込み直後に日本語NG表現を検査する hook（`ja-style-check`）のルールを、指摘の場で増やします。指摘を受けたら人手で直すだけで終わらせず、同じ指摘を機械に引き継ぎます。

## 手順

1. 指摘された表現から正規表現を作る。語形変化を含める（例:「効く」なら `効(く|き|い[てた])`）。
2. 良い書き方を1つ以上決める。指摘の中に言い換えが含まれていればそれを使う。なければ提案して1行で確認する。
3. 登録する。

```bash
ja-style-check add \
  --id <kebab-case-id> \
  --pattern '<正規表現>' \
  --message '<何が問題か1文>' \
  --good '<良い書き方1>' --good '<良い書き方2>' \
  --severity warn \
  --scenes business
```

4. 登録後にダミー文で発火を確認する。

```bash
printf '<NG文を含む60文字以上の日本語>' > /tmp/ja-style-probe.md
ja-style-check scan /tmp/ja-style-probe.md
```

5. 指摘のあった文書本文を、語の置換でなく文ごと書き直す。

## severity の決め方

- `error`: 機械的に判定でき、誤検知がほぼない表現（記号、定型句、単語そのもの）。PostToolUse で block、Stop で書き直しを要求する。
- `warn`: 文脈で許される可能性がある表現。additionalContext で通知するだけで止めない。
- 迷ったら `warn`。誤検知が続く error は下げる。

## scenes

- `business`（既定）: 業務文書・記事・README。造語や比喩の検査はここだけで有効。
- `novel`: 創作。`--scenes '*'` のルールだけが有効。
- プロジェクト単位の切り替えは `<repo>/.ja-style.json` に `{"scene":"novel"}`、無効化は `{"disabled":["id"]}`。

## 集計と見直し

```bash
ja-style-check stats --days 30
```

上位に来た `warn` は言い換えの精度を上げるか、`ja-style-check set-severity --id <id> --severity error` で `error` に昇格させます。検出されない rule は残して構いません。

## やらないこと

- 既存 rule の pattern を無断で緩めない。誤検知の報告があったら、報告文を再現ケースとして残してから直す。
- 同梱の `rules.json` は書かない。追加は `ja-style-check add`、重大度の変更は `ja-style-check set-severity --id <id> --severity error|warn` を使う（重複IDと不正な正規表現を弾くため）。書き先は `~/.local/share/loom/ja-style/rules.local.json` で、`LOOM_JA_STYLE_DIR` で変えられる。
