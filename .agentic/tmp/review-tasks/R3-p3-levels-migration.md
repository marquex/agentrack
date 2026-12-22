# R3 — P3 acceptance review: levels, statuses, configuration, migration (READ-ONLY + temp-fixture demonstrations)

You are reviewing already-implemented work for acceptance. Do NOT modify, create, or delete any repository files, tracker data, or tests. Do not commit. You MAY create scratch fixtures only under a unique `$(mktemp -d)` directory to demonstrate migration behavior. Report findings only.

## Read first

1. `/Users/javi/projects/agentrack/.agentic/library-vision-progress.md` (P3 status + migration review note reference)
2. `/Users/javi/projects/agentrack/.agentic/specs/library-vision-and-model.md` (§2 levels, §3 statuses, §9 migration/acceptance)
3. `/Users/javi/projects/agentrack/.agentic/library-vision-contract-proposal.md` (Migration and invalid data section)
4. `/Users/javi/projects/agentrack/.agentic/migration-p3-review-note.md` (prior review findings — verify each item is addressed)
5. Approved default: writes blocked when invalid authoritative records are found; reads/export remain available; explicit repair required.

## File scope (review; do not edit)

- `packages/library/src/core/level-config.ts`, `migration.ts`, `migration-preflight.ts`, `branch-config.ts`, `types/config.ts`, `authoritative-validation.ts`
- CLI config/migration commands (`packages/library/src/cli/commands/`)
- Tests: `tests/core/level-config.test.ts`, `migration.test.ts`, `migration-preflight.test.ts`, `events-level.test.ts`, `branch-config.test.ts`, relevant CLI tests
- Related docs: `docs/markdown/` sections on configuration/migration

## Checks (each as PASS / FAIL / PARTIAL / NOT-TESTED with evidence)

Levels (spec §2):

1. Stored integer level on issues; root level 0; child = parent.level+1; creation validates supplied level against parent; reparenting preserves level (reject depth-changing moves per approved decision); cycle + missing-parent rejection; descendants unmodified by reparenting.
2. Unconfigured nesting: every level valid, uncapped; documented practical limits return errors rather than truncating.
3. `nestingLevels` config: defines allowed depths and labels; validation of non-empty unique names; empty array invalid; config changes validated against existing issues; renaming allowed when count unchanged.
4. Depth-changing subtree move: rejected (explicit migration operation may exist — if it exists, it must be previewable and validated; report which).

Statuses (spec §3):

5. `levelStatuses` per level; absent config → existing default spellings (`pending: ["idea"]`, `ready: ["todo","in-progress","done"]`, `closed: ["closed"]`) at every level; `in_progress` only when explicitly configured (never substituted on migration).
6. `nestingLevels` present → `levelStatuses` length must match; absent → exactly one entry applying to all levels.
7. Validation: ≥1 pending and ≥1 closed per level; ready may be empty; names non-empty and unique within a level; same name at different levels OK; consumers resolve status via the issue's own level (check index classification/filters handle same-name-at-different-levels).
8. New issue defaults to first pending status unless valid status supplied; updates allow any configured status for that level, no ordering/transition semantics.
9. Filters distinguish exact `status` from `statusCategory` (`pending|ready|closed`); `closed`/`open` not overloaded as both status and category.
10. Config change removing/recategorizing an in-use status rejected until explicit validated migration.

Migration (spec §9 + contract):

11. Versioned explicit migration with dry run; validation failure → no changes; actionable diagnostics for missing parents, cycles, invalid statuses, ambiguous data; never silently discards records.
12. Preserves issue IDs, original events, comments, dependency history, users, attribution, status spellings; derives levels from parent chains; nothing retroactively closed/promoted/resolved.
13. Backup: uniquely named local snapshot with manifest + integrity checks, outside tracked worktree; no Git commit/push backup without approval; restore is explicit with post-backup-write warning; recommend separate-copy restoration.
14. Migration staged as one journaled transaction; retry/recovery detects existing migration state, idempotent; interruption at journal phases demonstrably recoverable (check test coverage; note if restart-at-phase is only partially tested).
15. Unknown future format versions are not modified; version marker tracked.
16. Invalid-record policy: all writes blocked until explicit repair; reads/export available with diagnostics (verify implemented as approved).
17. CLI: configuration and migration operations work with machine-readable output and translate `AgentrackError` correctly.

## Demonstrations to run (temp fixtures)

Using `bun test` filtered migration tests plus, if coverage is thin, manual scripts in `$(mktemp -d)`:
- dry run → apply → verify preservation;
- failure case → original data unchanged;
- interrupted migration (kill mid-journal if tooling permits, else simulate via existing crash tests) → rerun → idempotent completion.

## Commands

```
cd packages/library && bun test tests/core/level-config.test.ts tests/core/migration.test.ts tests/core/migration-preflight.test.ts tests/core/events-level.test.ts tests/core/branch-config.test.ts
bun run typecheck
```

## Output

Write findings to `/Users/javi/projects/agentrack/.agentic/tmp/review-reports/R3-p3-levels-migration.md`: summary verdict, per-check results with evidence, spec deviations (file:line + spec line), demonstration transcripts (paths + outcomes), commands + counts, open questions.
