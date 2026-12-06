# Code Review

## Round budget and reviewer prompts

`scripts/hooks/review-round-budget.js` enforces these. It counts review rounds per session per repository, so name every repository under review by its absolute path, followed by a space or a line break. It blocks a review past the cap, a reviewer prompt without `一次情報` or "primary source", a code-review prompt without the four required viewpoints, and round 4 or later without `根本原因` or "root cause". Each block message says what to do next: stop and report, record a raise in `grantedBy`, or rewrite the prompt. The cap is set at the start: the default, or a value derived from the plan's task count. Past it, a review whose prompt states the root cause gets one more round, at most twice, and the hook itself records those raises. After that, only the user's typed message that mentions ラウンド or 上限 lifts the cap: ask, then copy the whole message into `grantedBy`. An answer picked in a choice dialog does not count. `bypass-guard.js` checks the copy against the transcript. The cap covers every review loop, including the per-task fix loop in subagent-driven-development, whose own five-round text it overrides.

## Primary sources first, then live verification

This applies to findings and fixes alike (user directive, 2026-10-10, all projects). Before raising a finding, read the primary source (the code at file:line, the vendor doc, the spec) and then reproduce the problem by running it: a command, a test, or the real system, with the observed output quoted. Before applying a fix, check it against the same primary sources, then run it and observe the result: a test that failed before the fix and passes after, or the live system's output. A finding or fix backed only by reading, memory, or inference is not raised and not applied. Every reviewer prompt states both requirements. When a reviewer cannot run something, the finding is marked `未確認` and is not acted on until you run it yourself.

When requesting, running, or responding to a review, read the `loom:review-protocol` skill first: severity, consensus, fix verification, invariant-based review with stated preconditions, and the items every reviewer prompt must include.
