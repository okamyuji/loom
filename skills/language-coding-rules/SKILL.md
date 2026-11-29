---
name: language-coding-rules
description: "Per-language coding style, testing, patterns, hooks, and security rules for C++, C#, Dart/Flutter, Go, Java, Kotlin, Perl, PHP, Python, Rust, Swift, and TypeScript. Read the file for the language being touched; these override the cross-language defaults in rules/common."
---

# Language Coding Rules

Read only the files for the language you are working in. They extend `${CLAUDE_PLUGIN_ROOT}/rules/common/` and win on conflict, because language idiom beats a cross-language default (Go pointer receivers over "never mutate", for example).

Each language directory under `references/` holds up to five files:

- `coding-style.md` — formatting tools, idioms, error handling
- `testing.md` — framework, coverage tooling, test layout
- `patterns.md` — design patterns for the language
- `hooks.md` — PostToolUse formatter / linter / typechecker commands
- `security.md` — secret handling and scanning

Available: `cpp`, `csharp`, `dart`, `golang`, `java`, `kotlin`, `perl`, `php`, `python`, `rust`, `swift`, `typescript`. Web and frontend work is in the `loom:web-frontend-standards` skill instead.
