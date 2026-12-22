# R2 — P2+P4 acceptance review: explicit mutations, roadmaps/milestones/sessions (READ-ONLY)

You are reviewing already-implemented work for acceptance. This is a **review**: do NOT modify, create, or delete any repository files, tracker data, or tests. Do not commit. Report findings only.

## Read first

1. `/Users/javi/projects/agentrack/.agentic/library-vision-progress.md`
2. `/Users/javi/projects/agentrack/.agentic/specs/explicit-mutations-and-constraints.md` (entire, incl. Acceptance tests)
3. `/Users/javi/projects/agentrack/.agentic/specs/library-vision-and-model.md` (§4 roadmaps/milestones, §5 session references, §6 API, §9 acceptance)
4. Approved defaults in `/Users/javi/projects/agentrack/.agentic/library-vision-progress.md` (Decision gate section) and `/Users/javi/projects/agentrack/.agentic/library-vision-contract-proposal.md`

## File scope (review these; do not edit)

- `packages/library/src/core/tracker.ts`, `hierarchy.ts`, `dependency-manager.ts`, `resolution.ts`, `milestone-domain.ts`, `roadmaps.ts`, `roadmap-store-validator.ts`, `session-references.ts`, `mentions.ts`
- CLI: `packages/library/src/cli/commands/` (issue/relationship/roadmap/milestone/session-related commands)
- Web: `packages/webapp/server/routes/` (issues, blockages, comments) and related frontend components for relationships/milestones/roadmaps
- Tests: `tests/core/tracker/` (all), `tracker-p4.test.ts`, `roadmaps.test.ts`, `milestone-domain.test.ts`, `session-references.test.ts`, `dependency-manager.test.ts`, `hierarchy.test.ts`, plus relevant CLI/e2e tests

## Checks (each as PASS / FAIL / PARTIAL / NOT-TESTED with evidence file:line or command output)

Explicit mutations spec (P2):

1. No ancestor promotion, no parent-close cascade, no automatic blockage resolution, no status transition gates, no closed-parent restrictions (create/reparent/reopen under closed parent permitted), no recursive descendant deletion.
2. Status update to any status configured for the issue's level succeeds regardless of children/parent/blockers; only invalid status/data/IO fails, with no partial writes.
3. Updating a child never changes parent/sibling event streams or `updatedAt`; closing a parent never changes children; closing/reopening a blocker never touches edges or blocked issue events. Verify tests actually assert event streams unchanged.
4. Deletion rejected with enumerated references (children, any active or resolved relationship, milestone trigger); after explicit removal, deletion succeeds; deletion of the issue's own history/comments is documented hard deletion.
5. Relationship batch operations validate the complete proposed graph first, commit all or none; cycle detection retained for active dependencies; closed/reopened blocker does not change edge resolution state.
6. Historical system-authored events preserved; no new promotion/cascade/auto-resolution events generated; existing resolved edges stay resolved.
7. `next` removed from public API and CLI (grep for it); docs/tests/examples updated accordingly.
8. Concurrent changes cannot both pass validation against stale state and commit (uses the P1 lock).

Roadmaps/milestones/sessions (P4):

9. Roadmap/milestone CRUD + queries per spec §4; deleting non-empty roadmap rejected; milestone belongs to exactly one roadmap; roadmap `updatedAt` not changed by milestone ops.
10. Milestone `status` computed: `idea` (missing trigger or date) / `completed` (both exist, trigger status in its level's closed category) / `goal`; closure/reopen writes no milestone event and does not change milestone `updatedAt`; a completed milestone can still expose active blockers.
11. Remaining-work query: no-trigger → empty result + explicit `NO_TRIGGER` reason; traverses transitive active `blockedBy` edges, dedupes, reports closed vs non-closed separately, preserves edge resolution state, detects cycles/invalid references; informational only; no percentage-complete claims.
12. Referential integrity: deleting a trigger issue rejected while milestones refer to it.
13. Session references: add/list/remove with stable reference ID, provider, external session ID, optional URI/description, author/timestamps; removal removes only the reference; URIs never fetched; identifiers/URIs not logged unnecessarily; stored as issue events.
14. API/CLI/web parity for the above (same operations available; web consumes library API via server, not direct file edits).

## Commands (disposable fixtures only)

```
cd packages/library && bun test tests/core/tracker tests/core/tracker-p4.test.ts tests/core/roadmaps.test.ts tests/core/milestone-domain.test.ts tests/core/session-references.test.ts tests/core/dependency-manager.test.ts tests/core/hierarchy.test.ts
bun run typecheck
```
Also run the CLI-related tests that cover these commands (`bun test tests/cli` filtered as needed). Record exact counts.

## Output

Write findings to `/Users/javi/projects/agentrack/.agentic/tmp/review-reports/R2-p2-p4-mutations-domain.md`: summary verdict, per-check results with evidence, spec deviations (file:line + spec line), commands + counts, open questions. Do not claim acceptance on behalf of the owner.
