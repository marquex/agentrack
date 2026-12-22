# Execution plan: Agentrack library vision

**Status:** Proposed development orchestration plan; no implementation is implied. This document guides an agent or human coordinating work on this repository. It is not a library feature or an agent workflow that Agentrack users must adopt.

## 1. Purpose and source documents

Coordinate implementation, integration, and validation of:

1. [Library vision and domain model](./library-vision-and-model.md) — product scope, levels, statuses, roadmaps, milestones, session references, error handling, migration, and web application.
2. [Explicit mutations and constraints](./explicit-mutations-and-constraints.md) — no implicit cross-issue mutations or status workflow gates.
3. [Local storage, concurrency, and Git synchronization](./local-storage-concurrency-and-sync.md) — local safety, recovery, current Git sync scope, and freshness visibility.

The linked specifications are the detailed requirements. The user's subsequent decisions take precedence over older text: status changes are not blocked by workflow logic; milestone status is computed from its trigger; sync must show stale/unknown state without changing the existing pull/push behavior; and a single `levelStatuses` entry applies to all levels when named levels are absent. If source documents conflict or an implementation decision changes behavior, record the discrepancy and ask for a decision rather than silently choosing the older rule.

## 2. Scope and guardrails

- Deliver the library and its CLI, with a web application that demonstrates manual end-to-end use. Do not build an agent scheduler or make the product depend on a particular agent framework.
- Filesystem storage and Git are required. No external service or database server. Preserve the current pull/push mechanism; no automatic per-call sync, new semantic merge protocol, retry policy, or automatic publishing as part of this plan.
- Treat a local write and a successful push as separate outcomes. Display only freshness that can be supported by evidence; never infer that a successful pull remains current indefinitely.
- Existing data, event history, IDs, dependency state, users, and attribution must survive migration. Never silently fix or discard ambiguous records.
- All operational failures in the target public API return `AgentrackError`; do not assume the current API already does this. CLI and web consumers must handle those results and preserve meaningful errors.
- Do not silently publish, run the project agent runner, create tracker issues, commit, push, delete repository files, or change user tracker data. Use isolated temporary fixtures and repositories for tests. Obtain approval before destructive cleanup or actions with external effects.
- Preserve unrelated work and existing untracked files. Inventory the proof-of-concept agent workflow separately; removing it is not permission to delete project data, specifications, useful tests, or user configuration.
- Do not present event history or tokens as a tamper-proof audit system or security boundary.

## 3. Coordination method

1. Read the three source documents, inspect the current code and tests, and record a baseline: working-tree state, commands run, results, existing failures, and relevant API/storage behavior. Do not modify unrelated changes.
2. Break the work into the work packages below. Each package needs an owner or a single coordinating implementer, prerequisites, a bounded file scope, tests, and a review handoff. No particular ticket system or agent runner is required.
3. Freeze shared contracts before parallel implementation: result/error shapes, transaction boundary and lock ownership, data/schema version, status and level representation, relationship semantics, and interface between web server and library. Record decisions and update the source specs when necessary.
4. Parallelize only independent work. Avoid simultaneous uncoordinated edits to `tracker.ts`, shared types, migration code, or web API contracts. Integrate and test each package against the agreed contract rather than assuming independent changes compose.
5. Keep a short progress record outside official `docs/`: package status, changes, commands and evidence, blockers, decisions, risks, and next actions. Do not call a package complete solely because code was written.
6. Escalate unresolved product choices before implementing behavior that depends on them. Work on unaffected packages may continue. Do not turn proposed defaults in the source specs into confirmed product decisions without noting that distinction.
7. Deliver a final report with implemented and deferred scope, migration and compatibility notes, tests actually run and results, remaining risks, and any unverified claims. Do not claim completion or release if an acceptance gate fails.

## 4. Decision and contract gate

Before implementation that depends on these choices, present them to the project owner:

- **Milestone closed statuses:** does every closed-category trigger status, including `discarded`, produce `completed`? The current domain spec proposes yes but marks it for confirmation. Confirm the result when a trigger is reopened as well: the current computed model returns `goal` when both trigger and date exist and the trigger is no longer closed.
- **Depth-changing moves:** is the proposed restriction on reparenting to a different depth acceptable until an explicit subtree migration exists?
- **Roadmap deletion:** reject deletion while milestones exist, or provide a separately confirmed explicit cascade? The domain spec proposes rejection.
- **Deletion and existing data:** confirm the proposed rejection of issue deletion when children, dependency references, or milestone references exist. Specify a safe repair path for existing data that does not meet new structural constraints.
- **Public API and CLI compatibility:** settle the `AgentrackError` result shapes for arrays, initialization, sync exports, and combined local-write/publish outcomes; decide the breaking-release and deprecation strategy, including removal of `next`. Do not broaden sync behavior under the guise of standardizing errors.
- **Freshness:** choose how to represent unknown, local-only, last observed successful pull, failed pull/push, and known unpushed changes using evidence the existing sync mechanism actually exposes. State how any observation persists; do not introduce hidden network calls.
- **Transaction and migration design:** decide lock identity and implementation, journaling/recovery format, durability assumptions, migration version and backup procedure, and how explicit pull/push coordinates with locks without changing its external semantics. Define a safe stale-lock procedure.
- **Session references:** confirm the minimal schema, identifiers, CLI surface, and privacy handling before exposing it as a stable contract.

Status names and level configuration follow the source spec. In particular, keep the existing default `in-progress` spelling for migrated data; a configured `in_progress` is a different string. Configurable transition gates are out of scope.

## 5. Work packages and dependencies

The order below is a dependency graph, not a requirement to defer every UI or documentation investigation until the end. Package IDs are internal planning labels, not issue statuses or agent assignments.

### P0 — Baseline and integration contracts

**Depends on:** none.  
**Deliver:** inventory current library, CLI, web app, Git initialization/sync, format, tests, and existing documentation; resolve the decision gate for the first implementation slice; define public error and migration interfaces; identify unsupported or broken baseline behavior. Inventory existing agent-specific assets and dependencies without removing them.

**Acceptance:** baseline commands/results and known failures are recorded; a contract and owner exist for each shared interface; unresolved choices and their blocked packages are explicit. Verify the current CLI and web sync paths rather than assuming calls automatically pull or push.

### P1 — Safe local I/O and transactions

**Depends on:** P0 transaction/error contract.  
**Deliver:** fail closed on unreadable or malformed event files; canonical interprocess locking and bounded diagnostics; atomic multi-file local transactions with an idempotent crash-recovery protocol; serialization of local reads/writes; safe coordination with the existing explicit pull/push operations. Preserve current Git sync semantics and filesystem storage.

**Acceptance:** the concurrency spec's local safety requirements and multiprocess/crash tests pass, including concurrent creates/comments, partial transactions, lock timeouts, parse/I/O errors, and recovery. No acknowledged write is silently lost. Document unsupported filesystem and external Git-operation cases. If coordinating existing sync requires changing its behavior, stop and request a decision.

### P2 — Explicit issue and relationship behavior

**Depends on:** P0 contracts; integrate final writes through P1 transaction layer.  
**Deliver:** remove ancestor promotions, descendant closure cascades, automatic blockage resolution, status transition gates, closed-parent restrictions, recursive issue deletion, and `next` according to the agreed breaking-change plan. Keep explicit relationship operations and cycle validation. Implement agreed deletion reference checks. Preserve historical events and existing resolved edges.

**Acceptance:** the companion spec's mutation and status tests pass, including no changes to other issue event streams, status updates regardless of children/blockages, and all-or-nothing explicit relationship changes. CLI/web consumers no longer rely on removed behaviors. Historical data is not rewritten just to match new behavior.

### P3 — Levels, configuration, statuses, and migration

**Depends on:** P0 contracts and migration decisions; P1 transactions; coordinate P2 so there is only one issue-update implementation.  
**Deliver:** stored integer levels, optional named levels, per-level status categories, unconfigured nesting and single-entry status fallback, explicit configuration validation and queries, distinct status/category filters, and a versioned migration with dry run and recovery. Preserve existing status spellings and historical events.

**Acceptance:** the domain spec's level/status matrix passes, including multi-level hierarchy, missing parents, cycles, invalid configuration, same-name statuses at different levels, and no workflow-gated transitions. Tests migrate representative existing data in temporary repos and demonstrate interruption recovery, diagnostics, and unchanged original data on failure. Depth-changing move behavior matches the resolved decision.

### P4 — Roadmaps, milestones, and session references

**Depends on:** P0 domain/API decisions; P1 transactions; P3 status-category lookup and migration; P2 deletion/relationship contracts.  
**Deliver:** roadmap and milestone CRUD and queries, computed milestone status, transitive blocker-graph query, referential integrity, event-derived metadata, and the agreed issue-session reference API. No automatic mutation of milestones when trigger issues change.

**Acceptance:** tests cover top-down milestones, missing triggers/dates, closed and reopened triggers, independently resolved dependencies, shared blockers and cycles, roadmap and trigger deletion, and reference privacy. A completed milestone can still expose active blockers; reads do not write milestone events or change `updatedAt`. CLI support follows the agreed public contract.

### P5 — API, CLI, and web integration

**Depends on:** P0 public contracts; integrate incrementally with P1–P4 as their interfaces stabilize. Final acceptance depends on P1–P4.  
**Deliver:** consistently returned public errors and corresponding CLI/server translation; CLI parity for the new model; a usable manual web flow for issues, hierarchy, dependencies, roadmaps, milestones, and remaining work; clear sync/freshness and local-write/push outcomes. Remove assumptions that `next` or any agent runner is required.

**Acceptance:** a user can initialize/open a tracker, create and organize issues, manage relationships, create and inspect a roadmap and milestone, view remaining work, and understand sync state without an agent process. API, CLI, and web tests exercise validation, returned errors, migration outcomes, and sync failure display. The app does not directly edit tracker files or silently add network calls.

### P6 — Documentation, compatibility, and proof-of-concept inventory

**Depends on:** P0 inventory; final documentation depends on P1–P5.  
**Deliver:** update README, `CLAUDE.md`, official docs, CLI help, examples, and migration notes to match actual behavior. Explain attribution, history limits, explicit Git sync, data safety limits, and breaking changes. Review agent-specific project assets and propose a concrete cleanup list with impacts; remove only what is approved and within scope.

**Acceptance:** no official documentation advertises future behavior as current or contradicts CLI/API behavior. Examples handle returned errors and tests or smoke checks verify commands. No unrelated project assets or tracker data have been removed.

## 6. Dependency overview and safe parallelism

```text
P0 contracts and decisions
 ├─> P1 local transactions and recovery ─┬─> P2 explicit issue behavior ─┐
 │                                     └─> P3 levels/status/migration ─┼─> P4 milestones/sessions
 ├─> P5 web/CLI design and discovery (implementation integrates P1–P4)│
 └─> P6 documentation and cleanup inventory (finalize after P1–P5)    │
                                                                       └─> P5 final integration
```

P2 and P3 share issue mutation code and must agree on sequencing or partitioned interfaces. UI mockups, baseline tests, and documentation inventory can happen in parallel, but production integration must use the final contracts. If scope is delivered incrementally, each slice must leave the repository buildable and clearly document any behavior not yet migrated; do not expose a partly enforced storage or migration contract as complete.

## 7. Verification and release gates

Use isolated fixtures, temporary directories, and disposable Git remotes; never exercise destructive migration, init, push, or concurrency tests against the project's real `.agentrack/` data. Record commands, pass/fail/skip counts, and environmental limitations. At minimum:

- Library typecheck, unit/integration and CLI/e2e suites, build, and the repository's applicable lint/quality checks.
- Multiple OS-process concurrency tests, fault-injected recovery tests, and regression tests for existing data migration. Test recovery at each documented journal phase and verify no acknowledged writes are lost.
- Web frontend build and applicable server/frontend tests; browser-based end-to-end tests for the manual flow, including error and stale/unknown-state presentation.
- Temporary two-clone Git scenarios to characterize current behavior and ensure the work did not silently alter pull/push semantics. Do not assert distributed safety or automatic semantic conflict detection that the existing sync implementation does not provide.
- Review the public API declarations, CLI output and exit codes, web error handling, docs, and migration guide together. Verify every operational failure tested follows the agreed `AgentrackError` contract.
- Demonstrate a migration dry run, successful migration, failed migration with original data preserved, and restart/recovery in disposable fixtures. Record any cases requiring manual repair.

Useful starting commands, subject to available dependencies and environment:

```bash
cd packages/library
bun run typecheck
bun test
bun run build

# From the repository root
bun --filter ./packages/webapp build
bun --filter ./packages/webapp test:e2e
```

Do not treat skipped tests, an unavailable browser, or a successful build as evidence of full acceptance. Report failures and untested areas explicitly. Release or publish only with the project owner's instruction and after compatibility and migration guidance are reviewed.

## 8. Completion report template

- **Scope delivered / deferred:** work package IDs and links to changes.
- **Decisions:** resolved choices, remaining open questions, and any approved deviations from source specs.
- **Compatibility and migration:** API/CLI breaks, data migration and recovery instructions, and rollback limitations.
- **Verification:** exact commands, results, skipped checks, and manual web flow evidence.
- **Sync and safety:** local transaction guarantees, known limitations, and unchanged pull/push behavior.
- **Outstanding risks:** reproducible issues, affected users, and recommended next steps.
