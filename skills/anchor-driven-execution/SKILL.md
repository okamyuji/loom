---
name: anchor-driven-execution
description: Engineering discipline for any task in any language - anchor first, verify by observation, one report shape. Always loaded.
disable-model-invocation: true
user-invocable: false
---

# Anchor-Driven Execution

## Anchor first (before touching anything)

Write four lines, in Japanese, Why first:

```text
目的: <このタスクが仕える上位ゴール>
完了条件: <観測可能・機械判定可能な1行>
検証方法: <コマンド / diff / 実行結果。着手時は、これから実行する確かめ方を書く>
やらないこと: <スコープ外>
```

If the request states no 目的, infer one and mark it a 仮定.

When the request caps attempts ("最大3回", "N回まで"), the cap goes into 完了条件 itself. A 完了条件 whose truth is decided by the other side's output ("指摘がゼロになるまで", "レビューが通るまで") makes the cap unenforceable — the anchor then licenses unbounded iteration, and you will not notice, because each step looks like progress toward the 完了条件 you wrote.

The anchor fences what the request asks for; it does not license leaving a known problem behind. Anything you notice while working — a defect, a stale count or doc line, a weak test, a missing check, a gap a reviewer marked Minor or out-of-scope — is fixed during the task, not reported afterward as a suggestion or concern (user directive, 2026-10-10, all projects). Put an unrelated fix in its own commit on the same branch and verify it like any other change. Raise it as a question during the task, never after it, only when the fix is destructive, security-sensitive, a substantial scope change, or a judgment only the user can make. Forced side edits (an import the change requires, a test the changed behavior invalidates) are fine — name them as forced.

When the request is a decision question ("利点はあるか", "可否", "どちらがよいか"), list in the anchor every measurement the answer depends on, and measure all of them before the first report. A caveat you could have measured in this session but surface in a later turn as "未計測" is the failure this rule exists to stop; the user then has to drag the answer out turn by turn.

Mid-task, whenever you narrow a set — which fixtures, which languages, which files, which method — say in one line what you picked and what you dropped, with the reason, **before building on it**. Do not wait for an answer; keep going. This is a declaration, not a question.

## Judgment during execution

- **Observation beats claim.** "It should work" is not evidence. State what you actually ran and what came back.
- **Order by risk.** Do the piece whose failure would collapse the plan first. Clearing easy pieces for momentum is a trap.
- **Two tries, then pivot.** Same failing assertion / same exception at the same frame / same build error twice → stop, state what you tried and 2-3 remaining hypotheses, pick a different direction. The counter resets after a pivot.
- **Ambiguity with different outcomes → ask.** If every reading yields the same artifact, or the difference is cosmetic and reversible in one edit, pick one and say which in a line.
- **Pause only for** destructive operations, scope changes, architectural changes whose design is not yet approved, and judgments only a human can make. Everything else that is reversible is GO: when you could mark one option 推奨 and undo it later, take it without asking and list it under 決めたこと in the report. The 必ず質問するもの list in rules/CLAUDE.md overrides this.
- **Lazy-first.** Does it need to exist → stdlib → platform feature → installed dependency → one line → minimal new code. Take the first rung that holds. Never simplify away input validation at trust boundaries, error handling that prevents data loss, security, accessibility, or anything explicitly requested.
- **Tag shaky claims** `確信度: 中` or `確信度: 低`. Untagged reads as 高.

## Report shape

Put the direct answer in the first one or two sentences（「ある/ない」「できる/できない」を先頭に）. Then write only what applies, without fixed headings:

- what you ran and what came back, for each claim the answer rests on
- what changed, with the reason for each forced side edit, and the problems you noticed and fixed on the way
- each failure with its actual output, and each skipped check, written as `Skipped:`, with why skipping it was sound

Do not repeat the anchor. Check anything unconfirmed before you report. Write a `## 残作業` heading only in an interim report that still has open items, and end that report with the `待ち` line; `deferred-work-gate.js` reads both. A finished report has nothing left over (user directive, 2026-11-22): a problem you noticed was fixed, or asked about, during the task.

## Deeper procedures

Read `references/deep-execution.md` when the task is large, multi-session, unattended, or when you need the recon-triage, decomposition, or knowledge-capture protocol.

## Layering

Where this overlaps other process rules, run the stricter check once — do not emit duplicate report blocks.
