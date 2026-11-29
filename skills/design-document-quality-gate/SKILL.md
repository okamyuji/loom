---
name: design-document-quality-gate
description: Quality gate for producing, revising, reviewing, or auditing design documents — 要求分析書, 要件定義書, 基本設計書, 詳細設計書, 詳細実装指示書, ADR, RFC, design doc, spec, PRD, architecture doc — in any language, including 敵対的レビュー and audits of them.
when_to_use: >-
  Activate on any request that mentions or implies those document types, in any
  human language (Japanese, English, Chinese). Also triggers on review-side asks for those
  artifacts, including 敵対的レビュー, consensus review, audit, harden, セルフレビュー. Applies to every
  project stack with no language-based exclusion filter.
---

# Design Document Quality Gate

This skill governs HOW to build and review a long-form set of design documents so that the rework loop never recurs. It is invoked the moment you intend to write or revise a requirements / design / ADR document, BEFORE you open any file.

## Why this exists (failure modes it prevents)

These are the actual failure modes observed and that this skill blocks:

| # | Failure mode | Concrete symptom | Root cause |
|---|---|---|---|
| F1 | SSOT split | STYLE_GUIDE says "argon2 → Argon2id" but lint passes 0/0/0/0 because the rule isn't in lint_docs.py | Rules live in two places; no transfer step is enforced |
| F2 | Endless review loop | Round 1 fixes findings, Round 2 finds new ones, Round 3 finds yet others, never converges | No K-of-N consensus rule, no max-round bound |
| F3 | Substring corruption on auto-replace | `クリーン → 整然とした` rewrites スクリーン to ス整然と | Replacement script lacks word-boundary or context guard |
| F4 | Path misinterpretation | Files written to `~/typescript/...` instead of `~/devs/typescript/...` | No early working-directory checkpoint |
| F5 | Reviewer redundancy | 3 agents independently rediscover the same banned-vocab hits | Reviewer doesn't trust the lint; tries to be a lint+review at once |
| F6 | Style violations that lint can't catch | Heading skips, table column mismatches, ADR section omissions | Reviewer is overloaded with mechanical checks and misses these |
| F7 | Language-based exclusion filter | A skill suggests "use this in TS projects only" or "skip for PHP" | Excluding any stack reads as a loophole — document quality applies regardless of stack |
| F8 | Rubric-compliance > technical-validity inversion | Rubric says "only listed observations are valid", so reviewers cannot escalate a real data-loss bug because it lacks a rubric row | The rubric became a gag order on real issues |
| F9 | MVP-boundary cross collision | Requirements say "feature X is out of MVP scope" but design embeds X anyway | No cross-document boundary check before authoring sign-off |
| F10 | Partial-string false positive in banned-vocab match | `スクリーン` triggers the `クリーン` ban via substring `in` check | Lint uses bare substring containment instead of context-aware regex; both detection and auto-fix break |
| F11 | ADR-to-ADR decision disagreement | ADR-0028 says "export runs in a separate container", but ADR-0013/0015 still say "worker_threads in app process" | When a decision moves between ADRs, the older ADRs are not retargeted in the same revision. Reviewers see "all Accepted" and trust them individually |
| F12 | Rubric staleness against the documents it judges | RUBRIC's data-entity list says "16 entities" while the docs already have 18 | The rubric is treated as immutable; when the docs grow, the rubric is not bumped, and reviewers reject correct new entities as out-of-scope |
| F13 | Multiple residual corruptions from earlier corrupted auto-replace | `クリーン → 整然と` corrupted スクリーンショット into ス整然としたショット in ADR-0009 and スクリーンリーダー into ス整然としたリーダー in ADR-0023 | A naive `s///` ran once across the whole tree; cleanup only fixed the most visible hit. Other files kept the corruption because the cleanup was per-file, not corpus-wide |
| F14 | Author self-review is formal-only | "I ran lint and it was green, so the fix is done" — but the fix itself introduced new boundary-space violations, cross-reference errors, or contradictions in the SAME edit | The skill defined gates for external reviewers but did not require the author to run a self-review checklist on their own freshly-written prose before declaring done |
| F15 | No post-fix re-review | A consensus finding gets fixed; the author advances to seal without re-running reviewers on the touched files. The fix itself introduced a new contradiction nobody saw | The skill stopped at "fix everything reviewers found" without verifying that the fixes themselves are review-clean |

Each gate below corresponds to at least one failure mode. Do not skip a gate even if it feels redundant — every gate was added to stop a specific failure that occurred before.

## SSOT principle (binding, language-agnostic)

Exactly ONE machine-executable artifact is the source of truth for each rule class. The implementation language of that artifact is up to the project — Python, Node, Go, Rust, Deno, shell, Make-driven, even a markdown-comment-driven generator. The protocol is identical regardless of language.

| Rule class | SSOT (called the "doclint" artifact below) |
|---|---|
| Banned vocabulary, term unification, boundary spacing, forbidden markdown patterns | A machine-executable check that prints `Critical/High/Medium/Low` counts and a per-finding `[severity] path:line message`. Examples: `tools/doclint.py`, `tools/doclint.mjs`, `tools/doclint.ts`, `cmd/doclint/main.go`, `doclint.rs`, `tools/doclint.sh` |
| Per-document required sections, severity definitions | `docs/_quality/QUALITY_RUBRIC.md` |
| Human-readable rationale for the above | `docs/_quality/STYLE_GUIDE.md`, derived from the doclint artifact's rule tables |

Pick the doclint language to match the project so contributors don't fight a polyglot setup. The list below is exhaustive in the sense that every commonly-encountered project tier is covered — there is NO exclusion filter; any project that produces design documents installs a doclint, full stop.

| Project's primary language / stack | Suggested doclint implementation |
|---|---|
| TypeScript / JavaScript | `tools/doclint.mjs` (Node, built-ins only) |
| Go | `cmd/doclint/main.go` |
| C / C++ (compiled with clang or gcc) | `tools/doclint.sh` (POSIX shell + `grep -E`) or `tools/doclint.py` if Python is already a build-time dep |
| Rust | a `cargo run --bin doclint` binary |
| Ruby / Rails | `bin/doclint.rb` (Rake task: `rake doc:lint`) |
| Dart / Flutter | `tool/doclint.dart` (run via `dart run tool/doclint.dart`) |
| Terraform / HCL infra repo | `tools/doclint.sh` (POSIX shell + `grep -E`); CI calls it before `terraform plan` |
| Docker-first / container-orchestration repo | `tools/doclint.sh` baked into the build image so it runs the same way locally and in CI |
| Python | `tools/doclint.py` |
| Swift | `Scripts/doclint.swift` (executable swift) |
| Kotlin / Android | `tools/doclint.kts` (Kotlin script) |
| Anything else / multi-language repo | `tools/doclint.sh` with `grep -E` rule tables, or a Deno/Bun script if available |

**The truth is the doclint artifact; `STYLE_GUIDE.md` is the human-readable rendering of it.** Never edit STYLE_GUIDE to add a rule without simultaneously adding it to the doclint artifact in the same edit. If you only edit STYLE_GUIDE you have already created F1.

A pre-commit check (see `Verification` below) fails the build when STYLE_GUIDE mentions a term-unification mapping that does not appear in the doclint artifact's rule tables. That cross-check is language-agnostic — it grep's both files as plain text.

## The five-phase protocol

Run these phases in order. Each phase consumes the previous phase's output.

### Phase 0 — Anchor (one Bash call, before any file write)

Print and confirm the absolute working directory and verify it matches the user's stated path. This phase costs one Bash invocation and prevents F4 indefinitely.

```bash
pwd && ls -la
```

If `pwd` does not contain the directory fragment the user specified, STOP and ask. Do not write anything.

### Phase 1 — Decision freeze (MECE)

For every choice the documents must reach (database, auth method, CI gates, library versions, etc.), produce a table with:

| Decision | Options considered | Selected | Reason | ADR ID |
|---|---|---|---|---|

No row may be marked "TBD" or "default". A decision is either resolved with cited reason or it is removed from scope. This produces the [[feedback_mece_decision_freeze]] discipline.

### Phase 2 — Author with quality gates inline

Every document write goes through this loop:

1. Write the draft section.
2. Run the project's doclint command immediately. The exact invocation is whatever the project committed — examples: `python3 tools/doclint.py docs/`, `node tools/doclint.mjs docs/`, `go run ./cmd/doclint docs/`, `cargo run --bin doclint -- docs/`, `rake doc:lint`, `dart run tool/doclint.dart docs/`, `swift Scripts/doclint.swift docs/`, `kotlin tools/doclint.kts docs/`, `bash tools/doclint.sh docs/`. If no doclint exists yet, the FIRST thing to do is install one in the project's primary stack before authoring any further section. There is no opt-out — Go, C/C++, Rust, TypeScript, Ruby/Rails, Dart/Flutter, Terraform/Docker repos all install one.
3. Fix every Critical and High the doclint reports BEFORE moving to the next section.
4. Do not invoke an adversarial reviewer yet.

This stops F1 because doclint catches mechanical issues before a human reviewer is wasted on them. The skill does not assume Python; pick the doclint language to match the project so contributors don't fight a polyglot setup.

### Phase 2b — Author self-review checklist (MANDATORY, blocks F14)

**Lint green is necessary but not sufficient.** Lint catches what regex can see. It cannot see whether your new sentence introduces a semantic contradiction, breaks a cross-reference, or quietly violates an invariant declared elsewhere. After every non-trivial edit, the author runs this 10-item checklist BEFORE claiming the edit is done. The checklist is run mentally and recorded as a `// self-review:` marker in the commit message OR as a tabular entry in `docs/_quality/SELF_REVIEW_LOG.md`. Skipping this phase and reporting "lint green = done" is FORBIDDEN — it is the root cause of F14 (formal-only self-review).

**The 10-item checklist:**

1. **Boundary spaces** — did I introduce any half-width space between Japanese and ASCII in the new text? (Re-grep the edited line with the BOUNDARY_RE used by doclint.)
2. **Cross-references** — does my new text reference a section, FR/NFR number, ADR ID, or table? Did I open that target file and confirm it exists with the cited number?
3. **Term unification** — did I use the project's canonical form for every term I introduced? (sharedb → ShareDB, argon2 → Argon2id, etc.)
4. **Decision contradiction** — did my new text reach a different conclusion from any ADR that already covers the same decision keyword? If yes, did I retarget the older ADR in the same edit?
5. **State machine reachability** — if I touched a state machine, can every state be reached and exited? Did I declare any new exception edges (e.g., reaper running→queued) in the table, with their guard conditions?
6. **Invariant preservation** — if I touched a table the spec calls "must not be broken" (e.g., Revision reachability, audit chain), did I prove my edit cannot break it under the documented purge / TTL / retention rules?
7. **Contract vs implementation** — if I changed a DDL row or API contract, did I propagate the change to every other file that referenced that row? (use grep for the column name or endpoint path)
8. **Substring replacement safety** — if I applied a string replacement, did I verify with grep that no compound word was corrupted in any file?
9. **MVP boundary** — does my new text imply implementing something declared out-of-MVP-scope, or imply being part of MVP something declared out-of-scope?
10. **Reciprocal mention** — if my edit added a new entity / table / state / decision, did I add the corresponding entry to the rubric's freshness list (entity count, ADR count, section count)?

If ANY checklist item fails, fix the issue in the same edit. Do not advance to Phase 3 or seal until ALL ten pass for every edit made in this revision.

For multi-edit revisions, run a quick batch check: `grep` over the diff for the patterns above and produce a one-line summary. The cost is small; the cost of skipping it is the rework loop the user is seeing.

### Phase 3 — Adversarial review (K-of-N consensus, bounded, plus technical-validity escape hatch)

Only after lint reports `0/0/0/0` you invoke adversarial reviewers. Parameters are FIXED:

- **N = 3** parallel reviewers (independent agents, different seeds).
- **K = 2** is the acceptance threshold for *rubric-listed* findings. A rubric-listed finding is acted on only if 2 or 3 reviewers report it.
- **Technical-validity escape hatch (single-reviewer Critical):** A finding from a SINGLE reviewer is acted on immediately if it falls into the "technical-validity special categories": data integrity collapse, security collapse, service-down risk, MVP-boundary cross collision, decisive document-to-document contradiction, or contract-vs-implementation mismatch. The rubric is a floor, not a ceiling. This kills F8.
- Reviewers are prompted with `QUALITY_RUBRIC.md` and instructed to (a) report rubric-listed findings AND (b) report technical-validity special-category findings even if absent from the rubric. They are explicitly told NOT to re-check banned vocabulary or boundary spaces — that is lint's job.
- After a special-category finding is accepted, the rubric must be amended in the same round to add a matching observation point, so the next round catches it via the standard path. Special-category use should decrease toward zero over revisions.
- **Max rounds = 3, counted mechanically.** One round = one reviewer invocation on the artifact after an edit. Post-fix re-reviews (Phase 3.5), passes after removing a root cause, and confirmation passes all consume a round; the counter never resets. If round 3 still yields K-of-N consensus findings or unresolved special-category findings, you stop and ask the user how to proceed. Do not auto-iterate further. Enforced by `scripts/hooks/review-round-budget.js`.
- **Never exit on "zero findings".** Reviewers given a findings budget fill it, and each fix is new prose with new attack surface, so the count never reaches zero. Exit on the round bound, or on zero *blocking-severity* findings.

This kills F2 (loop), F5 (redundancy), F8 (rubric > technical inversion).

### Phase 4 — Auto-fix and detection with substring guard

When applying a mechanical text replacement OR detecting a banned token, the implementation MUST:

1. Refuse to operate inside code blocks (fenced triple-backtick or inline backtick), table identifiers, and code-like contexts (URLs, file paths).
2. Use boundary-aware regex with explicit Unicode character-class context guards. A bare term like `クリーン` MUST be matched with negative lookbehind/lookahead over the appropriate scripts. The minimum guard for Japanese banned vocabulary is `(?<![ァ-ヿ一-鿿])TERM(?![ァ-ヿ一-鿿])`, which prevents matches inside katakana or kanji compounds. A plain substring `in` check is FORBIDDEN, because it matches inside compounds (スクリーン contains クリーン) and corrupts them on replacement.
3. For detection (lint): use `re.search` with the guarded pattern; do not use `if word in line`.
4. For replacement (auto-fix): use `re.sub` with the same guarded pattern, never a bare string replacement.
5. Maintain a known-collision corpus (e.g., `tests/banned_vocab_negatives.txt`) listing words like スクリーン, スクリーンリーダー, クリーンアップ where each banned token appears inside a legitimate compound. Run lint against this corpus on every change; lint MUST NOT fire on those lines.
6. After every auto-fix run, re-run lint AND grep for the substituted phrase to confirm no in-word corruption.

This blocks F3 (corruption) and F10 (false positive) together. They are the same root cause — naive substring containment — and must be fixed in one stroke. The rule is: **detection and replacement use the SAME boundary-aware regex; never one for detection and another for replacement.**

### Phase 4.5 — MVP-boundary cross-check (between Phase 4 and Phase 5)

Before sealing, run a deterministic cross-document boundary check: for every line in `docs/requirements/**` that says "X is out of MVP scope" / "X はMVPの対象外" / "X はFR-NN第N項により扱わない", grep `docs/design/**` for any mention of X that is NOT inside a "do not implement" sentence. Each hit is a Critical finding that blocks sealing.

The check is symmetrical: for every term that the design implements, requirements must contain a positive declaration (FR or NFR row). Implementation without requirement is a Critical finding too.

This blocks F9. The check is purely textual (grep) and language-agnostic; install it as part of the doclint suite under `doclint --boundary-check`.

### Phase 4.6 — ADR-cross-decision check (blocks F11)

Before sealing, for every keyword that uniquely identifies a decision (e.g., "worker_threads", "別コンテナ", "export-worker", "salt保持期間", "WebSocket認可点"), grep ALL ADR files and count distinct decisions. If two or more ADRs reach contradicting conclusions on the same keyword, the older ADRs MUST either be retargeted in the same revision or marked Superseded. The acceptance of one ADR is not a license to ignore the others. The check is implemented as `doclint --adr-cross-check` and treats any unresolved contradiction as Critical.

Practical realization: maintain a `docs/_quality/adr-decision-keys.txt` file listing decision keywords; the check greps each keyword across `docs/design/adr/**` and asserts every hit reaches the same conclusion.

### Phase 4.7 — Rubric-freshness check (blocks F12)

Before sealing, for every list the rubric asserts (e.g., "the data section must define 18 entities X, Y, Z"), greps the actual document for each member and confirms the count matches. If the document has more members than the rubric expects, the rubric is the one that is wrong — bump its version in the same revision. This binds the rubric to the documents it judges, not to the version it was last frozen at.

### Phase 4.8 — Corpus-wide replacement audit (blocks F13)

Whenever a mechanical replacement is applied (banned vocab, term unification), an audit step runs grep across the ENTIRE corpus for both the replacement string and its known-corruption witnesses. For "クリーン → 整然と" the audit greps for `ス整然と`, `アク整然と`, `イン整然と`, etc. — any hit is evidence of corruption from a prior naive replace and is Critical. Cleanup fixes EVERY hit in one pass; per-file fixes are forbidden because they leave silent corruption in unedited files. This audit ships with the doclint as `doclint --corpus-corruption-audit`.

### Phase 3.5 — Post-fix re-review (MANDATORY, blocks F15)

After any consensus finding is fixed (or any special-category finding is accepted and applied), the author MUST re-invoke the same N=3 adversarial reviewers on the SAME files that were touched. Reason: a fix is itself new prose, and new prose can introduce new findings. The author cannot self-certify that their own edit closes the loop; an independent re-review must.

The re-review uses the SAME prompt template, the SAME rubric, and the SAME technical-validity special categories. Only when the re-review produces zero findings (rubric-listed AND special-category) for ALL edited files may the author advance to Phase 5.

If the re-review produces new findings, it has consumed a round: the counter increments, the findings are fixed, and the next re-review consumes the next round. Nothing is "folded into the current round" — that phrasing was the defect that let this loop run 13 rounds against a 3-round instruction (2026-07-26). A round is one reviewer invocation after an edit, and the counter never resets for any reason.

When the counter reaches the Phase 3 bound while findings are still open, Phase 3.5 does NOT get to keep firing. You stop, list the open findings inline in the report, and ask the user. Reaching the bound with unresolved findings is a legitimate terminal state; sealing is not the only allowed ending.

This blocks F15 (formal-only self-review = the failure pattern where the author reports "lint green" and considers the task done without independent confirmation).

### Phase 5 — Convergence and seal

The revision ends in one of exactly two ways, and both are legitimate: (a) **seal** — phase 3.5 reports zero findings on ALL files touched in this revision AND phase 4.5/4.6/4.7/4.8 all report green, so the document set is frozen at vX.Y; (b) **bound reached** — the 3-round budget is exhausted with findings still open, so you stop, list them inline, and hand the go/no-go to the user. Treating (a) as the only acceptable ending is what produces the runaway loop. Single-reviewer findings that did NOT hit the technical-validity escape hatch are recorded in `docs/_quality/IMPROVEMENT_BACKLOG.md` for the next revision, NOT applied immediately. The user is told the version is sealed and is asked before any further round.

**Forbidden in the seal report:**

- Reporting "lint green" alone as evidence of completion. Lint green is the floor, not the ceiling. The seal report MUST include the post-fix re-review results AND a narrative confirming that the author personally walked the touched sections for semantic correctness.
- Asserting "self-review done" without producing the SELF_REVIEW_LOG.md entry or commit `// self-review:` marker.
- Bouncing the responsibility back to the user ("please review and confirm") — the seal is the author's certification, not a request for further review.

This is the [[feedback_externalize_quality_standards]] pattern, hardened by [[feedback_independent_verification_required]] (author self-certifies AND independent re-review confirms).

## Mandatory checklist (run as TaskCreate items)

Create these tasks at the start of any design-doc work. Mark each completed only when its gate has fired green:

1. Phase 0 anchor verified (`pwd` matches user's stated path)
2. MECE decision table built with no "TBD" rows
3. lint_docs.py + STYLE_GUIDE.md kept in lockstep (changes to one accompanied by changes to the other in the same edit)
4. Lint reports `Critical 0 / High 0 / Medium 0 / Low 0` BEFORE any adversarial review is invoked
5. Adversarial review used N=3, K=2, max-rounds=3 — recorded in IMPROVEMENT_BACKLOG.md
6. Auto-fix substring guard rehearsed on at least one known-collision token (e.g., a kanji+katakana compound) before global application
7. Phase 5 seal documented with version bump

## What you do NOT do

- Do NOT invoke an adversarial reviewer before lint is green.
- Do NOT apply a global text substitution without a substring guard.
- Do NOT iterate past round 3 of adversarial review without the user's explicit go-ahead.
- Do NOT add a rule to STYLE_GUIDE without also adding it to lint_docs.py in the same change.
- Do NOT write design documents before Phase 0 anchor is confirmed.

## Verification

A pseudo-verification script is committed alongside this skill at `verification/run_self_test.sh`. It is invoked after the skill is installed to confirm that each gate fires on a synthetic violation. See that file for details. The skill is considered installed correctly only when all six gates fire on the synthetic inputs and refuse to advance.
