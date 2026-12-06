# Code Review

## Round budget and reviewer prompts

`scripts/hooks/review-round-budget.js` enforces these. It counts review rounds per session per repository, so name every repository under review by its absolute path, followed by a space or a line break. It blocks a review past the cap, a reviewer prompt without `一次情報` or "primary source", a code-review prompt without the eight required viewpoints and the same-shape sweep (同じ形の洗い出し), and round 4 or later without `根本原因` or "root cause". Each block message says what to do next: stop and report, record a raise in `grantedBy`, or rewrite the prompt. The cap is set at the start: the default, or a value derived from the plan's task count. Past it, a review whose prompt states the root cause gets one more round, at most twice, and the hook itself records those raises. A run whose subagent type matches `security[-_]?reviewer` (such as loom:security-reviewer) and whose prompt says push range (or push 範囲) gets its own automatic raise, at most three times, and never uses the root-cause raises. After that, only the user's typed message that mentions ラウンド or 上限 lifts the cap: ask, then copy the whole message into `grantedBy` with the Write tool. An answer picked in a choice dialog and an accepted input suggestion do not count. `bypass-guard.js` checks the copy against the transcript. The cap covers every review loop, including the per-task fix loop in subagent-driven-development, whose own five-round text it overrides.

## Primary sources first, then live verification

This applies to findings and fixes alike (user directive, 2026-10-10, all projects). Before raising a finding, read the primary source (the code at file:line, the vendor doc, the spec) and then reproduce the problem by running it: a command, a test, or the real system, with the observed output quoted. Before applying a fix, check it against the same primary sources, then run it and observe the result: a test that failed before the fix and passes after, or the live system's output. A finding or fix backed only by reading, memory, or inference is not raised and not applied. Every reviewer prompt states both requirements. When a reviewer cannot run something, the finding is marked `未確認` and is not acted on until you run it yourself.

When requesting, running, or responding to a review, read the `loom:review-protocol` skill first: severity, consensus, fix verification, invariant-based review with stated preconditions, and the items every reviewer prompt must include.

## Ending the review loop (user directive, 2026-12-07, all projects)

Reviewing one large branch over and over, then fixing what each round finds, did not raise quality. Every whole-branch review found new edge cases, and reviewers raised settled design choices again. Work this way instead:

- Tell every reviewer what is settled. Each repository's `.coderabbit.yaml` (`reviews.path_instructions`) lists the design decisions and the risks the user accepted; the GitHub review reads it. When the user decides a finding, add the decision there in the same change.
- Ship small. Open one pull request per task of the implementation plan, so each review sees a small diff.
- Triage external findings once. Fix reproducible defects and failures that ordinary use triggers; answer the rest in their thread with the reason and close them. Later reviews of the same pull request look only at the fix diff.
- Do not add a local CodeRabbit CLI review before push. Its engine and viewpoints differ from the GitHub review: on MangaViewer #23 the local run and the next GitHub review raised different findings, so the local run cost time and quota without reducing what GitHub raised.
- Merge when CI is green and no finding reproduces in ordinary use. A race that needs several user actions to overlap within one asynchronous wait is answered in its thread and closed, unless it deletes or overwrites saved data, and the repository's `.coderabbit.yaml` records it, unless the user asks for the fix (user directive, 2026-12-07).
- Run the heavy checks (mutation testing, simulator test runs, Stryker) once, just before opening or updating the pull request. While fixing, run only the tests that cover the change. The thresholds themselves do not change.
