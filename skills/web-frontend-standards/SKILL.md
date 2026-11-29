---
name: web-frontend-standards
description: This user's frontend opinions for web work - Vite+ toolchain, design tokens, anti-template design bar, CWV budgets, CSP, and visual-regression-first testing. Use when writing or reviewing web frontend code, CSS, or React components in this user's projects.
---

# Web Frontend Standards

Non-obvious defaults for this user's web work. Read the reference file for the area you are touching — do not load all of them.

- **Toolchain gotcha**: React projects use Vite+ (viteplus.dev) via the `vp` CLI, never plain vite. Lint and format with oxlint / oxfmt, not ESLint / Prettier. A PreToolUse hook blocks plain-vite scaffolding. → `references/coding-style.md`
- **Design bar**: generic template UI is rejected. Pick a named style direction, define tokens deliberately, and hit at least four of the required qualities. Do not default to dark mode. → `references/design-quality.md`
- **Performance budgets**: LCP < 2.5s, INP < 200ms, CLS < 0.1; landing JS < 150kb gz. Animate only compositor-friendly properties. → `references/performance.md`
- **Testing order**: visual regression at 320/768/1024/1440 first, then a11y, perf, cross-browser. → `references/testing.md`
- **Security**: nonce-based CSP, no unsanitized HTML, the standard header set. → `references/security.md`
- **State and composition**: server / client / URL / form state kept separate; URL holds shareable state. → `references/patterns.md`
- **Hooks**: format → lint → typecheck → build, using the project's own tooling. → `references/hooks.md`
