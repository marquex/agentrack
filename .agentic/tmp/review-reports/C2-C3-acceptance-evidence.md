# C2/C3 acceptance review evidence

Scope: `.agentic/specs/library-vision-refactor-completion.md` §§3 C2–C3. All runtime checks use disposable temp tracker roots. No production code, tracker data, or commits changed.

## C2 — explicit issue and relationship semantics

| Criterion | Evidence |
|---|---|
| Status changes are ungated across parent/child/dependency state; no implicit changes to other histories or edges | `tests/core/c2-c3-completion-review.test.ts` (configured named statuses, closed parent, active edge); `tests/core/tracker/tracker-hierarchy.test.ts` (closing/reopening and child/parent independence); `tests/core/tracker/tracker-blockages.test.ts` (closed blocker and active/resolved edge preservation). |
| Batch relationship changes are atomic and cycle-checked | `tests/core/tracker/tracker-blockages.test.ts`: batch atomicity, cycle detection, no-side-effects assertions. Cross-process invalidating-edge race: `tests/core/tracker/tracker-process-concurrency.test.ts` (C1 evidence). |
| Explicit resolve/delete and resolved-edge behavior | `tests/core/tracker/tracker-blockages.test.ts`: resolve, idempotency, delete; `tests/core/c2-c3-completion-review.test.ts`: resolved reference blocks issue deletion until explicit unlink. |
| Delete rejects children, active/resolved dependency references and milestone triggers; explicit removal permits deletion | `tests/core/tracker/tracker-delete.test.ts`: child and dependency references; `tests/core/c2-c3-completion-review.test.ts`: resolved dependency and milestone trigger, reference-identifying errors, explicit edge/trigger removal. |
| Existing histories/resolved edges are not retroactively rewritten | `tests/core/tracker/tracker-blockages.test.ts` and `tests/core/c2-c3-completion-review.test.ts`: history and edge comparisons around status changes. |
| `next` absent; filtered-list alternative | `tests/core/public-api-boundary.test.ts`, `tests/core/c5-public-api-audit.test.ts`, `tests/cli/commands.test.ts`, `tests/e2e/next.test.ts`; list filter cases in `tests/core/tracker/tracker-next.test.ts`. |

## C3 — configuration and fresh data

| Criterion | Evidence |
|---|---|
| Unconfigured arbitrary nesting, missing parent, fresh init/reopen/write, IDs/history/attribution | `tests/core/c2-c3-completion-review.test.ts`; init shape/reopen cases in `tests/core/tracker-init.test.ts` and `tests/core/tracker/tracker-init.test.ts`. |
| Named depth bounds, missing levels, arbitrary unconfigured depth; same-depth moves and reject depth changes/cycles | `tests/core/level-config.test.ts`; `tests/core/tracker/tracker-levels.test.ts`; `tests/core/tracker/tracker-hierarchy.test.ts`. |
| Per-level categories, one unnamed-level config at all depths, same status names across levels, exact/category filters | `tests/core/tracker/tracker-levels.test.ts`, `tests/core/level-config.test.ts`, and the focused unnamed-level case in `tests/core/c2-c3-completion-review.test.ts`. |
| Invalid config and config changes incompatible with existing state | `tests/core/level-config.test.ts`; `tests/core/tracker/tracker-levels.test.ts`. |
| Invalid authoritative records fail safely; unknown future format is not accepted/modified | `tests/core/authoritative-validation.test.ts` (malformed records preserve bytes and unknown versions rejected); `tests/core/tracker-init.test.ts` (incomplete/invalid shape preserves data). |
| Fresh persisted relationships/users/events across broader reopen/write sequence | `tests/core/c2-c3-completion-review.test.ts`: fresh tracker round-trips users, IDs, authors, histories, parent/dependency relationships across reopening and a subsequent write. |

## Commands/results

- `cd packages/library && bun test tests/core/c2-c3-completion-review.test.ts` — **5 passed, 0 failed** after adding configured-status/active-edge coverage.
- `cd packages/library && bun test tests/core/c2-c3-completion-review.test.ts tests/core/tracker/tracker-blockages.test.ts tests/core/tracker/tracker-delete.test.ts tests/core/tracker/tracker-hierarchy.test.ts tests/core/tracker/tracker-levels.test.ts tests/core/level-config.test.ts tests/core/events-level.test.ts tests/cli/commands.test.ts tests/e2e/next.test.ts` — **159 passed, 0 failed**. Run before the additional test; the focused test was rerun afterward.
- `git diff --check -- tests/core/c2-c3-completion-review.test.ts` — passed.

No C2/C3 production defect found in this review. One focused-test attempt initially used invalid unnamed-level configuration and then asserted the wrong event field; corrected test now passes. No shared production edits were needed. A coordinator-added fresh-data round-trip case passed in a subsequent focused run (6 tests total). This does not constitute overall C1–C6 completion-gate approval.
