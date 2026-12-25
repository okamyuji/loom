# Verification

Self-verification is default behavior, not something to instruct. Do not add re-verification steps, double-check passes, "confirm once more at the end", or verifier subagents to prompts, skills, or plans just to be safe — that spends tokens on work already done inline, and over-verification is the failure mode, not under-verification.

Verify each piece where it is produced. A separate end-of-task verification pass is justified only when being wrong is expensive and irreversible — a release, a destructive migration, an auth or payments change — and when taken, say why in one line.

Scope: this overrides any skill asking for a routine final verification step (e.g. `superpowers:verification-before-completion`). Exception: a repository's own `verify` skill (`.claude/skills/verify`) runs once before the pull request for a change to what the app does (user directive, 2026-12-26). It does not touch code review (`rules/common/review.md`) or the evidence requirements in the report shape of `skills/anchor-driven-execution/SKILL.md` — an unobserved claim is checked before the report, or asked about during the task; it never reaches the final report unchecked.
