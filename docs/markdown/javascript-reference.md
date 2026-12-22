# JavaScript reference

Agentrack provides a programmatic JavaScript/TypeScript API via the `Tracker` class and a set of standalone worktree functions. This page documents every public export from the `agentrack` package.

## Installation

```bash
npm install agentrack
```

```javascript
import { AgentrackError, Tracker } from "agentrack";
```

## Tracker class

The `Tracker` class is the primary interface for interacting with agentrack programmatically.

### Constructor

```javascript
new Tracker(cwd?: string)
```

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `cwd` | string | `process.cwd()` | Base directory for resolving `.agentrack/` |

The constructor does not perform any I/O. It stores the `cwd` and resolves the tracker directory by walking up from that directory when methods are called. `Tracker.init()` initializes a plain local tracker directory; it does not create or mount a Git worktree. Unless a snippet checks its result, examples below assume the operation succeeds; public operations can return `AgentrackError`.

```javascript
const tracker = new Tracker(); // uses process.cwd()
const tracker = new Tracker("/path/to/project"); // explicit path
```

### Setup

#### `init(dirName?)`

Initialize a plain local agentrack tracker directory. `dirName` optionally selects the directory name; the default is `.agentrack`. This does not initialize Git worktree storage.

```javascript
const result = await tracker.init();
```

**Return type:** `Promise<Extract<InitResult, { result: "OK" }> | AgentrackError>`

```typescript
type InitResult = { result: "OK"; path: string } | AgentrackError;
```

**Example:**

```javascript
const result = await tracker.init();
if (result instanceof AgentrackError) {
  console.error(result.result, result.message);
} else {
  console.log("Initialized at", result.path);
}
```

### Configuration

`configurationView()` returns `ConfigurationViewResult` (`ConfigFile | AgentrackError`). `configurationUpdate(changes)` returns `ConfigurationUpdateResult` (`{ result: "OK" } | AgentrackError`). The update accepts `nestingLevels` and `levelStatuses`; status names are configurable per level, with categories `pending`, `ready`, and `closed`. Use the returned error check described below; do not assume configuration operations throw.

### Issues

#### `create(params)`

Create a new issue.

```javascript
const created = await tracker.create({
  title: "Fix login bug",
  description: "SSO login returns 500 error",
  assignee: "alice",
  tags: ["bug", "auth"],
  status: "todo",
  priority: 2,
  parentId: null,
});
if (created instanceof AgentrackError) {
  console.error(created.result, created.message);
} else {
  console.log("Created", created.id);
}
```

**Parameters:** `CreateParams`

| Field | Type | Default | Required | Description |
|-------|------|---------|----------|-------------|
| `title` | string | -- | Yes | Issue title |
| `description` | string | `""` | No | Detailed description |
| `assignee` | string | `null` | No | Assigned user |
| `tags` | string[] | `[]` | No | Tags for categorization |
| `status` | IssueStatus | `"idea"` | No | Initial status |
| `priority` | 1 \| 2 \| 3 \| 4 \| 5 | `3` | No | Urgency level |
| `parentId` | string \| null | `null` | No | Parent issue ID |
| `path` | string | auto | No | Custom file path (relative to tracker dir) |
| `author` | string | resolved | No | Override author |

**Return type:** `CreateResult`

```typescript
type CreateResult = { id: IssueId } | AgentrackError;
```

#### `update(id, params)`

Update an existing issue. At least one field must be provided.

```javascript
await tracker.update("m1x2k9ab", {
  status: "in-progress",
  assignee: "bob",
});
```

**Parameters:** `id: IssueId`, `params: UpdateParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `title` | string | No | New title |
| `description` | string | No | New description |
| `status` | IssueStatus | No | New status |
| `assignee` | string \| null | No | New assignee (`null` to clear) |
| `tags` | string[] | No | New tags (replaces existing) |
| `priority` | 1 \| 2 \| 3 \| 4 \| 5 | No | New priority |
| `parentId` | string \| null | No | New parent (`null` to detach) |
| `author` | string | No | Override author |

**Return type:** `UpdateResult`

```typescript
type UpdateResult = { result: "OK" } | AgentrackError;
```

#### `list(params?)`

List issues with optional filters. Returns items from the index (fast lookup).

```javascript
const issues = await tracker.list({
  statusCategory: "ready",
  assignee: "alice",
  tags: ["bug"],
});
```

**Parameters:** `params?: ListParams`

| Field | Type | Description |
|-------|------|-------------|
| `status` | IssueStatus | Filter by exact configured status name. |
| `statusCategory` | `"pending"` \| `"ready"` \| `"closed"` | Filter by configured status category. |
| `assignee` | string | Filter by assignee |
| `tags` | string[] | AND filter -- issue must have ALL tags |
| `parentId` | string \| null | Filter by parent. `null` = top-level only. |

**Return type:** `ListResult` -- an array of `IndexEntry` objects:

```typescript
interface IndexEntry {
  id: IssueId;
  title: string;
  path: string; // relative to the tracker directory
  status: IssueStatus;
  assignee: string | null;
  parentId: IssueId | null;
  tags: string[];
  priority: 1 | 2 | 3 | 4 | 5;
}
```

Results are sorted by priority ascending, impact score descending, then issue ID ascending.

#### `view(id)`

View the computed state of an issue by replaying its event log.

```javascript
const issue = await tracker.view("m1x2k9ab");
```

**Parameters:** `id: IssueId`

**Return type:** `ViewResult`

```typescript
type ViewResult = ComputedIssue | AgentrackError;

interface ComputedIssue {
  id: IssueId;
  title: string;
  description: string;
  status: IssueStatus;
  assignee: string | null;
  parentId: IssueId | null;
  tags: string[];
  priority: 1 | 2 | 3 | 4 | 5;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}
```

#### `history(id)`

Retrieve the raw event log for an issue.

```javascript
const events = await tracker.history("m1x2k9ab");
```

**Parameters:** `id: IssueId`

**Return type:** `HistoryResult`

```typescript
type HistoryResult = Event[] | AgentrackError;
```

Each event has:

```typescript
interface Event {
  timestamp: string;   // ISO 8601
  type: string;        // "creation", "update", "comment", etc.
  author: string;
  content?: any;       // Varies by event type
}
```

#### Events

`eventsList(id, params?)` returns `EventsListResult` (`Event[] | AgentrackError`); optional `type` filters by exact event type. `eventsAdd(id, params)` appends a custom event, returning `EventsAddResult` (`{ result: "OK" } | AgentrackError`). Input is `{ type: string, content: Record<string, unknown>, author?: string }`; reserved event types cannot be used for custom events. `history(id)` remains as a deprecated alias returning the same shape as `eventsList(id)`.

#### Roadmaps and milestones

Roadmap and milestone methods return their record(s), `void`, or `AgentrackError` as shown by their corresponding exported result type shapes:
`roadmapsCreate({ title, token? })`, `roadmapsView(id, token?)`, `roadmapsList(token?)`, `roadmapsUpdate(id, { title, token? })`, `roadmapsDelete(id, token?)`; and `milestonesCreate(input)`, `milestonesView(id, token?)`, `milestonesList({ roadmapId?, token? })`, `milestonesUpdate(id, changes)`, `milestonesDelete(id, token?)`, `milestonesRemainingWork(id, token?)`.

A milestone input has `title`, `roadmapId`, optional `description`, `targetCompletionDate` (`YYYY-MM-DD` or `null`), `triggerIssueId`, `assignee`, and `token`. Its computed status is `idea | goal | completed`; a closed-category trigger yields completed. `RemainingWorkResult` includes the milestone and dependency graph. These methods return promises and operational failures as `AgentrackError` values.

#### Session references

`sessionReferencesAdd(issueId, input)` returns `SessionReference | AgentrackError`; `sessionReferencesList(issueId)` returns `SessionReference[] | AgentrackError`; `sessionReferencesRemove(issueId, referenceId, author?)` returns `void | AgentrackError`. Input fields are `provider`, `externalSessionId`, and optional absolute `uri`, `description`, and `author`. Treat session identifiers and URIs as potentially sensitive data.

#### Removed `next()`

`Tracker.next()` and the `NextResult` type are not part of the current API or package exports. Callers must select issues using supported list filters and implement any recommendation policy themselves. See [Migration and compatibility](../migration-guide.md#next-has-been-removed).

#### `issueDelete(id, params?)`

Hard-delete one issue. Deletion is rejected while children or blockage edges reference it; remove those references and reparent or separately delete children first.

```javascript
const { deletedIds } = await tracker.issueDelete("m1x2k9ab");
console.log(`Deleted ${deletedIds.length} issue(s)`);
```

**Parameters:** `id: IssueId`, `params?: IssueDeleteParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `author` | string | No | Override author |

**Return type:** `IssueDeleteResult`

```typescript
type IssueDeleteResult =
  | { result: "OK"; deletedIds: IssueId[] }
  | AgentrackError;
```

**Notes:**
- Hard delete — the event file is removed from disk, not just marked deleted.
- Deletion is rejected while the issue has children, active or resolved blockage edges, or milestone trigger references. Remove these references explicitly first; children must be reparented or deleted individually.
- On success, `deletedIds` contains only the deleted issue ID. Its event file and mentions are removed, and indexes are updated.
- Returns an `AgentrackError` for missing issues, an uninitialized tracker, or other reported operation failures; check the result before using success fields.
- Requires write authentication.

### Comments

#### `commentsAdd(id, params)`

Add a comment to an issue.

```javascript
const { commentId } = await tracker.commentsAdd("m1x2k9ab", {
  content: "Found the root cause: expired SSO certificate",
});
```

**Parameters:** `id: IssueId`, `params: CommentAddParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `content` | string | Yes | Comment text |
| `author` | string | No | Override author |

**Return type:** `CommentAddResult`

```typescript
type CommentAddResult = { result: "OK"; commentId: CommentId } | AgentrackError;
```

#### `commentsUpdate(id, commentId, params)`

Edit an existing comment. Appends a `comment-update` event.

```javascript
await tracker.commentsUpdate("m1x2k9ab", "c1a2b3d4", {
  content: "Updated: the root cause was a configuration error",
});
```

**Parameters:** `id: IssueId`, `commentId: CommentId`, `params: CommentUpdateParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `content` | string | Yes | New comment text |
| `author` | string | No | Override author |

**Return type:** `CommentUpdateResult`

```typescript
type CommentUpdateResult = { result: "OK" } | AgentrackError;
```

#### `commentsDelete(id, commentId, params?)`

Delete a comment. Appends a `comment-delete` event. The comment is excluded from future list output.

```javascript
await tracker.commentsDelete("m1x2k9ab", "c1a2b3d4");
```

**Parameters:** `id: IssueId`, `commentId: CommentId`, `params?: CommentDeleteParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `author` | string | No | Override author |

**Return type:** `CommentDeleteResult`

```typescript
type CommentDeleteResult = { result: "OK" } | AgentrackError;
```

#### `commentsList(id)`

List all active (non-deleted) comments for an issue, with edits applied.

```javascript
const comments = await tracker.commentsList("m1x2k9ab");
```

**Parameters:** `id: IssueId`

**Return type:** `CommentsListResult`

```typescript
type CommentsListResult = ComputedComment[] | AgentrackError;

interface ComputedComment {
  id: CommentId;
  author: string;
  content: string;
  timestamp: string;     // ISO 8601
  editedAt: string | null; // ISO 8601, or null if never edited
}
```

### Blockages

#### `blockagesAdd(blockedId, params)`

Block an issue by one or more other issues. The operation is atomic -- if cycle detection fails for any blocker, no changes are written.

```javascript
await tracker.blockagesAdd("feature-x", {
  blockerIds: ["infra-setup", "db-migration"],
});
```

**Parameters:** `blockedId: IssueId`, `params: BlockagesAddParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `blockerIds` | IssueId[] | Yes | IDs of the blocking issues |
| `author` | string | No | Override author |

**Return type:** `BlockagesAddResult`

```typescript
type BlockagesAddResult = { result: "OK" } | AgentrackError;
```

#### `blockagesResolve(blockedId, params)`

Explicitly mark one or more blockages as resolved. Status updates do not resolve blockages automatically; resolved entries remain in the index.

```javascript
await tracker.blockagesResolve("feature-x", {
  blockerIds: ["infra-setup"],
});
```

**Parameters:** `blockedId: IssueId`, `params: BlockagesResolveParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `blockerIds` | IssueId[] | Yes | IDs of the blockers to resolve |
| `author` | string | No | Override author |

**Return type:** `BlockagesResolveResult`

```typescript
type BlockagesResolveResult = { result: "OK" } | AgentrackError;
```

#### `blockagesDelete(blockedId, params)`

Remove blockages entirely from the dependency index. A `blockage-deleted` event is appended to the blocked issue's event file.

```javascript
await tracker.blockagesDelete("feature-x", {
  blockerIds: ["wrong-id"],
});
```

**Parameters:** `blockedId: IssueId`, `params: BlockagesDeleteParams`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `blockerIds` | IssueId[] | Yes | IDs of the blockers to delete |
| `author` | string | No | Override author |

**Return type:** `BlockagesDeleteResult`

```typescript
type BlockagesDeleteResult = { result: "OK" } | AgentrackError;
```

#### `blockagesList(id)`

List all blockages for an issue -- both what blocks it and what it blocks.

```javascript
const info = await tracker.blockagesList("feature-x");
console.log(info.blockedBy); // what blocks this issue
console.log(info.blocks);    // what this issue blocks
```

**Parameters:** `id: IssueId`

**Return type:** `BlockagesListResult`

```typescript
type BlockagesListResult = BlockageInfo | AgentrackError;

interface BlockageInfo {
  issueId: IssueId;
  blockedBy: Array<{ blockerId: IssueId; status: "active" | "resolved" }>;
  blocks: Array<{ blockedId: IssueId; status: "active" | "resolved" }>;
}
```

### Users

#### `usersRegister(name)`

Register a new user and receive a token.

```javascript
const { name, token } = await tracker.usersRegister("alice");
console.log(`Token for ${name}: ${token}`);
```

**Parameters:** `name: string`

**Return type:** `UsersRegisterResult`

```typescript
type UsersRegisterResult =
  | { result: "OK"; name: string; token: string }
  | { result: "USER_ALREADY_EXISTS"; message: string }
```

#### `usersList()`

List all registered users. Tokens are never included.

```javascript
const users = await tracker.usersList();
```

**Return type:** `UsersListResult`

```typescript
type UsersListResult = UserInfo[];

interface UserInfo {
  name: string;
  registeredAt: string; // ISO 8601
}
```

#### `usersRevoke(name)`

Revoke a user's token, removing their ability to authenticate.

```javascript
await tracker.usersRevoke("bob");
```

**Parameters:** `name: string`

**Return type:** `UsersRevokeResult`

```typescript
type UsersRevokeResult =
  | { result: "OK" }
  | { result: "USER_NOT_FOUND"; message: string }
```

#### `usersRegenerate(name)`

Generate a new token for an existing user. The old token is invalidated.

```javascript
const { token } = await tracker.usersRegenerate("alice");
```

**Parameters:** `name: string`

**Return type:** `UsersRegenerateResult`

```typescript
type UsersRegenerateResult =
  | { result: "OK"; name: string; token: string }
  | { result: "USER_NOT_FOUND"; message: string }
  | { result: "INVALID_TOKEN"; message: string }
```

### Mentions

When a comment contains `@username` for a registered user, a mention is automatically created. Mentions are stored in `mentions.json` keyed by the mentioned user, and each mention tracks read/unread status.

#### `mentionsList(userName, options?)`

List mentions for a given user. Returns mentions sorted by `createdAt` descending (newest first).

```javascript
const mentions = await tracker.mentionsList("alice");
// Only unread mentions by default

const allMentions = await tracker.mentionsList("alice", {
  includeReads: true,
});
```

**Parameters:** `userName: string`, `options?: { includeReads?: boolean }`

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `includeReads` | boolean | `false` | Include read mentions alongside unread |

**Return type:** `MentionsListResult`

```typescript
type MentionsListResult = MentionResult[] | AgentrackError;

interface MentionResult {
  id: string;
  mentionedBy: string;
  issueId: string;
  commentId: string;
  createdAt: string;  // ISO 8601
  isRead: boolean;
}
```

#### `mentionsView(mentionId)`

View a single mention with full context -- includes the mention entry, the comment content, and the issue title.

```javascript
const view = await tracker.mentionsView("mn3k8x2a");
console.log(view.comment.content);  // The comment that triggered the mention
console.log(view.issue.title);      // The issue where the comment was posted
```

**Parameters:** `mentionId: string`

**Return type:** `MentionsViewResult`

```typescript
type MentionsViewResult = MentionViewResult | AgentrackError;

interface MentionViewResult {
  mention: MentionEntry;
  comment: {
    id: string;
    author: string;
    content: string;
    timestamp: string;    // ISO 8601
    editedAt?: string;    // ISO 8601
  };
  issue: {
    id: string;
    title: string;
  };
}
```

#### `mentionsRead(mentionId)`

Mark a mention as read. Only the mentioned user can perform this action -- the authenticated user must match the mentioned user.

```javascript
await tracker.mentionsRead("mn3k8x2a");
```

**Parameters:** `mentionId: string`

**Return type:** `MentionsReadResult`

```typescript
type MentionsReadResult = { result: "OK" } | AgentrackError;
```

**Notes:**
- Requires authentication. Returns `MENTION_ACCESS_DENIED` if the authenticated user is not the mentioned user.

#### `mentionsUnread(mentionId)`

Mark a mention as unread. Only the mentioned user can perform this action.

```javascript
await tracker.mentionsUnread("mn3k8x2a");
```

**Parameters:** `mentionId: string`

**Return type:** `MentionsUnreadResult`

```typescript
type MentionsUnreadResult = { result: "OK" } | AgentrackError;
```

**Notes:**
- Requires authentication. Returns `MENTION_ACCESS_DENIED` if the authenticated user is not the mentioned user.

#### `mentionsRebuild()`

Rebuild the entire mentions index from scratch by scanning all issue event files and re-extracting mentions from all non-deleted comments. Useful for fixing index corruption.

```javascript
const { mentionCount } = await tracker.mentionsRebuild();
console.log(`Rebuilt ${mentionCount} mentions`);
```

**Return type:** `MentionsRebuildResult`

```typescript
type MentionsRebuildResult = { result: "OK"; mentionCount: number } | AgentrackError;
```

**Notes:**
- No authentication required (system operation).
- Clears the existing index and rebuilds from scratch.

## Worktree and branch functions

These standalone exports manage Git-backed tracker storage. They are independent of `Tracker.init()`, which initializes plain local storage. All worktree helpers below are synchronous. Operational/validation failures are returned as `AgentrackError` values, not thrown by the public helper boundary; still handle unexpected caller/runtime exceptions in application code.

### `pushWorktree(cwd, message?, options?)` and `pullWorktree(cwd, options?)`

Push stages and commits local changes, then attempts publication when a remote is configured. A successful local commit is not itself proof of publication. Pull performs the existing Git pull. `cwd` may be the project root or tracker data directory; options override pointer-file discovery.

```javascript
import { AgentrackError, pushWorktree } from "agentrack";

const result = pushWorktree(process.cwd());
if (result instanceof AgentrackError) {
  console.error(result.result, result.message);
} else {
  console.log({ localCommit: result.localCommit, published: result.published });
}
```

`pushWorktree` returns `WorktreeSyncResult` (`WorktreeSyncSuccess | AgentrackError`); success includes `synced`, optional `commitCount`, `localCommit`, `published`, `message`, and/or `observationError`. `pullWorktree` returns `WorktreePullResult`; success includes `updated`, optional `localCommit`, `warning`, and/or `observationError`. These are result values, not promises.

Parameters: `cwd: string`, optional `message: string`, and optional `options: WorktreeOptions` for push; pull accepts `cwd` and optional options.

### Initialization and inspection helpers

`initWorktree(cwd, options?)`, `initFreshWorktree(cwd, options?)`, and `initJoinWorktree(cwd, options?)` return `WorktreeInitResult` (`WorktreeInitSuccess | AgentrackError`). Success is either `{ scenario: "fresh", path, published, remote }` or `{ scenario: "join" | "already_initialized", path }`. `initWorktree` selects the scenario; fresh initialization may have created a local branch without confirming publication (`published: false`). These are sync functions and are not called by `Tracker.init()`.

`detectInitScenario(cwd, options?)` returns `"fresh" | "join" | AgentrackError`. `isWorktreeInitialized(cwd, options?)` returns `boolean | AgentrackError`. `commitGitignoreChange(cwd, dir?)` and `commitWorktreeData(cwd, message, options?)` return `void | AgentrackError`. Check returned errors for each helper.

`normalizeBranchName(input)` returns `WorktreeOptions | AgentrackError`; `defaultWorktreeOptions()` returns default options; `dirFromBranch(branch)` derives a directory name. `readBranchPointer(dir)` returns `string | null | AgentrackError`, `writeBranchPointer(dir, branch)` returns `void | AgentrackError`, and `resolveWorktreeOptions(cwd)` returns `WorktreeOptions | AgentrackError`.

`SyncStatusStore(worktreePath, branch)` is also exported. Its `read()`, `recordPull(input)`, and `recordPush(input)` methods return `Promise<SyncStatus | AgentrackError>`. Status is local evidence only: reads do not inspect Git or contact a remote, and freshness is always reported as unknown. Constructor argument validation can throw.

### Migration helpers

`dryRunMigration(cwd, options?)` and `applyMigration(cwd, options?)` are exported and return `MigrationDryRunResult` and `MigrationApplyResult` respectively (success result or `AgentrackError`, optionally with validation diagnostics). Dry run validates and reports source version, issue levels, and diagnostics without applying the migration. Apply performs the explicit migration and may create a backup; `MigrationOptions` has optional `timeoutMs` and `retryMs`. Review/retain backups as sensitive local tracker data. These helpers do not run automatically during initialization.

```typescript
interface WorktreeOptions { branch: string; dir: string }
const DEFAULT_BRANCH = "_agentrack";
const DEFAULT_DIR = ".agentrack";
// WORKTREE_BRANCH and WORKTREE_DIR are backwards-compatible aliases.
```

## Exported types

Agentrack exports these documented consumer-facing TypeScript types. This list is representative, not an exhaustive listing of every lower-level data/event type; consult the package declarations for the full export surface. Import types as follows:

```typescript
import type {
  // Core types
  IssueId,
  IssueStatus,
  IssueProperties,
  ComputedIssue,
  AgentrackError,

  // API params and results
  ConfigurationUpdateResult,
  ConfigurationViewResult,
  EventsAddParams,
  EventsAddResult,
  EventsListParams,
  EventsListResult,
  CreateParams,
  CreateResult,
  UpdateParams,
  UpdateResult,
  ListParams,
  ListResult,
  ViewResult,
  HistoryResult,
  InitResult,
  IssueDeleteParams,
  IssueDeleteResult,

  // Comments
  CommentAddParams,
  CommentAddResult,
  CommentUpdateParams,
  CommentUpdateResult,
  CommentDeleteParams,
  CommentDeleteResult,
  CommentsListResult,
  ComputedComment,
  CommentId,

  // Blockages
  BlockagesAddParams,
  BlockagesAddResult,
  BlockagesResolveParams,
  BlockagesResolveResult,
  BlockagesDeleteParams,
  BlockagesDeleteResult,
  BlockagesListResult,
  BlockageInfo,

  // Users
  UsersRegisterResult,
  UsersListResult,
  UsersRevokeResult,
  UsersRegenerateResult,
  UserInfo,

  // Mentions
  MentionsListResult,
  MentionsViewResult,
  MentionsReadResult,
  MentionsUnreadResult,
  MentionsRebuildResult,
  MentionResult,
  MentionEntry,
  MentionViewResult,

  // Roadmaps, milestones, session references and sync evidence
  RoadmapRecord,
  MilestoneRecord,
  MilestoneCreateInput,
  MilestoneUpdateInput,
  RemainingWorkResult,
  SessionReference,
  SessionReferenceInput,
  SyncStatus,
  SyncOperationEvidence,
  SyncRecordInput,
  SyncOutcome,
  RemoteObservation,
  MigrationOptions,
  MigrationDryRunResult,
  MigrationApplyResult,

  // Worktree / branch
  WorktreeOptions,
  WorktreeInitResult,
  WorktreeSyncResult,
  WorktreePullResult,

  // Events
  Event,
  CreationEvent,
  UpdateEvent,
  CommentEvent,
  CommentUpdateEvent,
  CommentDeleteEvent,
  BlockageAddedEvent,
  BlockageResolvedEvent,
  BlockageDeletedEvent,
  BlockageEntry,

  // Index, configuration and persisted data
  IndexEntry,
  IndexFile,
  ConfigFile,
  LevelStatusConfig,
  StatusCategory,
  DependenciesFile,
  UsersFile,

  // Additional public event types
  CustomEvent,
  LevelAssignedEvent,
} from "agentrack";
```

## Error handling

Many current tracker methods return either a success value or an `AgentrackError` value (`T | AgentrackError`) rather than throwing for operation failures. Check the documented result type before using success fields. This is not a guarantee that every surface or caller error can never throw. Example:

```javascript
const issue = await tracker.view("nonexistent");
if (issue instanceof AgentrackError) {
  // It's an error
  console.error(issue.result);   // Error code, e.g. "NOT_FOUND"
  console.error(issue.message);  // Human-readable message
} else {
  // It's a ComputedIssue
  console.log(issue.title);
}
```

Common error codes:

| Code | Meaning |
|------|---------|
| `NOT_FOUND` | Issue ID doesn't exist |
| `NOT_INITIALIZED` | Tracker not initialized |
| `TOKEN_REQUIRED` | Auth mode requires a token |
| `INVALID_TOKEN` | Token doesn't match any user |
| `MENTION_NOT_FOUND` | Mention ID doesn't exist |
| `MENTION_ACCESS_DENIED` | Authenticated user is not the mentioned user |
| `COMMIT_OUTCOME_UNKNOWN` | Commit decision is durable or may have been published, but recovery did not finish. Do not retry; preserve the journal and recover under the local tracker lock. |
| `TRANSACTION_RECOVERY_REQUIRED` | A transaction journal needs inspection/recovery before retrying. Preserve it and follow the recovery guidance. |

For this error, the returned `AgentrackError` also exposes `transactionId`; its message does not include the local journal path. The operation may complete locally during later roll-forward recovery, so a failed call does not prove its mutation is absent. See [Unknown commit outcome and local recovery](../migration-guide.md#unknown-commit-outcome-and-local-recovery).

## See also

- [Overview](./overview.md) -- What agentrack is and how to use it
- [Getting started](./getting-started.md) -- Your first session with the JavaScript API
- [Migration and compatibility guide](../migration-guide.md) -- API error values and current compatibility limits
- [CLI reference](./cli-reference.md) -- The `agt` command-line tool
- [The issue object](./issue-object.md) -- Issue properties and event sourcing
- [Authentication](./authentication.md) -- Token-based auth modes
