# Engineering Defaults

Return new values rather than mutating in place, unless the language idiom says otherwise (Go pointer receivers, Rust `&mut`, in-place numeric kernels).

Prefer many small cohesive files (200-400 lines; 800 means a split is overdue), organized by feature, not by file type. Watch for deep nesting an early return would fix, magic numbers that deserve a name, and functions past ~50 lines.

Handle errors explicitly; never swallow them. Validate at system boundaries only — user input, API responses, file content — and fail fast with a message saying what was wrong.

Before writing something new, look for what exists: `gh search repos` / `gh search code`, then Context7 or the vendor docs for the version in use, then web search. Check the package registry before hand-rolling a utility.

Dependency age: a dependency version (crate, npm, gem, Go module, PyPI) may be adopted once it has been public for 3 days; do not impose a longer cooldown of your own (user directive, 2026-11-14, all ecosystems). For an urgent Cargo security fix, run `CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE=allow cargo update -p <crate>`.

Tests: write the test first for features and bug fixes. Production and shipped code needs 80% coverage across unit, integration, and E2E on critical flows; exploratory work needs one runnable check per piece of non-trivial logic. Arrange-Act-Assert, named for the behavior (`returns empty array when no markets match query`). When a test fails, suspect the implementation first, then isolation and mocks.

Blast radius: when a change touches code that other callers use, grep the callers first. Done includes one executed check per caller path — a test that goes through that caller, or a direct call whose output you quote. A caller path without that check is named as unchecked in the report.

Unit-test quality gates for modified logic code (user directive, 2026-08-01, all projects): (1) coverage ≥ 80%, (2) ALL mutants on the changed lines KILLED, (3) CRAP ≤ 15 per modified function, (4) happy path, error paths, boundary values and edge cases covered, (5) E2E tests for every primary user flow touched. Not for pure config/CSS/template changes. These gates override ponytail's one-runnable-check minimalism.

Security before any commit: no hardcoded secrets, input validated, queries parameterized, HTML sanitized, CSRF on state-changing forms, authz verified, rate limits on public endpoints, errors that do not leak internals. Secrets come from env vars or a secret manager, checked at startup, rotated the moment they may have leaked. On finding a security issue: fix it before continuing, rotate what was exposed, then sweep for the same shape elsewhere. Before `git push` of code changes, launch the `loom:security-reviewer` subagent (fresh context) on the push range, with `対象: <absolute repo path>` as the first line of its prompt (the only line the gate reads), and fix CRITICAL/HIGH first; `scripts/hooks/security-review-gate.js` enforces it (user directive, 2026-09-25). Append `# security-ok` only when the user explicitly says to skip it.

Test and example values must not look like secrets: GitGuardian scans every commit of a PR, so a dummy fixed later still fails (user directive, 2026-10-05). Generate them at runtime (`SecureRandom.hex`, `crypto.randomBytes`) or use plain words such as `not-a-real-key`. Integrity pins (a checksum of a downloaded artifact, a commit SHA pinning an action) stay literal (user directive, 2026-10-08). `gitleaks-push-gate.js` blocks a push of such commits. Never add entries to `.gitleaksignore` or similar allowlists without the user's explicit go-ahead.

Git: conventional commits (`feat|fix|refactor|docs|test|chore|perf|ci: <description>`). Run `git [-C <absolute path>] commit|push ...` as its own Bash call (no `cd`, `&&`, `;`, or heredoc); the gates block anything else. When the message needs a newline or one of `` < > $ ` \ ; & | ``, write it to a file with the Write tool and pass `git commit -F <absolute path>`. For a PR, read the whole branch (`git diff <base>...HEAD` plus the commit history) and include a test plan. Push a new branch with `-u`. `docs/superpowers/` (specs and plans) is git-ignored intermediate output: create the files, never commit them, even when the brainstorming or writing-plans skill says to commit the design doc (user directive, 2026-08-31).

Before any `git commit` or `git push`, run the `ponytail:ponytail-review` skill on the diff (user directive, 2026-08-31, all projects); `ponytail-review-gate.js` enforces it.
Suppressions are forbidden (user directive, 2026-12-10, all projects): never write a comment or annotation that silences a warning, an error or a mutant (`eslint-disable`, `oxlint-disable`, `Stryker disable`, `@ts-ignore`, `@ts-expect-error`, `v8 ignore`, `# noqa`, `#[allow(...)]`, `nolint`, `@SuppressWarnings`, and the like). Rewrite the code that triggers it: a loop that must await in order becomes recursion, independent awaits become `Promise.all`, an equivalent mutant is removed by changing the code shape, a surviving mutant gets a test.
