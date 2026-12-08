---
name: zenn-article-workflow
description: Use when creating, revising, or finishing a Zenn article in ~/devs/zenn - runs the article-code consistency pipeline (mapping registration, checker, style check, DRAFTS_LOG) and enforces the publish rules (published stays false, weekly cadence is user-managed).
---

# Zenn Article Workflow

Companion to the loom:japanese-writing-style skill (invoke it for the prose itself) and the loom:zenn-article-structure skill (REQUIRED for new articles and 章立て changes — it owns the article structure). This skill covers the repo-side pipeline in `~/devs/zenn`.

## Hard rules

- Do not set `published: true`, and do not ask whether to publish, because the user manages publishing.
- `git push` syncs zenn.dev. Push only after verifying the diff touches ONLY drafts (`published: false`), `scripts/`, `articles-map.yaml`, or `DRAFTS_LOG.md`. A diff touching a published article's body goes live on push — get explicit user approval first.
- Frontmatter `emoji` is mandatory Zenn metadata; never delete it.

## Pipeline (per article)

1. Register the mapping: add/update the article's entry in `articles-map.yaml` — flat 3 keys only (`slug:` / `repo:` / `confidence:`), comma-separated for multiple repos, `null` for concept articles. The pre-commit publish-check warns on unregistered articles.
2. Consistency check: `node scripts/article-code-check.mjs <slug>`. Resolve every WARN with the repository implementation as the source of truth (fix the article, not the code). Pattern-explanation example code with no real counterpart goes into `scripts/article-code-check-ignore.txt` as `slug:token`, and the exclusion is noted in the final report.
3. Style: apply loom:japanese-writing-style rules; run its mechanical self-check (no `**` outside code, no sentence-final colon, no space between full-width and ASCII, no noun-phrase repetition 3+ per paragraph).
4. Record readiness: append `<slug> 公開準備完了 YYYY-MM-DD <check summary>` to `DRAFTS_LOG.md`.
5. Leave the article and its side changes uncommitted: the user edits the Japanese by hand and commits. Commit (still `published: false`) and push only when the user says to — one commit per article, message `docs(<slug>): 実装との整合と文体を公開前確認`.

## Verification before closing

```bash
node scripts/article-code-check.mjs <slug>; echo $?   # must be 0
grep -m1 "^published:" articles/<slug>.md              # must still be false for drafts
```

The lefthook pre-commit hook re-runs the checker automatically when a `published: false → true` flip is ever committed (that flip is the user's move, not yours).

## Cのコードを載せる記事とbook（2026-09-20追加）

公開前に `node scripts/c-block-check.mjs <slug>` を実行する。記事に書かれたコマンドでビルドし、最適化の有無とSanitizerの有無で挙動が変わるブロックを `NG` として挙げる。`NG` は判定ではなく候補なので、1件ずつ見て、直すか、`scripts/c-block-check-ignore.txt` に根拠つきで登録する。意図的にバグを入れたサンプルは `san-finding` だけを除外し、`san-opt-diff` は監視に残す。

スクリプトで確かめられない項目は、次を人が確かめる。読者コメント199件の指摘の型から作った。

- 規格と実装の区別 「C言語は〜」と書いた文が、規格の話か、特定の処理系やABIの話かを書き分ける。スタックとヒープは規格にない。`char`と`signed char`は別の型。`long`が`int`より広いとは限らない
- `NULL`と戻り値 `malloc`、`open`、`read`、`write`の戻り値を確認する。説明のために省いたなら、省いたと本文に書く
- 型 読むだけのポインタは`const`。添え字とサイズは`size_t`にそろえる。`getc`系の戻り値は`int`で受ける。符号付き整数の右シフトは除算と同じ結果にならない
- 用語 ニーモニックとオペコード、型変換とキャスト、ABIとAPI、関数とシステムコールを区別する
- 境界値 0、負数、上限値、入力が1つ増えた場合でも説明どおりに動く
- 歴史と出典 人名、年、「誰が作ったか」は一次資料で確かめる。AIが挙げた出典はリンク先を開いて内容を見る
- ベンチマーク 比較の条件をそろえ、コンパイラの版と最適化の指示を書く。計測対象のデータには実行時に値を入れ、計測値が`0.000`になっていないかを見る（計測プログラムはスクリプトの除外対象）
- 記事内の整合 本文の説明とコードの関数名、初期値、アドレスの並びを合わせる。同じコードが複数の見出しに出るなら全部に同じ修正を入れる
- 危険なAPI `strncpy`を安全な関数として紹介しない。`atoi`より`strtol`。`qsort`の比較関数で減算しない
- 誇張 「最適解」「一切〜ない」「根絶」「唯一の正解」を、事実で支えられる範囲に弱める

指摘コメントへの対応は、実測して直し、謝辞つきで1回返して終える。黙って直さない。
