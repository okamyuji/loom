---
name: fable-advisor-development
description: Use when the user's request contains 「Fableを使って」「Fableで」"use Fable" "with Fable", or explicitly asks for the Anthropic advisor-tool style development process on an engineering task, in any human language and any project stack.
---

# Fable Advisor Development

Local re-creation of Anthropic's advisor tool pattern (platform.claude.com: agents-and-tools/tool-use/advisor-tool): a high-intelligence **advisor** produces plans and course corrections; **executors** do the mechanical work. Here the advisor role is the main session model (whatever it is — model-version independent), and executors are subagents launched via the Agent tool.

## Roles

| Role | Who | Does | Never does |
|---|---|---|---|
| Advisor | main session | phase plans, course corrections, risk calls, conflict arbitration | bulk mechanical edits it could delegate |
| Executor | subagents (`sonnet` by default, `haiku` for mechanical edits; inherit model only when the task needs judgment) | file sweeps, boilerplate, test runs, doc drafting per spec | approach decisions, scope changes |

## Phase pipeline (in order, none skipped)

| # | Phase | Deliverable |
|---|---|---|
| P1 | 調査 (investigation) | facts observed: repo/docs/environment, 事実/仮定/不明 triage |
| P2 | 分析 (analysis) | problem structure, constraints, options compared |
| P3 | 要求定義 (requirements analysis) | user goals, success criteria, out-of-scope list |
| P4 | 要件定義 (requirements specification) | testable functional/non-functional requirements |
| P5 | 設計 (design) | architecture, interfaces, data flow, ADR-worthy decisions |
| P6 | 実装 (implementation) | code + runnable verification per P4 criteria |

Each phase ends with an **advisory gate**: the advisor writes an advisory block (template below) before the next phase starts.

**Scaling:** for tasks completable in under ~30 minutes, compress P1–P5 into ONE pre-implementation advisory that still covers all five headings in one line each. The two mandatory advisories (below) always fire. For larger tasks, P3–P5 deliverables become files — then loom:design-document-quality-gate applies to them (REQUIRED SUB-SKILL).

## Advisory rules (from the advisor-tool doc)

1. **Minimum two advisories per task:** one BEFORE committing to an approach, one BEFORE declaring done.
2. **Hard rule:** the first state-changing action (file write/edit, state-changing bash) must be preceded by an advisory. Read-only orientation (ls, cat, grep, find) is exempt. This is a checkpoint, not a difficulty judgment — it applies to one-line edits too.
3. **Keep advisories capped:** ≤300 words each (the doc's `max_tokens: 2048` spirit). Cost cap: 1 per phase gate + course corrections; ~10 per task total (`max_uses` spirit). Hitting the cap does not stop the task — continue without further advisories.
4. **Advice weight:** executors follow the advisory unless a step fails empirically or primary-source evidence contradicts a specific claim. On conflict, do NOT silently switch — run one reconcile advisory: 「観測はX、助言はY、どの制約が決め手か」.
5. **Resilience:** an executor failure never aborts the task; the advisor issues a course-correction advisory and re-dispatches (aligns with two-tries-then-pivot — the pivot report IS a course-correction advisory).
6. **Persist advice verbatim:** append every advisory to `ADVISOR_LOG.md` in the working directory (round-trip rule). Executor subagent prompts must quote the current advisory.

## Advisory block template (Japanese output)

```text
### ADVISORY #n — <phase> (YYYY-MM-DD)
状況判断: <1-2行>
計画/軌道修正: <番号付き手順、最大5項目>
リスク: <上位1-2件と対策>
次アクション: <実行者と1手目>
```

## Red flags — STOP, you are about to violate the pattern

- "Simple task, I'll just implement" → Rule 2 applies to one-line edits.
- "The phases are implicit in my head" → gates produce written advisories, not thoughts.
- "Executor output looks fine, ship it" → the done-declaration advisory has not run.
- "The advice seems wrong, I'll do it my way" → reconcile advisory first (Rule 4).

## Layering

Runs on top of loom:anchor-driven-execution and seven-* rules: overlapping checks run once at the stricter level (the Phase 0 anchor and the first advisory may be one combined block). Documents produced in P3–P5 route through loom:design-document-quality-gate.
