# Document Review Convergence Protocol

> Required reading whenever a Claude session creates or revises a set of design documents (requirements, design, ADR, implementation guide).
> Companion to the `loom:design-document-quality-gate` skill — this file is the rule, the skill is the procedure.

## Why this rule exists

Past sessions wasted significant token budget on a review-loop that never converged. The diagnosed root causes are:

1. **SSOT split** between human-readable style guide and machine-executable lint script.
2. **Unbounded reviewer iteration** — each round produced new findings that re-triggered the loop.
3. **Auto-replacements that corrupted longer compound words** (e.g., `クリーン → 整然とした` rewrote スクリーン).

This rule binds Claude to a protocol that prevents all three.

## Binding rules

### R1. SSOT is the doclint artifact, not the prose guide

For every rule class that can be expressed as a regex (banned vocabulary, term unification, boundary spacing, forbidden markdown patterns), the **doclint artifact is the source of truth**. The human-readable style guide is a rendering of it. A rule added to one MUST be added to the other in the same edit.

The doclint artifact is implemented in whatever language fits the project. There is NO language-based exclusion filter — Go, C/C++, Rust, TypeScript, JavaScript, Ruby/Rails, Dart/Flutter, Terraform/HCL, Docker, Python, Swift, Kotlin repos all install a doclint. Common shapes:

- TypeScript / JavaScript: `tools/doclint.mjs`
- Go: `cmd/doclint/main.go`
- C / C++: `tools/doclint.sh` (POSIX shell + `grep -E`)
- Rust: `cargo run --bin doclint`
- Ruby / Rails: `rake doc:lint`
- Dart / Flutter: `dart run tool/doclint.dart`
- Terraform / HCL: `tools/doclint.sh` invoked before `terraform plan`
- Docker-first repo: `tools/doclint.sh` baked into the build image
- Python: `tools/doclint.py`
- Swift: `Scripts/doclint.swift`
- Kotlin: `tools/doclint.kts`

Whatever language you pick, the contract is identical: it prints `Critical/High/Medium/Low` counts and per-finding lines, and its rule tables can be grep'd as plain text.

A session that adds a row to `STYLE_GUIDE.md` without simultaneously adding the equivalent regex to the doclint artifact is in violation.

### R2. Lint precedes review

Adversarial reviewers (agents) are NOT invoked until the doclint artifact reports `Critical 0 / High 0 / Medium 0 / Low 0`. Reviewers are explicitly told the doclint-covered checks are out of scope for them, so their attention goes to structural issues doclint cannot catch.

### R3. K-of-N consensus, bounded, with a technical-validity escape hatch

Adversarial review uses a fixed shape:

- N = 3 parallel agents, independent prompts, no shared context.
- K = 2 (majority). A rubric-listed finding is acted on only when ≥K agents report it.
- **Escape hatch:** a SINGLE-reviewer Critical from the technical-validity special categories (data integrity collapse, security collapse, service-down risk, MVP-boundary cross collision, decisive document-to-document contradiction, contract-vs-implementation mismatch) is acted on immediately, regardless of K. The rubric is a floor, not a ceiling — never let "not in the rubric" silence a real bug. When the escape hatch is used, the rubric is amended in the same round.
- Other singleton findings go to `IMPROVEMENT_BACKLOG.md` as candidates for the next revision, not acted on immediately.
- Maximum 3 rounds total. After round 3, stop and ask the user before any further work.

### R3b. MVP-boundary cross-check before seal

Before sealing a document set, a deterministic grep-based cross-check runs: every "X is out of MVP scope" statement in requirements must have NO positive implementation mention in design (other than "do not implement"). Symmetrically, every term implemented in design must have a positive requirement declaration. Boundary collisions are Critical and block seal.

### R3c. ADR-cross-decision check before seal

For every decision keyword (e.g., "worker_threads", "別コンテナ", "salt保持期間", "認可点数"), grep the entire ADR directory and assert every ADR reaches the same conclusion. A contradiction between two Accepted ADRs is Critical. The remediation is to either retarget the older ADR's text in the same revision, or to mark it Superseded with a forward pointer.

### R3d. Rubric-freshness check before seal

For every list the rubric asserts (data entities, ADR count, section count, etc.), grep the documents being judged and confirm the count matches. If the documents have grown, the rubric is wrong — bump its version in the same revision. The rubric never silences correct new content.

### R3e. Corpus-wide replacement audit after mechanical replacement

Whenever a mechanical text replacement is applied, audit the entire corpus for both the replacement string and its known-corruption witnesses. Per-file cleanup is forbidden; cleanup runs corpus-wide in one pass. A single residual corruption hit in any file blocks seal.

### R4. Author self-review is mandatory and substantive

Lint green is necessary but not sufficient. After every non-trivial edit, the author runs a 10-item self-review checklist (boundary spaces in their own new prose, cross-reference targets opened and confirmed, term canonical forms used, decision contradictions checked against existing ADRs, state machine reachability verified, invariants preserved against TTL/purge, contract-vs-implementation propagation done, substring corruption swept, MVP boundary respected, rubric freshness updated). The check is recorded in `docs/_quality/SELF_REVIEW_LOG.md` or a commit `// self-review:` marker. Skipping this and reporting "lint green = done" is a process violation.

### R5. Post-fix re-review is mandatory

After any consensus or special-category finding is fixed, the same 3 reviewers run again on the touched files. A fix is new prose and can introduce new findings. Only when the post-fix re-review reports zero findings on all touched files may the author advance to seal.

### R6. Forbidden report patterns

The author MUST NOT close a revision by reporting:
- "lint green" as the sole evidence of completion
- "self-review done" without producing the SELF_REVIEW_LOG entry or commit marker
- "please confirm" passing review responsibility back to the user

The seal is the author's certification. If the author cannot certify the 10-item checklist and the post-fix re-review independently, the revision is not done.

### R7. Substring-safe auto-replace

A mechanical text replacement must prove it cannot match inside a longer compound BEFORE it is applied. Acceptable approaches:

- Negative lookbehind / lookahead that explicitly excludes the known compounds.
- An allow-list of phrases to replace, not a global s///.
- A pre-run smoke test on a known-collision corpus (at minimum: scan for the replacement substring inside common compound words).

After every auto-fix pass, re-run lint AND grep for the substituted phrase to confirm no in-word corruption.

### R8. Working-directory anchor before first write

Before any file is written, print the working directory (`pwd`) and visually confirm it matches the path the user stated. If it does not, stop and ask. This costs one Bash call and prevents misdirected output.

### R9. Decision freeze before authoring

Every choice the documents must reach (database, auth, CI gates, library versions, etc.) is collected in a MECE table BEFORE authoring begins. No row may read "TBD" or "default". A decision is either resolved with cited reason or it is removed from scope. See [[feedback_mece_decision_freeze]].

## Convergence checklist

A session is allowed to close the document-review phase only when ALL of the following are true:

- [ ] Lint reports `0/0/0/0`.
- [ ] Last adversarial round produced zero K-of-N consensus findings, OR round 3 has been reached.
- [ ] `IMPROVEMENT_BACKLOG.md` records every singleton finding and every rule-revision candidate.
- [ ] `STYLE_GUIDE.md` and the doclint artifact are in lockstep (every term-unification row in the guide has a regex in the script, and vice versa).
- [ ] Document version is bumped and noted in the change history.

If any box is unchecked, the session is not done.

## Anti-patterns (do not do)

| Anti-pattern | Why it's banned |
|---|---|
| Run an adversarial reviewer to "find more issues" before lint is green | Reviewers waste tokens rediscovering lint hits (F5) |
| Apply a global `sed -i` for term unification | Will corrupt compound words (F3) |
| Add a row to STYLE_GUIDE.md alone | Creates SSOT split (F1) |
| Iterate adversarial review beyond round 3 without user approval | Unbounded loop (F2) |
| Start writing files without confirming `pwd` matches the stated path | F4 |

## When this rule yields to the user

User instructions always override. If the user explicitly says "skip the lint, just review", do that — but tell them once that R2 is being overridden so they can confirm the trade-off.
