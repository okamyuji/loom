---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
---
# TypeScript/JavaScript Hooks

## PostToolUse Hooks

Configure in `~/.claude/settings.json`:

- **oxfmt**: Auto-format JS/TS files after edit (`vp fmt` on Vite+ projects). Use Prettier only in an existing project that already uses it
- **TypeScript check**: Run `tsc` after editing `.ts`/`.tsx` files
- **console.log warning**: Warn about `console.log` in edited files

## Stop Hooks

- **console.log audit**: Check all modified files for `console.log` before session ends
