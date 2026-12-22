# Explicit mutations and issue constraints

**Status:** Proposed; not implemented. Companion to [library vision and domain model](./library-vision-and-model.md).

## Principle

An ordinary issue mutation changes only the issue explicitly targeted by the caller. It must not change another issue's status, events, description, or relationships; it must not change a milestone. A change to a derived query result is not itself a mutation. Internal indexes and transactional metadata may change as necessary, but must be rebuildable and must not introduce semantic changes.

This rule does not forbid a future **explicitly named, previewable multi-object operation**, but no ordinary CRUD call may hide one. Changes to a single issue's own comments, session references, or its side of a dependency are allowed only through explicit operations that describe the intended change.

## Required changes from current behavior

| Current behavior | Proposed behavior |
| --- | --- |
| A child's advance promotes ancestors | Remove promotion; ancestors remain unchanged. |
| Closing a parent cascades to done children | Remove cascade; children remain unchanged. |
| Moving a blocker to done/closed resolves downstream blockages | Remove auto-resolution; existing active edges remain active until explicitly resolved or removed. |
| Deleting an issue hard-deletes descendants and removes related edges/mentions | Reject deletion when other issues or milestones refer to it. Do not silently delete descendants or clear other objects' relationships. |
| `next` recommends an agent's work | Remove from the library and CLI in a documented breaking release. Filtered lists remain available. |

Current code caps upward promotion at `in-progress`; it does not auto-promote a parent to `done`. Both upward promotion and cascading closure should nevertheless be removed.

## Explicit relationship operations

A dependency edge is a relationship between two issues; explicitly adding, resolving, or deleting it may update the relationship record and its derived indexes. Such an operation must not otherwise mutate either issue's status or fields. Whether relationship history is stored on the blocked issue or in its own record is an implementation choice; the externally visible relationship change must be atomic locally. No other dependency edge is implicitly changed.

Retain cycle detection for active dependencies. Batch addition must validate the complete proposed graph before any change, and either commit all requested edges or none locally. A closed or reopened blocker does not change an edge's resolution state. Adding an edge to an already-closed issue and resolving an edge are explicit decisions; no status implies automatic resolution.

Deletion of an issue is rejected if it has children, if an active or resolved relationship still refers to it, or if it is a milestone trigger. The error should enumerate the references or provide a way to query them. The caller must explicitly remove relationships, unlink milestones, reparent/delete children, then delete the issue. This avoids orphaned links and unannounced deletion of related work. An issue's own event history and comments may be removed by its explicitly requested hard deletion; deletion must be clearly documented.

## Status updates are not blocked by workflow logic

An issue may change to any status configured for its level. Do not block a status update because of its children, parent, blockers, dependents, previous status, or category. In particular, both `done` and closed-category statuses are allowed even with unfinished children or active blockages. No ordering or allowed-transition graph is implied by the categories. Configurable workflow gates are out of scope.

Remove the existing parent-status validation and closed-parent restrictions: creating or reparenting a child under a closed parent, reopening a child under a closed parent, and adding a dependency involving a closed issue are permitted. Relationships retain their explicit state and are never automatically resolved by a status change. A completed milestone can therefore still have active blockers.

Ordinary data validation still applies: the target issue must exist, the new status must be configured for its level, the operation must be writable and its data well formed. Structural validations, such as valid nesting levels, existing parents, and cycle detection, remain in scope. Validate and write under the same local transaction and lock; a failed operation has no persisted effects.

## Migration and compatibility

- Do not remove historical system-authored events; preserve them as history, but stop generating new promotion, cascade, and automatic blockage-resolution events.
- Existing resolved dependencies stay resolved. Do not guess whether to reactivate them.
- Detect existing states that violate the new constraints. Report them in dry-run/doctor output and require an explicit repair decision; never change issues behind the user's back. Define whether all writes are blocked or only writes affecting the invalid records before implementation; reads and export must remain available.
- Treat removal of side effects, deletion behavior, and `next` as breaking changes. Update docs, examples, tests, and CLI help together.

## Acceptance tests

- Updating a child to every valid status never changes parent or sibling event streams, status, or `updatedAt`.
- Closing a parent never changes child event streams or statuses.
- Closing or reopening a blocker never resolves, recreates, or changes any relationship or blocked issue event stream.
- Status updates succeed regardless of parent, child, or blockage status; test closed parents with open children and closed issues with active blockers. Reject only invalid configured statuses and ordinary data or I/O errors, with no partial writes.
- Creating or reparenting under a closed parent and reopening a child under a closed parent are permitted. Reparenting still validates cycles and level rules.
- Issue deletion reports references without deleting them; explicitly removing them permits deletion.
- Relationship batch failure leaves the graph untouched. Concurrent changes cannot pass validations against stale local state and both commit in violation of constraints.
- Milestone status may change as a derived view after trigger closure/reopening, but the milestone event stream and `updatedAt` do not change.
