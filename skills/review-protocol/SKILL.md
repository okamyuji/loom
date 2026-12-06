---
name: review-protocol
description: Use when requesting, running, or responding to a code or document review round — severity, consensus (N=3, K=2), fix verification, invariant-based review with stated preconditions, and the items every reviewer prompt must include. レビュー依頼 / レビュー実施 / レビュー対応 / 敵対的レビュー.
---

# Review Protocol

The round cap lives in `${CLAUDE_PLUGIN_ROOT}/rules/common/review.md` and is enforced by `review-round-budget.js`.

Review after writing or modifying code and before merging to a shared branch, with CI green and conflicts resolved first.

Severity drives the outcome: security vulnerabilities and data-loss risks block the merge; bugs and significant quality issues are fixed before merge; maintainability and style notes are informational.

Look hardest at what is expensive to find later: hardcoded credentials, injection through string-built queries, unescaped user input, unsanitized file paths, missing authz on state-changing paths, swallowed errors, N+1 queries, unbounded queries without pagination. Auth, payments, user data, cryptography, and untrusted-input parsers get a dedicated security pass.

**"Zero findings" is never the exit condition.** A reviewer given a findings budget fills it, and each fix is fresh text with fresh attack surface, so the count floats at 3–5 forever. Exit on the round cap, or on no blocking-severity findings — never on a count that reaches zero.

**Bound vs. fix-now.** The fix-now rule decides *whether* a finding is acted on; it does not decide *how many rounds may run*. Stopping at the cap with open findings in the report is not deferral and does not need a backlog file.

**A fix carries the same burden of proof as the finding.** Reviewers are made to state a reproduction-or-refutation condition; your fix needs one too. Before applying: confirm the finding against the primary source (the code, the vendor doc, the running system), then confirm *the fix you are about to write* against that same source — an API name, permission, metric, or default recalled from memory is wrong often enough to assume it is. After applying: observe the result (the value the live system reports, a test that fails without the fix). "I changed it, so it is fixed" is not an observation. Swapping the flagged component for a different one is the highest-risk shape: the original finding disappears and a fresh defect arrives unseen. Measured 2026-07-26: two consecutive review rounds where most blocking findings were defects in the previous round's unverified fixes — this, not the reviewer, is what prevents convergence.

**Report everything, filter afterwards.** Never instruct a reviewer to report only critical issues, to be conservative, or to suppress anything — a reviewer told to withhold withholds real bugs. Ask for every concern, ranked by severity, then decide what to act on from the full list. Filtering belongs to the triage step, not the review step.

**Consensus.** N=3 reviewers, K=2 to act. A singleton finding is still reported in full with its single-reviewer status noted; it is triaged, not dropped, and no finding is written to a backlog file to get it out of the report. Automated gates pass before any reviewer runs, and reviewers are told gate-covered checks are out of scope. When the loop has a frozen finish line, `ACCEPTANCE.md` (max 10 machine-checkable items) holds it; its absence relaxes nothing above.

**External findings (CodeRabbit, human reviewers, PR comments) are binary: fix now, or reject as a misreading with a stated reason.** Heaviness is not a deferral reason. (User directive, 2026-07-19, all projects.)

A quality complaint `ACCEPTANCE.md` does not cover is a criteria question — ask before rewriting. Fixes are new code: re-review the touched files before closing the round.

## 不変条件ベースのレビュー（user directive, 2026-09-11, all projects）

- レビューの目的は「不変条件（spec / design.md の不変条件節、無ければ要件）を守れているか」の確認である。不変条件ごとに「対応する検証（テスト・ゲート）があり、それが通っているか」を判定する。不変条件に無い観点の指摘は、レビューの合否とラウンドの継続には数えない。ただし事後の改訂候補として残さず、作業中に別 commit で直す（user directive, 2026-10-10, all projects。loom:anchor-driven-execution の規約に従う）。
- 不変条件と並べて、前提（受け付ける入力の範囲、接続や環境の設定、呼び出し側の使い方）をレビュー前に書く。前提が開いていると、一次情報を守るレビュアーほど前提の外側から本物の違反を見つけ続け、ラウンドが収束しない。
- 書かれていない前提に依存する指摘には、レビュアーがその前提を1文で書く。受け手はコードを直す前に、その前提を範囲内か範囲外か決めて前提に書き足す。範囲外なら、その前提を根拠に棄却する。範囲内なら通常の指摘として直す。前提を決めるまで、コード修正も再レビューも起こさない。範囲外にした前提は、棄却した指摘の本文と再現条件を添えて、最終報告の「範囲外にした前提」に必ず一覧で書く。判定を下すのは受け手なので、利用者が事後に覆せるようにするため（user directive, 2026-10-12）。実測（2026-10-12、各3回）: この指示が無いと、同じ前提依存の指摘が3回とも「直して再レビュー」に回った。指示があると3回とも前提の決定に回り、前提に依存しない指摘への誤付与は0件だった。
- ラウンドの再レビューは差分だけを対象にする。差分の外に新たな発見をしない。差分の外で気づいたことは、そのラウンドの合否に数えず、ラウンドも延ばさない。気づいた問題は作業中に別 commit で直す。
- レビュアーもレビュイーも一次情報（コード、ベンダー文書、実行結果）に当たり、実動作で検証した指摘と修正だけを出す。記憶や推測に基づく指摘・修正は出さない。指摘には再現条件、修正には検証コマンドと出力を付ける。
- 要件にない大規模対応（リファクタ、アーキテクチャ変更、汎用化）は、指摘も対応も一切行わない。
- コードのレビューでは、依頼文に次の8観点をこの語のまま書く（user directive, 2026-11-15、2026-12-06に4観点を追加）。依頼を「要求違反と再現できる不具合」に絞ると、これらを誰も見ず、push 後の CodeRabbit がまとめて見つける。
  - 入力の網羅 対応をうたう入力の種類（言語、構文、形式、OS）ごとに、扱えない形が無いか。
  - 異常な形の入力 巨大、1行だけ、同名が大量、深い入れ子のときの計算量と時間。
  - 文書の正確さ README や手順の記述が実装と一致し、固定パスや環境依存が無いか。
  - 試験の識別力 実装が誤っていても（代替の経路などで）通ってしまう試験が無いか。
  - 中断と並行 await や非同期の待ちの間に、対象の削除、別の要求、利用者の操作、別端末の変更が起きても壊れないか。
  - 移行の途中状態 旧版のデータ、移行の途中で止まった状態、旧い設定や置き場所が残っていても正しく動くか。
  - エラーの伝え方 失敗を握りつぶしたり成功と報告したりせず、部分的な失敗で結果を確定させていないか。
  - 実行環境の差 CPU 数、シェルや言語の版、OS の権限、署名や entitlements、DB の設定の違いで動きが変わらないか。
  `review-round-budget.js` が欠けた依頼を止めるのはコードのレビューだけで、記事や設計書のレビューは止めない。コードのレビューと見なすのは、レビュー役の種類（code-reviewer、security-reviewer など）、依頼文の `git diff`、ソースファイルの拡張子のどれかがあるとき。誤判定なら「観点対象外: <理由>」と書く。
- 似た不具合はまとめて指摘する（user directive, 2026-12-06）。1件見つけたら、同じ形（同じ欠落、同じ誤用、同じ前提の取り違え）をリポジトリ全体から grep などで洗い出し、根本原因ごとに1件の指摘として、該当箇所をすべて列挙する。依頼文には「同じ形の洗い出し」をこの語のまま書く。1件ずつ届くと、直した次のラウンドで同じ形が別の場所から見つかり、往復が増える（MangaViewer PR #23 では `cloudKitDatabase` の欠落、遅れて届く子の行、テストのコンテナの保持が、この形でラウンドをまたいだ）。
  - 指摘を受けて直す側も、同じ形を洗い出してからまとめて直す。
  - 再レビューのラウンドでは、差分の中で見つけた指摘の同じ形を、差分の外も含めて列挙する。差分の外の箇所は、そのラウンドの合否に数えない。受け手は上の「差分の外で気づいたこと」と同じく、同じラウンドの中で別 commit で直す。
- レビュアーへの依頼文には上の各項目を必ず含める。
