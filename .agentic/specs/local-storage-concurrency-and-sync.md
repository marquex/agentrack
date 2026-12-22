# Local storage, concurrency, and Git synchronization

**Status:** Proposed; not implemented. Companion to [library vision and domain model](./library-vision-and-model.md) and [explicit mutations and constraints](./explicit-mutations-and-constraints.md).

## 1. Objectives and limits

- Keep authoritative project data in local files, versioned in a dedicated tracker branch of the same Git repository. The mounted worktree makes it accessible alongside the code. No server, database service, or extra sync tool is required.
- Protect against concurrent processes on one machine losing updates or observing partial transactions.
- Preserve the existing pull and push mechanisms; changing their behavior or introducing automatic synchronization at the library boundary is outside this specification. Surface stale or unknown sync state when freshness cannot be established.
- Make common independent changes on separate machines straightforward to sync. Never silently lose data or invent conflict resolutions for incompatible semantic changes.
- Make interruptions recoverable, preserving local and remote work.

This is best-effort collaboration, not distributed serializability. Even a pull immediately before a write cannot stop another machine from writing immediately afterward. Git does not supply cross-machine locks. Two machines can independently make valid local decisions that conflict globally, including dependencies that form a cycle only after their changes are combined. Such cases must be detected and require resolution; the library must not claim global atomicity or real-time freshness.

## 2. Current risks to address

- `core/events.ts` reads a whole event array and rewrites it without locking; concurrent writes can overwrite each other. It catches all read/parse errors and starts an empty array, risking history loss.
- Index, dependency, and mention files are shared read-modify-write state. Atomic file rename does not prevent lost updates and does not make updates across files atomic.
- Current library operations do not themselves pull or push: `pullWorktree` and `pushWorktree` are explicit, as are the CLI and web sync routes. Shared tracked index files and the same issue file are conflict hot spots.
- Current initialization paths can force-update existing local tracker branch refs. Existing data must never be replaced implicitly, including after offline setup or failed initialization.

## 3. Local transaction and locking contract

All cooperating library processes for one tracker acquire the same interprocess lock before recovery, remote synchronization, reading mutable state, validation, or mutation. Serialize reads as well as writes initially for a clear snapshot; optimize later only if the same guarantees remain. Lock identity must be canonical across working directories and processes sharing the same tracker worktree.

A lock needs bounded wait/timeout, owner diagnostics, safe release on normal exit, and a documented stale-lock recovery procedure that does not remove a live owner's lock based solely on elapsed time. Crashes can leave locks behind. Unsupported filesystems and network filesystem assumptions must be documented. Git commands operating on this worktree outside the library are not covered by its lock; detect unexpected Git/index changes where possible and fail safely.

Each mutation is a local transaction:

1. Acquire the lock and recover any interrupted transaction. Coordinate safely with any existing sync operation that the calling integration invokes.
2. Load and validate a consistent snapshot, including constraints involving related records.
3. Prepare the complete write set and a durable journal/manifest sufficient to either finish the transaction or restore the pre-transaction state.
4. Commit using a documented crash-safe protocol. Use unique temporary files, flush where supported, and atomic rename for individual files; atomic rename alone is not a multi-file transaction. Update derived indexes consistently or rebuild them from authoritative records after recovery.
5. Return success only after the local transaction is durable. Release the lock. A later push result is distinct from this local commit.

A recovery run must be idempotent and run before any data is served. If it cannot prove a safe recovery, return a structured error and preserve all artifacts for inspection. Do not silently overwrite malformed, missing, or unreadable event data; distinguish missing files from parse and I/O errors. No issue history may be replaced by an empty array on read failure.

Concurrent operations within one process must use the same coordination as separate processes. API reads return a locally consistent snapshot; an error during an operation leaves no partial visible semantic changes after recovery. Clearly document filesystem durability assumptions and handle disk-full, permission, and interrupted-write errors.

## 4. Authoritative data and merge strategy

The following is a possible future storage-format direction, not a requirement to redesign Git sync in this scope. Before adopting it, select and document a versioned authoritative format and assess compatibility with the existing pull and push operations:

- Treat issue, roadmap, milestone, and relationship records as authoritative. Give independently created records collision-resistant IDs and events stable unique IDs. Avoid relying on wall-clock time as a total order.
- Make indexes and other caches rebuildable from authoritative records, and keep machine-local derived files out of the tracked branch. `dependencies.json` cannot simply be discarded if it contains the only authoritative relationship state; migrate that state first. Preserve mention read state or explicitly define it as local/shared before changing its storage.
- Reduce conflict hot spots by keeping independent objects in separate tracked files. For concurrent changes to the same object, retain both versions as conflict material or implement an explicitly tested semantic merge; never accept generic textual JSON conflict resolution as proof that invariants hold.
- Event IDs alone do not define a safe event order. If concurrent events affect the same field or constraints, detect and surface a semantic conflict rather than silently selecting a winner. Independently added events may merge only when their semantics are defined and validated.
- A future semantic-merge design should rebuild indexes and validate references, levels, status categories, hierarchy, and the active dependency graph. Candidate-snapshot validation and conflict-resolution changes are outside the current pull/push scope.

A format migration must preserve existing history and IDs, and include dry-run, recoverable backup, interruption recovery, and validation. No file format should be claimed to be append-only or immutable unless those guarantees are actually implemented.

## 5. Git sync scope and freshness

Keep the current pull and push behavior unchanged. The intended calling workflow is to pull before making a change and attempt to push after writing, so writes are based on recent data and shared promptly. A successful local write and a successful push are distinct outcomes; a failed push must be visible and must not be presented as a failed local write that can safely be blindly retried.

**Current-code distinction:** `Tracker` methods do not call `pullWorktree` or `pushWorktree`; those are explicit functions exposed through the CLI and web sync routes. Therefore, do not claim that every API operation currently pulls or pushes. This specification does not add that behavior. If a consumer expects an automatic pull/write/push wrapper, identify where that consumer invokes it; any change to synchronization orchestration requires a separate decision.

Add a stale/unknown freshness indicator to consumers, including the web app. It must reflect only evidence actually available: a successful recent pull does not guarantee another machine has not since pushed. Show unpushed local work or push failure separately where known; distinguish a repository with no configured remote from offline or unknown freshness. Do not perform a hidden pull or change pull/push semantics solely to produce an indicator. Define the precise status API and persistence of last-known sync result during implementation.

Local concurrency hardening must not overwrite data or introduce partial local transactions when tracker operations overlap existing pull/push calls. The existing sync behavior and its conflict handling remain in place; detecting and reporting data-safety risks is in scope, but a new Git merge, retry, automatic publishing, or offline-write policy is not. Any issues discovered in current initialization and sync paths, including force-updating existing branch refs, should be documented separately and addressed only with an agreed scope.

## 6. Conflict handling and observability

Return structured errors with operation, branch, conflict kind, affected records/files where known, and actionable recovery guidance. Do not leak credentials. Supply diagnostics for: lock owner, pending transaction, tracker branch and remote, last successful fetch, local dirty/unpushed state, validation failures, and interrupted merges.

Provide a documented resolution procedure that preserves both sides. A `doctor` command may inspect and rebuild derived indexes; repairs that alter authoritative data require explicit user confirmation and a recoverable backup. No automatic repair may discard an event, issue, milestone, or relationship to make validation pass.

## 7. Acceptance and failure tests

Test actual multiple OS processes, not just concurrent promises:

- Hundreds of simultaneous creates, comments, issue updates, and relationship changes: every acknowledged event is present exactly once and indexes match authoritative data.
- Concurrent invalidating updates: local locking ensures at most one incompatible transaction succeeds. Reads never observe a partially applied write set.
- Kill processes at each transaction phase; restart and recover idempotently. Test malformed history, disk-full/write failures, stale/live locks, permission errors, and temp-file collisions. No corruption is silently converted to an empty log.
- Exercise two clones through a bare Git remote with independent edits, same-issue conflicts, and changes that jointly produce invalid relationships. Document current behavior and limitations; do not imply the unchanged sync implementation automatically resolves or rejects all semantic conflicts.
- Exercise the existing pull/push behavior with no remote, fetch and push failures, dirty worktree, unpushed commits, and external Git changes. Report observed limitations without changing sync semantics in this work.
- Surface stale or unknown freshness accurately and distinguish a successful local write from the outcome of any attempted push. Verify ordinary library calls do not gain hidden network operations.
- Rebuild indexes from authoritative records; verify milestones, status configuration, session references, relationships, and attribution survive migration and round trips.

## 8. Suggested delivery order

1. Specify result/error envelopes and implement diagnostics and fail-closed event handling.
2. Introduce canonical local locking, transactions, recovery, and multiprocessing tests while preserving the existing format.
3. Evaluate a merge-friendly authoritative format and rebuildable indexes separately; any migration must preserve compatibility and not silently change Git sync behavior.
4. Document actual sync invocation and limits; expose stale or unknown state in the CLI and web UI without altering pull/push behavior.
