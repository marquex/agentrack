# R5 — P0/P6 acceptance review: public declarations, docs, examples vs specs (READ-ONLY)

You are reviewing already-implemented work for acceptance. Do NOT modify, create, or delete any repository files. Do not commit. Report findings only. You may run the CLI against disposable `$(mktemp -d)` fixtures to verify help/behavior claims.

## Read first

1. `/Users/javi/projects/agentrack/.agentic/library-vision-progress.md` (P0/P6 remaining gates)
2. All three source specs (skim for claims): `.agentic/specs/library-vision-and-model.md` (§1, §6, §8, §9), `explicit-mutations-and-constraints.md` (Migration and compatibility), `local-storage-concurrency-and-sync.md` (§1, §5, §6)
3. `/Users/javi/projects/agentrack/.agentic/agent-assets-cleanup-proposal.md` (inventory-only, no removal authorized)

## File scope (review; do not edit)

- `README.md`, `CLAUDE.md`, `docs/markdown/*.md` (all modified doc files), migration guide section within them
- CLI help text/strings in `packages/library/src/cli/` (content accuracy only — behavioral error translation is R4's scope)
- Examples: any `examples/` dirs or code samples embedded in docs
- Public declarations: `packages/library/src/index.ts` and `.d.ts` build output if present (`packages/library/dist/`) — review final public declarations against the specs (this is the P0 remaining gate)
- Cross-check claims against actual code where docs assert behavior

## Checks (each as PASS / FAIL / PARTIAL with evidence)

1. No doc advertises future/proposed behavior as current, and no doc contradicts actual CLI/API behavior (spot-verify at least 10 concrete behavioral claims against code/CLI help).
2. Breaking changes documented: removal of implicit mutations (promotion/cascade/auto-resolution), new deletion reference requirements, `next` removal with migration note directing users to filtered lists, configurable levels/statuses, migration instructions.
3. History described as event-based and normally retained — NOT immutable/tamper-proof/always preserved; hard deletion and Git history implications explained.
4. Users/tokens described as cooperative attribution and API access control, not a security boundary; author overrides not described as verified authorship.
5. Sync described accurately: explicit pull/push, local write ≠ published, no-remote ≠ published, stale/unknown freshness limits; no claim that ordinary API calls sync; the documented init rename external-process race and unsupported filesystem cases reflected honestly (not overclaimed as absolute no-overwrite).
6. ID/ordering claims: docs do not guarantee chronological ordering by ID (per spec §8).
7. Examples: check `AgentrackError` results are handled (or the assumption is stated); examples run/compile conceptually against current API; CLI help matches actual flags/subcommands (verify a sample of commands via `--help` in a temp fixture, e.g. init/list/create/update/roadmap/milestone/config/migration).
8. Migration guide: dry run, backup/restore with warnings, restart/recovery, rollback limits, explicit repair path for invalid records, no automatic migration/network sync claims.
9. Official `docs/` contains no internal planning/spec leakage; `.agentic/` planning docs not referenced as user docs.
10. Final public declarations (`index.ts` exports + built `.d.ts`): complete list matches documented API; no undocumented public export; no exported internal leak (e.g., transaction helpers intended private).
11. Cleanup proposal: confirm no assets were removed and the proposal remains inventory-only.

## Commands

```
cd packages/library && bun run build  # to inspect dist .d.ts if produced
```
CLI help spot-checks inside `$(mktemp -d)` fixtures only. Record which commands you verified.

## Output

Write findings to `/Users/javi/projects/agentrack/.agentic/tmp/review-reports/R5-p0-p6-docs-conformance.md`: summary verdict, per-check results with evidence (file:line + quoted claim), deviations, list of verified CLI commands, open questions.
