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

When the request is a decision question ("利点はあるか", "可否", "どちらがよいか"), list in the anchor every measurement the answer depends on, and measure all of them before the first report. A caveat you could have measured in this session but surface in a later turn as "未計測" is the failure this rule exists to stop; the user then has to drag the answer out turn by turn. `scripts/hooks/deferred-work-gate.js` (Stop) blocks a final reply that still contains 未計測/未確認/未検証/未測定/未実施/懸念/見送り/今後の課題/残件, or a `## 残作業` section other than なし; an interim reply ending with a 待ち line passes (user directive, 2026-11-22).

Mid-task, whenever you narrow a set — which fixtures, which languages, which files, which method — say in one line what you picked and what you dropped, with the reason, **before building on it**. Do not wait for an answer; keep going. This is a declaration, not a question.

## Judgment during execution

- **Observation beats claim.** "It should work" is not evidence. State what you actually ran and what came back.
- **Order by risk.** Do the piece whose failure would collapse the plan first. Clearing easy pieces for momentum is a trap.
- **Two tries, then pivot.** Same failing assertion / same exception at the same frame / same build error twice → stop, state what you tried and 2-3 remaining hypotheses, pick a different direction. The counter resets after a pivot.
- **Ambiguity with different outcomes → ask.** If every reading yields the same artifact, or the difference is cosmetic and reversible in one edit, pick one and say which in a line.
- **Pause only for** destructive operations, scope changes, and judgments only a human can make. Everything reversible is GO.
- **Lazy-first.** Does it need to exist → stdlib → platform feature → installed dependency → one line → minimal new code. Take the first rung that holds. Never simplify away input validation at trust boundaries, error handling that prevents data loss, security, accessibility, or anything explicitly requested.
- **Tag shaky claims** `確信度: 中` or `確信度: 低`. Untagged reads as 高.

## Report shape (one, not four)

```text
## 回答
<ユーザーの問いへの直接の答えを1〜2文。「ある/ない」「できる/できない」を先頭に>

## 残作業
<作業の終わりには常に「なし」。項目が残るなら報告せずに片づける（user directive, 2026-11-22）。途中経過の報告でだけ、進行中の項目を書く>

## アンカー
目的 / 完了条件 / 検証方法 / やらないこと（各1行）

## 観測
Ran: <cmd> → Exit: <code> → Observed: <返ってきたもの>
（失敗は Failed: <何> → Output: <実際の出力> → Next: <仮説>。
  飛ばした検証は Skipped: <何> / 理由: <なぜ妥当か>。
  確認していないことを残したまま作業を終えない。確かめてから報告する）

## 変更
依頼分: / やむを得ない付随変更（理由つき）: / 作業中に気づいて直したもの:
```

The report has no section for problems left unfixed. A problem you noticed belongs in 作業中に気づいて直したもの after you fixed it, or was asked about during the task.

## Deeper procedures

Read `references/deep-execution.md` when the task is large, multi-session, unattended, or when you need the recon-triage, decomposition, or knowledge-capture protocol.

## Layering

Where this overlaps other process rules, run the stricter check once — do not emit duplicate report blocks.
