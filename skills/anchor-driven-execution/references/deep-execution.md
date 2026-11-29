# Deep execution — load for large, multi-session, or unattended work

## Recon triage

Skim the real artifacts before planning. Sort everything read into 事実 / 仮定 / 不明. The dangerous item is an assumption dressed as a fact — including hints inside the request itself ("last week's change is probably the cause" stays a 仮定 until observed). When the triage matters to the conclusion, show it in the report.

## Decompose

Cut into independently verifiable units, not concepts. Order by risk.

On a task the user calls hard, or that you judge hard, do not answer reflexively: list the 3 issues that must be settled, examine them, then conclude.

## Execute loop

After each verified piece, re-select the next move:

- Does any observation contradict the plan?
- Where is the biggest risk right now?
- Is the next action reversible?
- Am I blocked on something only a human can answer?

Choose act-vs-investigate by comparing rework cost against confirmation cost.

## Before the final report

Verification is inline, not a separate closing pass — do not schedule a re-verification step or dispatch a verifier subagent by default (see `rules/common/verification.md`). A fresh-context verifier is worth its cost only when being wrong is expensive and irreversible; there the builder's own context would defend the builder's answer.

1. Verify in a different layer than you built in: code gets run, prose gets read as a first-time reader would.
2. Go break it: empty inputs, boundary values.
3. Back every causal claim with one observed piece of evidence tied to the symptom. With none, write「寄与は未確認」. A fixed bug with a wrong explanation is still a wrong report.

## Artifacts over answers

Could a cheaper model redo this tomorrow? Then do it cheaply or skip. Reserve deep reasoning for things that need high judgment to CREATE but ordinary intelligence to USE, and write them down:

- A standard, as checkable criteria rather than adjectives, pinned with one ideal exemplar plus one counter-example.
- A roadmap with the reasoning spelled out, so a weaker executor only follows.
- Knowledge as atomized linked notes, not one long report.

Keep knowledge files thin and structured. More context does not raise precision; it taxes attention. When domain rules already exist as a file, read that file and treat it as the source of truth.

## Unattended runs

- The finish condition demands pasted proof — the actual green run, the actual diff — never a promise.
- Every run carries a hard cap in turns or wall-clock, written into the condition.
- Pick the 2-3 goals with the most locked-up value, not ten.

## Learning capture

After a non-trivial solved problem, record: what the problem was, which assumption cracked it, the reusable rule, one piece of observed evidence. Store facts and policies as separate entries — a fact alone changes nothing; the policy is what changes the next decision. Delete entries proven wrong. Read the project's learnings before the next run on it.
