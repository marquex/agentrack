# Agentrack library: proposed vision and domain model

**Status:** Proposed; not implemented. This specification describes the intended future library, not the current API. It should be read with [local storage, concurrency, and Git sync](./local-storage-concurrency-and-sync.md) and [explicit mutations and constraints](./explicit-mutations-and-constraints.md).

## 1. Product direction

Agentrack is a local-first library for describing project work and its relationships. Issue data lives in the local filesystem and is shared through Git in the same repository as the code, on a separate tracker branch mounted as a worktree. No external service, database server, or additional sync tool is required.

The library should be neutral about what an issue represents and how people or agents use it. It provides facts, relationships, queries, validation, history, and persistence; it does not schedule or run agents. A manually operated web application is a first-class consumer and a proof that the library is useful without an agent workflow. The existing project-specific agent workflow and runner are a proof of concept, not part of the future product; removing them requires an inventory and explicit cleanup plan so unrelated project files or user data are not deleted accidentally.

### Goals

- Describe project work using issues, configurable levels and statuses, dependencies, milestones, and roadmaps.
- Allow people to inspect and manage that data through a CLI, programmatic API, and web application.
- Support local use and best-effort collaboration between machines using ordinary Git.
- Preserve useful event-based history, without claiming immutable or tamper-proof audit guarantees.
- Allow an issue to link to agent sessions without imposing an agent framework or execution model.

### Non-goals

- Agent scheduling, claiming, wake-ups, execution, or prescribing a management process.
- A distributed transactional database, guaranteed real-time coordination, or a security boundary against a user with filesystem access.
- Inferring that custom status names have universal business meanings.

## 2. Issues and nesting levels

Each issue has a stored non-negative integer `level`, starting at 0. A root has level 0; a non-root has exactly one parent whose level is one less. Every level is valid when no names are configured; nesting is not capped by configuration in that case. Existing practical implementation limits, if any, must be documented and errors must be returned rather than silently truncating data.

Optional configuration:

```json
{
  "nestingLevels": ["initiative", "epic", "phase", "task"]
}
```

When configured, the array defines both the display name for each depth and the allowed depths. An issue at level 0 is an initiative and has no parent; a level 1 epic must have an initiative parent; level 2 phase must have an epic parent; level 3 task must have a phase parent. A child below level 3 is rejected. Names are labels, not issue types with built-in semantics. Names must be non-empty and unique; an explicitly empty array is invalid. If configuration is absent, clients display the integer level or choose their own labels.

### Creating and moving

- Creation without a parent creates level 0. Creation with a parent creates `parent.level + 1`; callers may supply a level for validation, but cannot contradict the parent. The persisted event records the level.
- A parent change is valid only if it preserves the issue's existing level: the new parent must be at `level - 1`; a level 0 issue must have no parent. Reject cycles and attaching to a missing issue. Reparenting does not modify descendants.
- Moving a subtree to a different depth is **not** implicit. A future explicit multi-issue migration operation may support this, subject to all affected level and status validations. Until then, reject depth-changing reparenting. This preserves the no-cross-issue-mutation rule.
- Configuration changes must be validated against all existing issues. Reject a change that would make an existing depth or status invalid. Renaming a level is allowed when it leaves the number of levels unchanged. Level names are configuration, not stored per issue.

## 3. Custom statuses per level

Every status belongs to exactly one category **at its level**:

- `pending`: created but not prepared for work;
- `ready`: available for work or tracking active work, including any user-defined intermediate states;
- `closed`: no longer available for development.

Categories are classifications, not a workflow engine. In particular, `ready` does not mean every issue is immediately actionable, and a status named `done` has no special meaning merely because of its name.

Example configuration (corrected JSON syntax):

```json
{
  "levelStatuses": [
    {
      "pending": ["idea"],
      "ready": ["ready_for_planning", "in_planning", "ready_for_development", "in_development", "done"],
      "closed": ["completed", "discarded"]
    },
    {
      "pending": ["draft"],
      "ready": ["todo", "in_progress", "done"],
      "closed": ["completed", "discarded"]
    }
  ]
}
```

### Proposed default and validation

- If `levelStatuses` is absent, use the existing status spellings for compatibility at every level: `pending: ["idea"]`, `ready: ["todo", "in-progress", "done"]`, `closed: ["closed"]`. The prompt's `in_progress` is supported when configured; it is not silently substituted for the existing `in-progress` on migration.
- If `nestingLevels` is configured, `levelStatuses[i]` applies to level `i` and, when `levelStatuses` is present, the arrays must have the same length.
- If `nestingLevels` is absent, nesting is unlimited. An explicit `levelStatuses` must contain exactly one entry, which applies to every level. If `levelStatuses` is absent, the default status configuration applies at every level.
- Each category is an array; require at least one pending and one closed status per configured level. Ready may be empty. Names must be non-empty and unique across categories within a level. The same name may be reused at another level with different category semantics; consumers must always resolve a status using its issue's level.
- A newly created issue defaults to the first pending status for its level unless the caller supplies a valid status. An update may choose any status configured for that issue's level, regardless of the statuses of other issues or the state of relationships. No automatic transitions or ordering are inferred from array order.
- A configuration change that removes or recategorizes a status currently in use is rejected until an explicit, validated migration is supplied. Configuration and data migration must be atomic locally and safe under Git sync.
- List filters must distinguish an exact status from a category. Do not overload the string `closed` or `open` as both a user-defined status and a category. Proposed API: `status: string` and `statusCategory: "pending" | "ready" | "closed"`; a non-closed filter can be a separate explicit option.

## 4. Roadmaps and milestones

### Roadmap

A roadmap is a named collection of milestones, with:

- `id` and `title`;
- `createdAt`, `updatedAt`, and `createdBy` derived from its event history.

A roadmap may be empty. Titles need not be unique. Deleting a non-empty roadmap is rejected; the caller must explicitly move or delete its milestones first. Deleting an empty roadmap is an explicit operation, not a promise of immutable retention. A milestone belongs to exactly one existing roadmap and may be moved by updating that milestone.

### Milestone

Persisted milestone properties:

- `id`, `title`, `description`;
- `roadmapId`;
- `targetCompletionDate: string | null` (calendar date `YYYY-MM-DD`; no implicit time zone);
- `triggerIssueId: string | null`;
- `assignee: string | null`.

`createdAt`, `updatedAt`, and `createdBy` come from milestone events. A missing target date and/or trigger is permitted so users can plan top-down. A non-null trigger must refer to an existing issue.

### Milestone status and no side effects

To reconcile “closing the trigger completes the milestone” with “changing an issue does not mutate other objects,” `status` is a computed view, not a stored milestone transition:

1. `idea` if the trigger or target date is absent;
2. `completed` if both exist and the trigger's current status belongs to its level's `closed` category;
3. otherwise `goal`.

Closing or reopening a trigger changes the result of a milestone query but writes no milestone event and does not change the milestone's own `updatedAt`. A goal is not prevented from being created if its trigger is already closed: it reads as completed. Any closed category status, including a user-defined `discarded`, meets this rule; whether that is desired needs explicit confirmation. See open questions below.

### Remaining work query

Provide a read-only query for a milestone's trigger and its transitive active blocker graph:

- No trigger: return an empty result plus an explicit `NO_TRIGGER` reason, not an assertion that the milestone is complete.
- Traverse active `blockedBy` edges from the trigger recursively; deduplicate issues and preserve enough edges for a UI to display the graph. Include issue IDs, titles, levels, status/category, and edge resolution state. Detect and report invalid references or cycles rather than looping forever.
- Report closed-category issues separately from non-closed issues; do not silently resolve or delete edges. Include the trigger in the result and explain whether a result is an active blocker or the trigger.
- This is a dependency-graph view, not a comprehensive forecast: it excludes unlinked work and does not assume hierarchy descendants are dependencies. Do not claim a percentage complete without a separately defined metric.
- The query is informational: it does not itself change or validate milestone status. Active dependencies do not prevent the trigger from entering a closed category; as a result, a completed milestone may still have active dependency edges.

### Referential integrity

- Reject deleting a trigger issue while any milestone refers to it; unlink or delete those milestones explicitly first.
- Reject deleting a roadmap with milestones. Reject deleting an issue with children or dependency references as specified in the companion document.
- Milestone create/update/delete affects only that milestone and internal indexes; roadmap `updatedAt` is not changed by milestone changes.

## 5. Agent session references

An issue can have multiple explicit session references, independent of any orchestration framework. Proposed fields: stable reference ID, provider or tool name, external session ID, optional URI, optional human description, and author/creation timestamp. Add, list, and remove references on an issue. Removing a reference must not delete an external session. Treat URIs and session data as potentially sensitive; do not automatically fetch them or assume they are portable across machines. Detailed schema can be finalized before implementation; arbitrary custom issue events remain an interim integration mechanism.

## 6. Public API and consumers

All operational failures, including validation, missing data, I/O, and sync failures, return `AgentrackError` rather than throwing. Public method signatures must reflect this, including list and initialization operations; constructors should do no I/O. Translate unexpected internal exceptions at the API boundary, preserving useful diagnostic information without secrets. Document process-level failures outside the library's control. CLI commands translate returned errors to consistent JSON and non-zero exit codes.

Illustrative methods, names subject to API review:

```typescript
tracker.roadmapsCreate({ title })
tracker.roadmapsView(roadmapId)
tracker.roadmapsList()
tracker.roadmapsUpdate(roadmapId, { title })
tracker.roadmapsDelete(roadmapId)
tracker.milestonesCreate({ title, roadmapId, description?, targetCompletionDate?, triggerIssueId?, assignee? })
tracker.milestonesView(milestoneId)
tracker.milestonesList({ roadmapId })
tracker.milestonesUpdate(milestoneId, changes)
tracker.milestonesDelete(milestoneId)
tracker.milestonesRemainingWork(milestoneId)
```

Each returns a typed success or `AgentrackError`. An analogous issue-session reference API and configuration read/update API are required. The CLI should expose equivalent capabilities with machine-readable output; the web app should consume library operations through its server rather than editing tracker files directly. Remove `next` from the target public API and CLI in a documented breaking release; existing users need a migration note directing them to explicit filtered lists, not a replacement scheduler.

## 7. Manual web application proof of usefulness

The web app is a first-class library consumer, not an orchestration service. Its minimum useful end-to-end flow is: initialize or open a tracker; list, filter, inspect, create, and edit issues; navigate the hierarchy; add, inspect, resolve, and remove dependencies; manage roadmaps and milestones; and inspect a milestone's remaining dependency graph. Provide clear validation and referential-integrity errors rather than silently making extra changes. Show sync state, offline/stale state, and actionable conflict or publish errors. A user must be able to perform these flows without installing or running an agent or manager process.

The server must use the library API and surface its errors and synchronization guarantees; the UI must not directly mutate tracker files or imply that an attempted push necessarily succeeded. This is a functional acceptance target, not a requirement to redesign the existing UI before the library contracts are settled.

## 8. Attribution, history, and documentation

- Describe existing user/token functionality as cooperative attribution and API-level access control, not a security guarantee. Specify how explicit author overrides interact with attribution; do not claim authorship is verified.
- Describe history as event-based and normally retained, not immutable, tamper-proof, or always preserved. Explain hard deletion and Git history implications.
- Explain that files are visible locally inside the project, while the tracker worktree is maintained on a separate branch in the same repository.
- Update the README, user docs, CLI help, types, and examples together. The current code sorts equal-priority, equal-impact issues by ID, but the ID generator takes only the first six base-36 timestamp characters plus randomness. IDs generated within the same timestamp prefix are not guaranteed creation-ordered; clock skew also matters across machines. Do not describe ID order as guaranteed chronological order. If chronological sorting is desired, store and sort by creation time with a deterministic ID tie-break, documenting clock-skew limits.
- Examples may destructure success values after checking for `AgentrackError`, or clearly state the assumption.

## 9. Migration and acceptance

A versioned, explicit migration must preserve issue IDs, original events, comments, dependency history, users, and author/timestamps. Derive and record each issue's level from its existing parent chain. Abort with actionable diagnostics for missing parents, cycles, invalid statuses, ambiguous data, or conflicts; never silently discard records. Existing statuses retain their current spelling under the default configuration. Do not retroactively close, promote, or resolve anything. Back up or retain a recoverable Git commit before applying migration; provide a dry run and rerunnable recovery. Existing issues that violate new constraints must be reported for explicit repair rather than silently rewritten.

Acceptance includes tests for arbitrary-depth unconfigured nesting, strict named depth, reparenting and cycles, per-level status validation and migration, exact-status/category filters, roadmap and milestone CRUD and referential integrity, computed milestone status on closure/reopen, dependency traversal including shared blockers and malformed graphs, session references, consistent error results, CLI/API parity, and a manually usable web flow. Do not claim a feature is supported in documentation until implemented.

## 10. Decisions to confirm

1. Should every `closed` status—including `discarded`—complete a milestone, or should milestones select acceptable trigger statuses? The current proposed computation treats all closed statuses alike.
2. Are users comfortable restricting depth-changing moves until an explicit subtree migration exists?
3. Should roadmap deletion be restricted as proposed, or offer an explicit, separately confirmed cascading operation?
