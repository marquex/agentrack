# R1 — P1 acceptance review: local transactions, locking, recovery (READ-ONLY)

You are reviewing already-implemented work for acceptance. This is a **review**: do NOT modify, create, or delete any repository files, tracker data, or tests. Do not commit. Report findings only.

## Read first

1. `/Users/javi/projects/agentrack/.agentic/library-vision-progress.md` (current state + known limitations)
2. `/Users/javi/projects/agentrack/.agentic/specs/local-storage-concurrency-and-sync.md` (§3 transaction/locking contract, §7 acceptance/failure tests)
3. `/Users/javi/projects/agentrack/.agentic/library-vision-contract-proposal.md` (locking/transaction/migration engineering contract — approved)

## File scope (review these; do not edit)

- `packages/library/src/core/transaction.ts`, `transaction-context.ts`, `transaction-lock.ts`, `tracker-transaction.ts`, `sync-lock.ts`, `sync-recovery.ts`, `sync-status.ts`, `file-io.ts`, `events.ts`, `authoritative-validation.ts`, `tracker-init.ts`
- `packages/library/tests/core/transaction*.test.ts`, `transaction-crash.test.ts`, `transaction-crash-fixture.ts`, `transaction-process-kill.test.ts`, `sync-lock.test.ts`, `sync-recovery.test.ts`, `sync-status.test.ts`, `file-io.test.ts`, `tests/core/events/`, `tests/core/authoritative-validation.test.ts`, `tests/core/tracker-init.test.ts`, and `packages/library/tests/integration/` (multiprocess tests)
- Any P1-related docs sections in `docs/markdown/storing-issues-in-git.md`

## Checks (report each as PASS / FAIL / PARTIAL / NOT-TESTED with evidence file:line or command output)

Against spec §3 and the contract proposal:

1. Fail-closed reads: unreadable/malformed event files never get replaced by empty history; missing vs parse vs I/O errors are distinguished. Verify the old `events.ts` catch-all→empty-array behavior is gone.
2. Lock identity: canonical real path of the tracker worktree; same lock for reads, writes, recovery, and explicit pull/push; initialization handled separately before the worktree exists.
3. Lock artifacts (lock, journal, staging, backups, sync observations) live outside the tracked worktree and outside `git add -A` scope, on the same local filesystem; deterministic location, fail closed if unavailable, no uncoordinated fallback.
4. Lock semantics: atomic acquisition, bounded wait/timeout, owner diagnostics (op, path, hostname, PID, timestamp, random token), release-only-own-lock, no time-based stale-lock breaking, documented manual stale-lock procedure.
5. Transaction protocol: snapshot validate → stage durable old/new copies + versioned manifest → durable commit decision → apply via same-filesystem atomic replace → verify → only then return success. Before commit decision recovery restores old state; after it, roll-forward only. Recovery idempotent; unprovable recovery returns structured error and preserves evidence.
6. Crash/fault tests exist and actually kill processes at each journal phase (not just promises); restart-and-recover idempotency is tested; malformed history, write/rename/flush failures, stale/live locks, permission errors, temp-file collisions covered.
7. Real multiprocess tests (separate OS processes) for concurrent creates/comments/updates/relationship changes: every acknowledged event exactly once, indexes match authoritative data, concurrent incompatible transactions: at most one succeeds.
8. Explicit pull/push acquire the same lock and recover first, with unchanged external Git semantics (compare `worktree.ts` behavior vs the two-clone characterization).
9. Unsupported cases documented (network filesystems, external Git operations, power loss, the documented init rename race) in docs/progress and not overclaimed in code comments/docs.
10. Ordinary library API calls perform no network operations (no hidden pull/push).

## Commands to run (disposable fixtures only; never touch `.agentrack/`)

```
cd packages/library && bun test tests/core/transaction.test.ts tests/core/transaction-crash.test.ts tests/core/transaction-process-kill.test.ts tests/core/sync-lock.test.ts tests/core/sync-recovery.test.ts tests/core/sync-status.test.ts tests/core/file-io.test.ts tests/core/authoritative-validation.test.ts tests/core/tracker-init.test.ts
bun test tests/integration/ 2>/dev/null || bun test tests/integration
```
Also run `bun run typecheck`. Record exact pass/fail/skip counts.

## Output

Write your findings to `/Users/javi/projects/agentrack/.agentic/tmp/review-reports/R1-p1-concurrency-recovery.md` with: summary verdict, per-check results with evidence, list of spec deviations (each with file:line and which spec line it violates), test commands + counts, and open questions for the coordinator. Nothing in your report should claim acceptance on behalf of the owner.
