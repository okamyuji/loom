# ja-style

AI が書いた日本語文書の癖を、書き込み直後の機械検査で見つけて文ごと書き直させる仕組みです。

## 構成

- `check.js` 検査本体。hook からは `session-start` / `post` / `stop`、手動では `add` / `set-severity` / `stats` / `scan` を使います。
- `rules.json` NGワードのルール。1本ごとに `good`（良い書き方）を持ちます。追加は `check.js add`、重大度の変更は `check.js set-severity --id <id> --severity error|warn` で行います。
- 状態は `~/.local/share/loom/ja-style/`（`LOOM_JA_STYLE_DIR` で変更可）に置きます。`add` で足したルールと `set-severity` の変更は、同じ場所の `rules.local.json` に書きます。同梱の `rules.json` は書き換えません。`counts.jsonl` が検出集計、`session-<id>.jsonl` がセッション中に触れた文書と Stop での差し戻し回数です。

## 動き

1. Edit / Write / MultiEdit の直後に `post` が動き、挿入されたテキストだけを検査します。既存の文は見ません。
2. `error` があれば `decision: block` で書き直しを要求します。`warn` だけなら additionalContext で知らせるだけで止めません。
3. Stop 時に `stop` が、セッション中に触れた文書と、`git status` 上の変更済み文書のうちセッション開始後に更新されたものを再検査します（開始時刻は SessionStart の `session-start` が記録します。記録が無ければ git 側は見ません）。git 管理下の文書は HEAD から変わった行だけを見ます。未追跡の文書と git 管理外の文書は全文を見ます。`error` が残っていれば継続を求めます。差し戻しは1セッション2回までで、`stop_hook_active` のときは動きません。
4. 警告文は「検出文を丸ごと書き直す。語の置換だけは禁止」を先頭に置き、1件ごとに rule id・該当文・良い書き方を返します。1回に返すのは5件までです。

## 対象

- 拡張子 `.md .mdx .markdown .txt .rst .adoc .tex`。ルール照合は日本語8文字以上の挿入テキストから、集計検査は60文字以上から行います。
- 除外: `node_modules` `.git` `vendor` `dist` `build` `.claude` 配下（rules.json 自身とスキル本文を巻き込まないため）。loom の `rules/`、`user-agents/`、`skills/`（`skills/statechart/` を除く）も対象外です。
- コードブロック、インラインコード、frontmatter、HTMLコメント、引用行、表の行、URL は空白化してから照合します。

## 集計検査（rules.json とは別にスクリプトで判定）

- `agg-same-ending` 同じ文末が3文以上続く
- `agg-mixed-style` です・ます調の文書に常体の文が混在する
- `agg-plain-style` 文書全体が常体

いずれも `warn` で、`business` シーンだけで動きます。比喩の重ね使いと同一名詞句の3回反復は未実装で、拡張余地として残しています。

## 切り替え

- `JA_STYLE_DISABLE=1` で全停止。
- `JA_STYLE_SCENE=novel` で創作向け（`scenes` に `business` しか持たないルールを外す）。`off` で停止。
- プロジェクト単位は `<repo>/.ja-style.json` に `{"scene":"novel","disabled":["id"],"rules":[...],"exclude":["DRAFTS_LOG.md"]}`。検査器は対象ファイルの所属ディレクトリから上位へこのファイルを探し、見つからなければセッションの cwd 直下のものを使います。セッションを `~/devs` のようなリポジトリ外で始めても、文書のリポジトリの設定が効きます。`exclude` はベース名か末尾パスの一致で文書を検査対象から外します（固定書式のログ向け。post / stop / scan すべてに効きます）。テストは `node --test check.test.js` で実行します。

## 既知の穴

- Bash の heredoc や `sed` で書いたファイルは PostToolUse を通りません。Stop の `git status` 走査で拾いますが、git 管理外の場所は拾えません。
- 週次の会話履歴分析は自動化していません。`check.js stats` の上位から手で見直すか、cclens の集計と併用します。

## 登録先

プラグインの `hooks/hooks.json` の `SessionStart`、`PostToolUse`（matcher `Edit|Write|MultiEdit`）、`Stop` です。
