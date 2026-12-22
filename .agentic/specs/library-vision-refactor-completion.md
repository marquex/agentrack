# Library vision refactor: completion specification

**Status:** Proposed implementation and acceptance checklist. It does not assert that the refactor is complete.  
**Scope:** Finish and verify the library and CLI refactor described by [the execution plan](./library-vision-execution-plan.md), its three source specifications, and the approved [contract](../library-vision-contract-proposal.md). Current implementation and evidence are recorded in [the progress handoff](../library-vision-progress.md).

## 1. Owner direction and precedence

The owner has clarified that the web app is an **accessory consumer**: thorough web testing and full web feature parity are not prerequisites for declaring this refactor complete. No one is using the library yet, so **legacy data migration and rollback are not required** for this refactor. Once the change is finished, the owner plans to create a new project to test the library. Creating that project and any testing or results from it are explicitly outside the refactor completion gate; do not wait for them before declaring completion or create the project without instruction.

These decisions supersede migration-related requirements and comprehensive-web gates in the earlier plan, source specifications and contract. Fresh tracker initialization, data integrity, recovery of ordinary transactions, and accurate documentation remain in scope.

Keep the web app building against the public library API and avoid knowingly misrepresenting sync or error outcomes. Existing browser evidence may be reused; a fresh complete browser suite, exhaustive UI parity, and a web credential-entry feature are not required for completion. Record known web limitations, including inability to supply strict-auth credentials, rather than describing strict-auth web operations as supported. A focused smoke test is appropriate when changing an affected web integration, but browser unavailability alone is not a refactor blocker.

Other owner-approved decisions remain in force: explicit mutations without workflow gates; closed-category triggers, including `discarded`, produce completed milestones; reopen returns a dated milestone to goal; reject depth-changing moves, referenced issue deletion, and nonempty roadmap deletion; use the approved minimal session-reference contract; preserve explicit Git sync; return operational `AgentrackError` values; and make a documented breaking change removing `next`. Do not silently reinterpret other requirements or change sync behavior. Escalate an unresolved product decision before implementing behavior that depends on it.

## 2. Scope and working rules

- This is a **completion plan**, not a new domain redesign. Inspect the current implementation and existing tests first; reuse reliable evidence and add targeted tests or fixes only where a requirement is missing or not demonstrated. Do not duplicate an already covered case merely to increase test count.
- Work packages below may be delegated in non-overlapping scopes. Coordinate shared `tracker.ts`, types, storage, and API contracts; review delegated changes against the source specifications and approved decisions before integration. Record scope, owner, evidence, and unresolved findings in the progress handoff.
- Preserve existing work and user data. Use temporary trackers, disposable repositories and local remotes for all destructive, concurrency and Git tests. Do not migrate or modify the real `.agentrack/`, create the owner's future test project, run project agent workflows, delete unrelated assets, commit, push, publish, or release without explicit authorization.
- Test real process behavior where required, and distinguish it from deterministic fault injection. Document unsupported platforms, filesystems, external Git/file operations and cross-machine cases; do not make guarantees beyond the evidence.
- If a check fails, fix the in-scope defect and add a regression test, or record the blocker and seek an owner decision. Do not mark a gate passed because a test was skipped, a build succeeded, or an implementation merely exists.

## 3. Completion work packages

### C1 — Local transactions and concurrency (P1)

**Deliver:** Review the lock, transaction, initialization and sync integration against the approved contract and existing tests. Close demonstrated gaps without broadening Git synchronization semantics.

**Acceptance evidence:**

- Run actual multiple-process tests with at least hundreds of acknowledged create/comment/update/relationship operations in aggregate, using disposable fixtures. Check every acknowledged event exactly once and verify relevant indexes and dependency mirrors. Exercise concurrent incompatible relationship changes and establish that both cannot commit an invalid graph.
- Demonstrate a cooperating public API reader cannot observe a partial multi-file write while another process is paused during commit. The current same-process transaction-level test is useful but is not sufficient for this case.
- Exercise process termination and idempotent restart/recovery at each documented journal phase, including pre-decision and committed/partially applied states. Check that acknowledged commits survive and that unsafe or ambiguous artifacts are retained and surfaced as errors. Cover lock timeout/live owner and safe stale-lock guidance.
- Test malformed and unreadable authoritative history, missing versus unreadable files, write/rename/flush and permission failure paths where practical, and temporary-file collision handling. Use injection where real OS failures cannot be produced reliably; label the evidence accurately. Verify failures do not silently replace history or expose partial semantic changes.
- Confirm explicit pull/push coordinates with recovery and locking without hidden network calls or a new merge/retry policy. Characterize existing no-remote, failure, dirty/unpushed and external-Git cases with temporary repositories; retain two-clone evidence for independent edits, conflicts and cross-clone semantic limits.
- Document the cooperative-local-filesystem boundary, directory-fsync/platform assumptions, external-process and network-filesystem limits, the approved initialization check/rename race, `COMMIT_OUTCOME_UNKNOWN` retry guidance and `TRANSACTION_RECOVERY_REQUIRED` evidence-preservation guidance. Do not require proving actual power loss or distributed serializability.

### C2 — Explicit issue and relationship semantics (P2)

**Deliver:** Review the public library and CLI behavior against [explicit mutations and constraints](./explicit-mutations-and-constraints.md), using existing tests where adequate and adding targeted regression coverage or fixes for gaps.

**Acceptance evidence:**

- For configured statuses, demonstrate that changes are not gated by parent, child, blocker or dependent state; changing one issue does not rewrite other issue streams or implicitly resolve edges. Cover closed parents, reopening and relationships involving closed issues.
- Verify batch relationship changes are locally all-or-nothing and cycle-checked, including concurrent invalidating updates covered in C1. Verify explicit resolve/delete behavior and existing resolved edges.
- Test deletion rejection for children, active **and resolved** dependency references and milestone triggers; errors must identify references or provide a way to query them. Show that explicit unlink/removal permits deletion without silently changing other objects.
- Verify ordinary operations preserve existing event histories and previously resolved edges without retroactive rewrites. Legacy-format migration is not required. Confirm `next` is absent from the public API and CLI, and document filtered-list alternatives.

### C3 — Configuration and fresh tracker data (P3)

**Deliver:** Validate level/status behavior on freshly initialized disposable trackers. Legacy-data migration, migration interruption testing, backup restoration and rollback compatibility are not completion requirements. The owner has not instructed removal of existing migration code, commands, tests or files; preserve them unless separately authorized. Do not add a dependency on running a migration to use a new tracker.

**Acceptance evidence:**

- Cover unconfigured arbitrary-depth nesting, named depth limits, missing parents, cycles, same-depth reparenting and rejection of depth changes. Verify per-level categories, a single configuration applied at every unnamed level, same status name at different levels, exact-status versus category filters, invalid configuration and configuration changes affecting existing data.
- Demonstrate fresh initialization, reopening and normal operations with the intended current format in disposable directories, preserving IDs, event history, attribution, users and relationships across reads and writes. Invalid authoritative records must fail safely rather than being silently repaired; unknown future formats must not be modified.
- Keep any retained migration functionality and documentation truthful about what is implemented and supported. No legacy migration, backup-restoration demonstration or compatibility promise is needed to complete this refactor.

### C4 — Roadmaps, milestones and session references (P4)

**Deliver:** Audit existing library and CLI tests against the domain spec and fill concrete gaps; preserve the approved minimal reference schema and privacy behavior.

**Acceptance evidence:**

- Verify roadmap/milestone CRUD and reference constraints, including empty versus nonempty roadmap deletion and issue-trigger deletion; top-down milestones with missing dates/triggers; closed and reopened triggers; and milestone history/`updatedAt` unchanged by derived status reads or trigger changes.
- Verify remaining-work graph traversal with active and independently resolved edges, shared blockers, missing references and cycles. A completed milestone can still report active blockers. A missing trigger produces an explicit `NO_TRIGGER`, not a completion claim.
- Verify malformed authoritative roadmap/milestone/session history fails safely with actionable errors and does not cause silent writes or loss. Confirm reference add/list/remove does not fetch URIs or delete external sessions, and avoid unnecessary disclosure of sensitive URI/session data in diagnostics. Confirm the same semantics through the relevant CLI commands.

### C5 — Public API, CLI and sync outcomes (P0/P5)

**Deliver:** Audit every export in `packages/library/src/index.ts`, generated public declarations, and CLI command consumers against the approved result contract. Keep ordinary operations local and preserve actual pull/push behavior.

**Acceptance evidence:**

- Produce a compact export/consumer inventory mapping each I/O or validation boundary to its typed success/error shape and tests. Operational failures, including array reads, initialization, retained public migration exports and sync, return `AgentrackError` rather than throwing; constructors remain I/O-free. Pure helpers may use their documented non-operational contracts. Add representative validation, missing-data, I/O and unexpected-error tests for any uncovered boundary.
- Verify CLI success and failure output, meaningful error messages and nonzero exit codes for the new model, configuration, relationship and sync commands, and for any retained public commands whose behavior is documented. Confirm consumers do not mistake error values for successful results or describe local writes as confirmed publication.
- Verify sync status reports only available evidence: no configured remote, last observations, failures and known unpushed work where detectable; freshness can remain unknown. No hidden network request is permitted for status reads. Keep local commit and attempted push outcomes distinct.
- Rebuild the web app against the resulting API. Record known accessory-web limitations; do not block completion on comprehensive browser coverage or web strict-auth support under section 1.

### C6 — Documentation, compatibility and known risks (P6)

**Deliver:** Review README, official docs, CLI help/reference and public API examples against shipped behavior; fix contradictions and missing current commands. Review any retained migration documentation for accuracy without making legacy migration a completion requirement. Keep development specifications out of official user docs.

**Acceptance evidence:**

- Explain the breaking API/CLI changes, removed `next`, explicit mutation and hard-deletion behavior, status spelling/configuration, fresh initialization, and local-write versus sync outcomes. Check documented commands with isolated smoke tests and ensure examples handle returned errors or explicitly state assumptions.
- Describe history and tokens as filesystem/Git data and cooperative attribution/access control, not immutable evidence or a security boundary. Explain sensitive session references and migration backups, local-only setup and filesystem/sync limits.
- Preserve the existing agent-assets inventory as a proposal; do not remove assets without approval. Record the owner action to review/rotate the credential previously flagged in `.claude/settings.json`; do not reproduce it. This owner-controlled action is a reported risk, not authorization for the implementer to inspect, rotate or modify credentials.

## 4. Verification and completion gate

Run the following on the final integrated working tree and record exact commands, counts, failures, skips and environmental constraints. Historical runs are useful supporting evidence but do not replace final checks after relevant changes.

1. `cd packages/library && bun run typecheck && bun run lint && bun run build && bun test`.
2. The targeted process/concurrency, ordinary transaction recovery, CLI and disposable two-clone scenarios required above; report which cases are covered by the full suite and which need separate commands. Migration-specific recovery or restoration scenarios are not required.
3. `bun --filter ./packages/webapp build`; run a focused consumer smoke test if web integration was changed. A complete browser suite is optional under the owner's clarification.
4. Review the final public declarations, CLI help/output and documentation; run `git diff --check`.
5. Account for each skipped test: identify its reason and whether it covers an acceptance requirement. Fix or replace any skip that masks a required behavior; document genuinely unrelated pre-existing skips without claiming they passed.

The refactor can be called **complete** only when C1–C6 acceptance evidence is recorded, required tests pass, and there are no unresolved in-scope defects or unapproved deviations. Separately report accepted operational limitations and accessory-web gaps; they are not evidence of guarantees. If a requirement cannot be demonstrated in the available environment, report it as an open gate rather than silently waiving it. Release, publication and destructive cleanup still require separate owner authorization.

## 5. Final handoff

Update `.agentic/library-vision-progress.md` with completed and deferred items, file paths, decisions, exact verification results, skip disposition, ordinary transaction recovery guidance, known limitations and any blocker. State explicitly whether the completion gate passed; do not conflate refactor completion with a release. Note that the owner plans to create a separate test project after completion. Preserve the working tree and existing user data.
