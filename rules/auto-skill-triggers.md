# Auto-Skill Triggers

Invoke these yourself when the request matches, in any language, before reading files or asking questions. If a named skill is not listed here, say so in one line and proceed without it. "skip the skill" suppresses the trigger for that turn.

| Skill | Fires when the request is about |
|---|---|
| `loom:design-document-quality-gate` | 要求分析書 / 要件定義書 / 基本設計書 / 詳細設計書 / 詳細実装指示書 / ADR / RFC / design doc / spec / PRD — writing, revising, reviewing, or 敵対的レビュー. Also when `docs/01-requirements-analysis.md`, `docs/02-requirements-specification.md`, `docs/03-basic-design.md`, or `docs/design/adr/` exists and the turn touches `docs/`. |
| `loom:japanese-writing-style` | Japanese prose longer than a paragraph that the user will keep or publish — 記事 / ブログ / README / ドキュメント / 設計書. Not code comments, commit messages, or chat replies. |
| `loom:ja-style-rules` | User points out an awkward or AI-sounding Japanese expression（「この言い方は変」「〜と書かないで」）, asks to register/disable a ja-style hook rule, or asks for the NG-expression detection tally. Register the rule with `ja-style-check add`, then rewrite the flagged sentence. |
| `loom:zenn-article-structure` | Creating, restructuring, or reviewing a Zenn article — 記事作成 / 記事化 / 章立て / 構成. Pair with `loom:japanese-writing-style`; add `loom:zenn-article-workflow` for the repo pipeline. Not frontmatter-only edits. |
| `loom:fable-advisor-development` | 「Fableを使って」「Fableで」"use Fable", or an explicit ask for the advisor/executor split. Not for discussing the Fable model. |
| `loom:writing-refactor-instructions` | A refactor or debt survey wider than one known file — プロジェクト全体 / コードベース / module set — or the handoff artifact (`refactor-instructions.md`, 引き継ぎ指示書). Not a single known file, bug fixes, diff review, or 今すぐ実装して. |
| `superpowers:test-driven-development` | 機能追加・バグ修正の実装に入る前 — 実装して / 追加して / 直して / implement / fix。実装コードを書く前にテストを書く。単発の質問、調査、ドキュメント編集、リネームのみの変更は対象外。 |
| `loom:sgrep` | 名前の分からないコードを意図で探すとき — 「〜している箇所はどこ」「〜の処理を探して」 / where is X handled。関数名・文字列が分かっている検索は Grep のままにする。 |
| `loom:redstep` | GitHub Actions の run・ジョブが失敗した原因を調べるとき — CI が落ちた / Actions が赤い / why did the run fail。`gh run view --log-failed` の全量より先に使う。他の CI は対象外。 |
| `loom:skillification-eval` | 外部の tips・プロンプト手法・設定変更を「SKILL化すべきか」「常時適用すべきか」実測で判断するとき — SKILL化して判断 / 効果を実測 / A/B で測定。採用決定後のスキル執筆そのものは `superpowers:writing-skills`。 |
| `superpowers:brainstorming` | 機能追加・新規作成・挙動変更の依頼で設計に入る前（作って / 作りたい / 追加して / build / implement）。spike・bounded・architecturalを分類する。承認を待つのは、architecturalな変更と解釈で結果が変わる依頼だけ。小さく戻せる変更は前提を1行で示して進める（スキル側の承認の条件より優先する）。 |
| `superpowers:writing-plans` | 承認済みの設計から複数タスクの実装計画を書くとき（実装計画 / planを書いて）。 |
| `superpowers:subagent-driven-development` | 実装計画（docs/superpowers/plans/*.md）を今セッションで実行するとき。サブエージェントは1体ずつ、fix loopの回数はreview.mdの上限に従う。 |
| `superpowers:executing-plans` | 実装計画をサブエージェント無しで自分で実行するとき。 |
| `superpowers:using-git-worktrees` | 機能実装や計画実行を始める前に隔離ワークスペースを用意するとき。 |
| `superpowers:requesting-code-review` | タスク完了後・マージ前にレビューを依頼するとき（レビューして / code review）。`loom:review-protocol` も読む。 |
| `superpowers:receiving-code-review` | レビュー指摘（人・CodeRabbit・Codex）を受け取って対応を始める前。`loom:review-protocol` も読む。 |
| `superpowers:finishing-a-development-branch` | 実装完了・テスト緑でブランチの統合方法（merge / PR / 保留）を決めるとき。 |
| `verify` | アプリの動きを変えた変更のPRを出す前。リポジトリに`.claude/skills/verify`があるときだけ。文書やテストだけの変更は対象外。 |
