---
name: new-project-ci
description: "Creating a new project or repository (git init, gh repo create, scaffolding Go/Rails/TypeScript/React) — wires it to okamyuji/reusable-workflows@v1 so gitleaks and language CI exist from the first commit."
---

# New Project CI Wiring

Every new repo gets its CI from the central `okamyuji/reusable-workflows@v1` (public). Never copy workflow bodies into the new repo — write a thin caller only. Drift is caught later by `~/devs/github/reusable-workflows/tools/check-drift.sh`, but the goal is zero retrofit.

## Procedure

1. Detect the stack from files present (or about to be scaffolded): `go.mod` → Go, `Gemfile` → Ruby/Rails, `package.json` → Node/TS/React.
2. Create `.github/workflows/ci.yml` from the matching template below BEFORE the first push (include it in the initial commit).
3. React apps are scaffolded with `vp create` (Vite+), never plain vite (enforced by PreToolUse hook). Every new JS/TS project, React or not, lints with oxlint and formats with oxfmt; never add ESLint, Prettier or typescript-eslint (`block-eslint-prettier.js` blocks the plain `npm|pnpm|yarn|bun add|install|i <package>` form and `eslint --init` in any project; package manager options before the verb, such as `pnpm --filter web add`, are not read). Vite+ projects call them through `vp`: set `"lint": "vp lint"`, `"fmt": "vp fmt"`, `"check": "vp check"` in package.json, because the scaffold leaves out `fmt` and `check`. A project that does not use Vite+ (a Node CLI or library) adds `oxlint` and `oxfmt` as devDependencies with `"lint": "oxlint"` and `"fmt": "oxfmt"`.
4. After the first push, confirm the run: `gh run list --limit 1` should show success.

## Templates

Common trigger header for all stacks:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
```

Security scan (append to EVERY stack; it needs only the read-only token — PR events use the gitleaks CLI and push events never write to PRs):

```yaml
  security:
    uses: okamyuji/reusable-workflows/.github/workflows/security-scan.yml@v1
```

Go (`jobs:` entry; version resolves from go.mod):

```yaml
  ci:
    uses: okamyuji/reusable-workflows/.github/workflows/go-ci.yml@v1
```

Rails (set `with-mysql: true` and a matching `test-command` when the app uses MySQL; DB password must come from env `DB_PASSWORD`, the service container runs with an empty root password and `DB_HOST=127.0.0.1`):

```yaml
  ci:
    uses: okamyuji/reusable-workflows/.github/workflows/rails-ci.yml@v1
    with:
      with-mysql: true
      test-command: "RAILS_ENV=test DB_PASSWORD= bin/rails db:setup test"
```

Node / TypeScript / React (pnpm vs npm auto-detected from lockfile; commands run via `--if-present`, so define `lint` / `typecheck` / `test` scripts in package.json; use `node-version: "24"` for vite+ projects — npm 10 chokes on the vitest alias dist-tag):

```yaml
  ci:
    uses: okamyuji/reusable-workflows/.github/workflows/node-ci.yml@v1
    with:
      node-version: "24"
```

## Rules

- Repo-specific needs (service containers beyond MySQL, E2E, deploy) stay as extra jobs in the caller — do not fork or inline the reusable bodies.
- Reference `@v1` only, never `@main`.
- If a template input is missing for a real need, add the input to the central repo (PR + re-point v1 per its README tag policy) instead of inlining.
- Full call examples and the tag policy live in https://github.com/okamyuji/reusable-workflows README.
