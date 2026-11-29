---
name: central-workflow-release
description: Use when modifying okamyuji/reusable-workflows (the central CI repo that all okamyuji repos call at @v1) - enforces the tag-repoint release procedure so fixes actually propagate and breaking changes migrate callers safely.
---

# Central Workflow Release

Callers reference `@v1` (a moving major tag), never `@main`. A fix that is merged but not tag-repointed propagates to NOBODY — the repoint IS the release.

## Non-breaking change (bugfix, new optional input, doc)

```bash
cd ~/devs/github/reusable-workflows
# 1. branch + PR + CI green + merge (never commit workflow changes straight to main)
# 2. release:
git switch main && git pull
git tag -f v1 && git push -f origin v1
# 3. verify tag == main:
git ls-remote origin main v1   # both SHAs must match
```

Caveats:

- After a repoint, re-run a failing caller with `gh run rerun <id>` (all jobs): it re-resolves `@v1` (observed 2026-11-21). `--failed` (failed jobs only) may keep the original SHA.
- README call examples must be updated in the same PR when inputs change.
- Run `sh tools/check-drift.sh ~/devs` after release (the directory argument is required); it must exit 0. Known-allowed exceptions live in `tools/ci-skip-list.tsv` (same repo, TSV: type / `owner/repo[/path-in-repo]` exact match / reason) and are reported as `skipped (allowed): N`.

## Breaking change (removing/renaming an input, changing job names)

1. Create `v2` as a NEW tag; leave `v1` untouched.
2. Migrate callers in batches (PR per repo, green-verified), then retire v1 only when zero callers reference it (`grep -r "reusable-workflows/.github/workflows/.*@v1"` across ~/devs).
3. Job-name changes alter required-check names — flag branch-protection updates in each caller PR body.

## Design boundaries

- 100% commonization is a non-goal: repo-specific needs (extra service containers, E2E, deploy) stay as caller-side jobs.
- New inputs must default to the previous behavior (that is what keeps the change non-breaking).
- `security-scan.yml` callers need only `contents: read`: PR events run the gitleaks CLI without a token, and gitleaks-action (push only) writes to PRs solely on `pull_request`. Do not add `pull-requests: write` back to caller examples.
- The failing runs of `notification-routing-test` on branch `test/notification-routing` are intentional (user's email-routing test). Do not fix or delete.
