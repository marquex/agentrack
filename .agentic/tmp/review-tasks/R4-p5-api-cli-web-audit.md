# R4 — P5 acceptance review: public API errors, CLI/server/web consumers (READ-ONLY)

You are reviewing already-implemented work for acceptance. Do NOT modify, create, or delete any repository files, tracker data, or tests. Do not commit. Do not run browser E2E (already run: 177 passed). You may run library/webapp unit tests and typecheck. Report findings only.

## Read first

1. `/Users/javi/projects/agentrack/.agentic/library-vision-progress.md` (P5 status)
2. `/Users/javi/projects/agentrack/.agentic/specs/library-vision-and-model.md` (§6 Public API and consumers, §7 web app, §8 attribution/history)
3. `/Users/javi/projects/agentrack/.agentic/specs/local-storage-concurrency-and-sync.md` (§5 freshness)
4. `/Users/javi/projects/agentrack/.agentic/library-vision-contract-proposal.md` (Public results and consumers section)

## File scope (review; do not edit)

- Library public surface: `packages/library/src/index.ts`, `public-errors.ts`, `errors.ts`, `types/api.ts`, `tracker.ts` (public method signatures), `worktree.ts`, `sync-status.ts`
- CLI: all of `packages/library/src/cli/` (runner, output, every command)
- Web server: `packages/webapp/server/` (all routes, error handler, types)
- Web frontend: sync/freshness presentation (`use-sync.ts`, `Header.tsx`), error handling components, init/local-only guidance, auth UI
- Tests: `tests/core/public-api-boundary.test.ts`, `public-errors.test.ts`, CLI tests, webapp server tests

## Checks (each as PASS / FAIL / PARTIAL / NOT-TESTED with evidence file:line)

1. **Every public export** that can fail operationally returns `AgentrackError` (not throws): enumerate ALL public exports from `src/index.ts` and classify each (returns error / throws / N/A). Constructors do no I/O. Unexpected exceptions translated at boundaries with sanitized diagnostics. List any export deviating.
2. Array reads return `T[] | AgentrackError`; init and sync exports use agreed shapes; sync distinguishes local commit from confirmed publication; no-remote ≠ successful push.
3. CLI: every command translates returned `AgentrackError` to consistent JSON + non-zero exit; success output machine-readable; no command bypasses the library API.
4. Web server: every route translates errors to meaningful HTTP responses; the server uses only the library API (no direct tracker-file mutation); no hidden network calls outside explicit pull/push routes.
5. Freshness/sync UI: evidence-based only — remote configured or not, last observed successful/failed pull, last observed successful/failed push, locally evidenced unpushed/dirty state; unknown stays unknown; a past successful pull is not presented as current; failures do not erase last successful observation; stale/unknown state visibly surfaced. Verify observations persist locally (outside tracked worktree) and no hidden pulls/pushes occur on page load or ordinary operations.
6. Strict-auth UI behavior and local-only initialization guidance present and accurate (progress file flags these for checking).
7. `next` absent from API/CLI/web; no agent runner required for any flow; docs/help do not reference it as current.
8. Full manual flow exists without an agent process: initialize/open, list/filter/inspect/create/edit issues, hierarchy navigation, dependencies add/resolve/remove, roadmaps/milestones, remaining-work graph, sync state display (verify routes+components exist and are wired; E2E coverage already passed — map which spec flow items the 177 e2e tests cover, flag gaps).
9. Sanitization: errors/logs do not leak credentials, tokens, session URIs, or absolute user paths with sensitive info (spot-check error translation code).

## Commands

```
cd packages/library && bun test tests/core/public-api-boundary.test.ts tests/core/public-errors.test.ts tests/cli && bun run typecheck
bun --filter ./packages/webapp build
```
Plus webapp server/unit tests if a script exists (check `packages/webapp/package.json`). Record counts. Do NOT run `test:e2e`.

## Output

Write findings to `/Users/javi/projects/agentrack/.agentic/tmp/review-reports/R4-p5-api-cli-web-audit.md`: summary verdict, the complete public-export classification table, per-check results with evidence, deviations (file:line + spec line), commands + counts, open questions.
