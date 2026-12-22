# Migration and compatibility guide

This guide describes the current on-disk and API compatibility boundary. It is not a promise of distributed coordination or an automated rollback facility. Check `agt --help` for the installed CLI surface.

## `next` has been removed

The `agt next` command and the `Tracker.next()` API are not in the current CLI/API. Older scripts that used them must select work explicitly, for example with `agt list` and exact filters (`--status-category ready`, `--assignee`, and `--parentId`) and apply their own ranking/eligibility policy. Blockages are data; the current list command does not claim to recommend or reserve work. `--status open` is not a supported special filter: statuses are exact configured names.

## Statuses, categories, and nesting levels

Statuses are configurable names attached to each nesting level, and each name belongs to one category: `pending`, `ready`, or `closed`. Categories are classifications, not workflow gates or transition rules. A status can be set directly if configured for that issue's level; changing an issue does not automatically mutate another issue. `list --status` matches an exact status name; `list --status-category` matches a category.

Inspect configuration with `agt config view`. Update nesting labels and/or status categories with `agt config update --json '<object>'`. For example:

```bash
agt config update --json '{"nestingLevels":["epic","task"],"levelStatuses":[{"pending":["idea"],"ready":["todo","in-progress","done"],"closed":["closed"]},{"pending":["idea"],"ready":["todo","in-progress","done"],"closed":["closed"]}]}'
agt list --status-category ready
```

Configuration changes are validated against existing issues; they cannot invalidate current levels/statuses or silently reclassify a status. Configure levels/statuses before migrating legacy data if necessary. See [Hierarchy and blockages](./markdown/hierarchy-and-blockages.md).

A reparent/move must preserve the issue's existing numeric level. A move to a parent at a different depth is rejected; it does not recursively change levels of the moved issue or its descendants. Detach (`parentId: null`) is likewise valid only if the resulting depth is unchanged. Plan a sequence of same-depth moves if reorganizing a tree.

## Legacy tracker migration

Run a read-only validation first:

```bash
agt migrate
```

A valid dry run reports the source format version, inferred issue levels, and diagnostics without changing tracker data. If validation reports invalid data, resolve the reported inconsistency and rerun; do not treat a partial/invalid report as an apply plan.

Apply only after reviewing a valid dry run:

```bash
agt migrate --apply
```

Apply revalidates under the local tracker transaction lock, creates and verifies a local backup, and then writes level-assignment events, status-category index classification, and a format marker as a journaled transaction. The output includes the backup path. Keep that backup until the migrated tracker has been inspected and safely published. The backup is local and is not automatically pushed to Git.

There is no documented `agt migrate --rollback` command. The backup contains original files and a manifest, but restoring it is an operator recovery action: stop writers, preserve the current tracker and transaction/recovery artifacts, and follow the repository's recovery procedures or consult an administrator. Do not copy files over an active tracker or assume a backup restore reverses Git pushes, later edits, or concurrent work. If apply reports `COMMIT_OUTCOME_UNKNOWN`, do not restore the pre-migration backup or retry migration: the commit decision is one-way and recovery rolls forward. Follow [unknown commit outcome recovery](#unknown-commit-outcome-and-local-recovery). The backup does not provide distributed rollback or recover data that was already absent before migration.

## Session references and privacy

`agt sessions` stores references to external sessions on an issue; it does not fetch or validate the referenced session, and its help explicitly says URIs are never fetched. A URI, external session ID, and description are still stored as tracker data, included in events, and may be committed/pushed with the tracker. Do not put credentials, private prompts, or sensitive session contents in these fields. Removing a reference appends a removal event; it does not erase the earlier add event or its data from event history or Git history. Session references are references, not session transcripts or a privacy boundary.

## JavaScript API errors

Current public tracker methods commonly resolve to either their documented success value or an `AgentrackError` value (`T | AgentrackError`). They do not generally reject/throw for expected or caught operation errors. Check for the error before consuming a success-shaped value:

```ts
import { AgentrackError, Tracker } from "agentrack";

const result = await new Tracker().view(issueId);
if (result instanceof AgentrackError) {
  console.error(result.result, result.message);
} else {
  console.log(result.title);
}
```

This is not a blanket promise that arbitrary caller errors or every API surface can never throw. Use the specific method's declared return type; some newer methods have distinct shapes. A returned error also does not imply a push/pull or any synchronization attempt.

## Unknown commit outcome and local recovery

A transaction may return `COMMIT_OUTCOME_UNKNOWN` if the commit decision was durably written or may have been published, but immediate recovery could not finish. The error identifies the transaction ID, but its message does not include the journal path. In the JavaScript API it is an `AgentrackError` with `result === "COMMIT_OUTCOME_UNKNOWN"` and a `transactionId` property. CLI output includes the transaction ID in the error message.

**Do not retry the operation.** Once the commit decision exists, it is one-way: recovery rolls the transaction forward to its committed write set, not back to the old files. Some target files may already contain the new values while others do not. The failed call is not proof that its mutation is absent; the local change may complete during later recovery.

Preserve the journal and related local transaction artifacts in the tracker’s sibling local-metadata directory. Stop other writers and do not delete, edit, or restore over the journal or tracker files. Recovery and inspection must be coordinated under Agentrack's local tracker lock. Ordinary later tracker operations attempt pending transaction recovery under that lock before proceeding; they may finish the local change. Do not use a repeat of the original mutation as a recovery probe. If recovery continues to fail, keep the artifacts intact and give the transaction ID to an operator when seeking recovery assistance before further writes. This is local recovery, not distributed rollback or proof of remote publication.

`TRANSACTION_RECOVERY_REQUIRED` signals that recovery could not safely resolve the artifacts. Preserve them and the tracker files for inspection; do not delete the journal or invent a rollback. A failure known to have occurred before the commit decision is different: targets are not written before that decision. Do not infer this safer case from a generic error; use the specific error code and message.

A lock timeout is not proof that the owner is dead. Stop cooperating operations and inspect the lock owner metadata (hostname, PID, acquisition time and, where available, process-start identity). Confirm on the owning host that the exact owner is no longer running; PIDs can be reused, metadata can be missing, and remote hosts may be unreachable. If identity or liveness is uncertain, preserve the lock and seek operator assistance. Only after establishing that no owner or other cooperating process can still be active should an operator preserve the local metadata and remove the stale lock directory, leaving all journals intact for the next operation's recovery. Never remove a live lock or journal to force progress.

## Local writes, Git publication, and freshness

Tracker mutations are local operations. They do not mean changes have been pushed. `agt push` and `agt pull` are separate Git operations; inspect their result and errors. `agt sync-status` reads only locally recorded evidence and makes no network request. It can report the last recorded pull/push attempts and successes, but `freshness` is intentionally always `unknown`: historical success is not proof that the local checkout matches the remote now. Remote configuration can itself be unknown. If observation persistence fails, that is distinct from the Git operation's outcome. Do not infer publication from a local commit or local write.

Agentrack has local transaction/locking and recovery mechanisms for cooperating processes on the same local tracker. They rely on local filesystem rename, locking and flush behavior; directory fsync support varies by platform and filesystem, and some unsupported directory sync errors are tolerated. Network filesystems and external Git or filesystem operations are outside these guarantees. Fault-injection tests are not proof of durability under real power loss or storage failure. These mechanisms do not coordinate independent machines, prevent non-cooperating writers, establish a distributed lock, or guarantee conflict-free concurrent Git pushes. Pull/push behavior remains Git-based; plan for normal Git failure/conflict cases and verify results.

## History and attribution limits

Event authors are attribution labels resolved from the configured auth mode/token or explicit author override. Tokens and user records are not a security boundary against someone with filesystem or repository access. Event files can be edited or deleted, issue deletion removes event history, and Git history can be rewritten; event history is not immutable, tamper-proof, or independently verified proof of who acted. Keep credentials and sensitive content out of the tracker.

## Initialization and races

`agt init` checks for existing initialization and avoids overwriting an initialized destination in the ordinary cooperating path. Plain-directory initialization uses a local lock for cooperating initializers and publishes a staged directory by rename. An external, non-cooperating process can still race the existence check and rename; this is not an absolute no-overwrite guarantee. Git/worktree initialization also depends on external Git state and is not a distributed initialization protocol. If init reports an existing or incomplete destination, inspect and preserve it rather than deleting it automatically.

## Documentation follow-up

The files under `docs/markdown/` and the root `README.md` have been reviewed for the current CLI/API behavior covered here. `CLAUDE.md` and other project guidance are outside this documentation pass. This guide does not verify every roadmap, milestone, webapp, or deployment behavior; consult the relevant command help and API reference for those surfaces.
