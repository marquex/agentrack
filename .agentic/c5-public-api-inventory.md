# C5 public API and consumer inventory

Audit snapshot: current working tree, following `library-vision-refactor-completion.md` C5. This is a compact audit map, not an API guarantee beyond the declarations. Operational boundary convention: result is the documented success payload (including `void`, arrays, `null`, or booleans where noted) **or `AgentrackError`**; callers must discriminate errors before treating success. `AgentrackError` carries `result`, `message`, and `exitCode`. Constructors and exported pure constants/types do no I/O.

## Barrel value exports (`packages/library/src/index.ts`)

| Export(s) | Success / error contract | Evidence and consumers |
|---|---|---|
| `AgentrackError` | Error value class: `result`, human message, `exitCode`; `TransactionRecoveryError` is not barrel-exported | `core/public-api-boundary.test.ts`; CLI `cli/output.ts`, web `server/utils/responses.ts` |
| `withPublicErrors`, `withPublicErrorsAsync`, `UNEXPECTED_PUBLIC_ERROR` | Sync/async operation result or translated `AgentrackError`; constant is frozen descriptor | `core/public-errors.test.ts`, boundary tests; internal Tracker wrapper and library consumers |
| `Tracker` | Constructor is I/O-free. Each operation below returns a typed success or `AgentrackError`; no `next` method | `core/c5-public-api-audit.test.ts`, `core/public-api-boundary.test.ts`, all Tracker tests; CLI and web server are principal consumers |
| `dryRunMigration`, `applyMigration` | migration dry-run/apply success object or `AgentrackError` | boundary/migration tests; CLI `commands/migrate.ts`; no web route |
| Branch constants `DEFAULT_BRANCH`, `DEFAULT_DIR` | pure string constants | branch-config tests; CLI init and web tracker path setup |
| `normalizeBranchName` | `{branch,dir}` or `AgentrackError` | boundary and branch-config tests; CLI init |
| `resolveWorktreeOptions`, `defaultWorktreeOptions`, `dirFromBranch` | resolved options or `AgentrackError`; defaults/path conversion are pure | branch-config tests; CLI init and web server |
| `readBranchPointer` | branch string, `null` when absent, or `AgentrackError` | public-api-boundary tests; CLI init |
| `writeBranchPointer` | `void` or `AgentrackError` | public-api-boundary tests; CLI init |
| Worktree constants `WORKTREE_BRANCH`, `WORKTREE_DIR` | pure string constants (aliases of defaults) | barrel test; CLI init and web server |
| `detectInitScenario` | `"fresh" | "join"` or `AgentrackError` | worktree and boundary tests; CLI init |
| `initFreshWorktree`, `initJoinWorktree`, `initWorktree` | `WorktreeInitResult` success evidence or `AgentrackError` | boundary tests, `e2e/init.test.ts`; CLI init, web `routes/tracker-init.ts` |
| `isWorktreeInitialized` | boolean or `AgentrackError` | boundary tests; CLI init |
| `pullWorktree` | pull success/evidence (or success plus warning) or typed `AgentrackError` | boundary and sync-characterization tests; CLI pull and web sync route |
| `pushWorktree` | sync success/evidence or typed `AgentrackError` | boundary and sync-characterization tests; CLI push and web sync route |
| `commitGitignoreChange`, `commitWorktreeData` | `void` or `AgentrackError` | boundary tests; worktree initialization/sync implementation |
| `SyncStatusStore` | instance methods `read`, `recordPull`, `recordPush` return local status/void or `AgentrackError`; no network access | `core/sync-status.test.ts`, boundary, `e2e/sync-characterization.test.ts`; CLI `sync-status`, web sync route |
| `resolveTrackerDir` | path string, `null` when absent, or `AgentrackError` | boundary tests; CLI and web server setup |
| `RESERVED_EVENT_TYPES`, `isReservedEventType` | frozen/read-only reserved-type data and boolean predicate; pure | events tests; Tracker validation and CLI event command |

## Public type exports

All are type-only and have no runtime behavior. `types/index.ts`, `types/api.ts`, `types/issue.ts`, `types/event.ts`, `types/config.ts`, `types/dependency.ts`, `types/mention.ts`, `types/index-file.ts`, `types/user.ts` define the underlying shapes.

| Group | Exported names / shape | Test/consumer evidence |
|---|---|---|
| Roadmaps/milestones | `RoadmapRecord`, `MilestoneRecord`, `MilestoneCreateInput`, `MilestoneUpdateInput`, `RemainingWorkResult` | `core/roadmaps.test.ts`, `core/p4-completion-regressions.test.ts`, CLI roadmaps/milestones and web routes |
| Session references | `SessionReference`, `SessionReferenceInput` | `core/session-references.test.ts`, P4 CLI/privacy tests, CLI sessions and web sessions route |
| Sync | `SyncStatus`, `SyncOperationEvidence`, `SyncRecordInput`, `SyncOutcome`, `RemoteObservation` | `core/sync-status.test.ts`, CLI sync-status and web sync API |
| Issue/config/event/index/user domain | `BlockageAddedEvent`, `BlockageDeletedEvent`, `BlockageEntry`, `BlockageInfo`, `BlockageResolvedEvent`, `CommentDeleteEvent`, `CommentEvent`, `CommentId`, `CommentUpdateEvent`, `ComputedComment`, `ComputedIssue`, `ConfigFile`, `CreationEvent`, `CustomEvent`, `DependenciesFile`, `Event`, `IndexEntry`, `IndexFile`, `IssueId`, `IssueProperties`, `IssueStatus`, `LevelAssignedEvent`, `LevelStatusConfig`, `MentionEntry`, `MentionResult`, `MentionViewResult`, `MentionsFile`, `ReservedEventType`, `StatusCategory`, `UpdateEvent`, `UserEntry`, `UserInfo`, `UsersFile` | Core event/config/tracker suites; CLI commands and web routes/components consume these concepts |
| Runtime event helpers | `RESERVED_EVENT_TYPES`, `isReservedEventType` (see value table) | events tests |
| Tracker request/results | `BlockagesAddParams/Result`, `BlockagesDeleteParams/Result`, `BlockagesListResult`, `BlockagesResolveParams/Result`; `CommentAddParams/Result`, `CommentDeleteParams/Result`, `CommentUpdateParams/Result`, `CommentsListResult`; `ConfigurationUpdateResult`, `ConfigurationViewResult`; `CreateParams/Result`; `EventsAddParams/Result`, `EventsListParams/Result`, `HistoryResult`; `InitResult`; `IssueDeleteParams/Result`; `ListParams/Result`; `MentionsListResult`, `MentionsReadResult`, `MentionsRebuildResult`, `MentionsUnreadResult`, `MentionsViewResult`; `UpdateParams/Result`; `UsersListResult`, `UsersRegenerateParams/Result`, `UsersRegisterResult`, `UsersRevokeResult`, `ViewResult`; `WorktreeInitResult`, `WorktreePullResult`, `WorktreeSyncResult` | Shapes in `types/api.ts`; relevant Tracker suites, `core/public-api-boundary.test.ts`, CLI tests and web response tests |

## Tracker operation groups

Each listed method uses its corresponding named result type in `types/api.ts` unless noted. Every result type is a success shape/array/void unioned with `AgentrackError`. File-backed methods also have missing/uninitialized, validation, authorization, authoritative-data, and I/O error paths. Evidence names point to targeted suites; broad suite runs are supporting but not a substitute for per-boundary negative tests.

| Group / methods | Success shape | Test evidence | CLI / web consumers |
|---|---|---|---|
| Initialization/config: `init`, `configurationView`, `configurationUpdate` | init `{result:"OK",path}`, config value, `{result:"OK"}` | `tracker-init.test.ts`, `tracker-levels.test.ts`, boundary; CLI init/config, web config/init |
| Issue CRUD/read: `create`, `list`, `view`, `update`, `issueDelete` | create `{id}`, list `IndexEntry[]`, view `ComputedIssue`, update `{result:"OK"}`, delete declared deletion result | `tracker-crud`, `tracker-errors`, `tracker-delete`, `c2-c3-completion-review`, boundary; CLI create/list/view/update/delete, web issues routes |
| Events/history: `eventsList`, `eventsAdd`, `history` | event arrays / `{result:"OK"}`; history aliases list result | `tracker-events`, `events-level`; CLI events; history web route |
| Comments: `commentsAdd`, `commentsUpdate`, `commentsDelete`, `commentsList` | `{result:"OK",commentId}` / `{result:"OK"}` / computed comment array | `tracker-comments`, boundary; CLI comments, web comments route |
| Dependencies: `blockagesAdd`, `blockagesResolve`, `blockagesDelete`, `blockagesList` | `{result:"OK"}` / `BlockageInfo` | `tracker-blockages`, `tracker-process-concurrency`, boundary; CLI blockages, web blockages route |
| Users: `usersRegister`, `usersList`, `usersRevoke`, `usersRegenerate` | user/token object, user array, `{result:"OK"}`, user/token object | `tracker-users`, `tracker-auth`, boundary; CLI users, web users route |
| Mentions: `mentionsList`, `mentionsView`, `mentionsRead`, `mentionsUnread`, `mentionsRebuild` | mention arrays/view, `{result:"OK"}`, `{result:"OK",mentionCount}` | `tracker-mentions`, `tracker-mentions.test.ts`; CLI mentions; no direct web consumer |
| Roadmaps: `roadmapsCreate`, `roadmapsView`, `roadmapsList`, `roadmapsUpdate`, `roadmapsDelete` | roadmap record/array/void | `core/roadmaps.test.ts`, `core/p4-completion-regressions.test.ts`, CLI roadmaps, web roadmaps route |
| Milestones: `milestonesCreate`, `milestonesView`, `milestonesList`, `milestonesUpdate`, `milestonesDelete`, `milestonesRemainingWork` | milestone record/array/void/remaining-work result | `core/roadmaps.test.ts`, `core/milestone-domain.test.ts`, `core/tracker-p4.test.ts`, P4 CLI tests; CLI milestones, web milestones route |
| Sessions: `sessionReferencesAdd`, `sessionReferencesList`, `sessionReferencesRemove` | reference/array/void | `core/session-references.test.ts`, P4 CLI/privacy tests; CLI sessions, web sessions route |

## CLI output/exit acceptance matrix

All rows below refer to documented retained commands in `docs/markdown/cli-reference.md`. Success means JSON success/payload on stdout and exit 0; failure means structured JSON on stderr, a meaningful nonempty message, and nonzero exit. Existing command handlers share `writeStdout`, `writeStderr`, or a group `run()` wrapper; tests below are representative process cases, not every bad input for every command.

| Documented commands / group | Success evidence | Failure evidence |
|---|---|---|
| `init` | `tests/cli/commands.test.ts`: “agt init prints correct JSON to stdout” | `commands.test.ts`: repeated plain destination rejected with exit 15; `tests/e2e/init-error.test.ts`: repeated init/blocking file errors, nonzero exits, no data replacement |
| `create`, `update`, `list`, `view` | `commands.test.ts`: create/default+flags, update, list/filter, view JSON | `commands.test.ts`: uninitialized, invalid update, missing issue; exit/result codes asserted |
| `events list`, `events add` | `commands.test.ts`: raw/filter list and custom-event round-trip | `commands.test.ts`: missing issue, invalid JSON/shape, reserved type; structured error + nonzero code |
| `delete` | `tests/e2e/delete.test.ts`: deletion output and absent-from-list | same file: missing/referenced issue failures and relationship constraints via `assertError` |
| `comments add/update/delete/list` | `commands.test.ts`: each operation’s JSON success payload | same file: missing issue/comment and uninitialized paths with codes |
| `blockages add/resolve/delete/list` | `commands.test.ts`: each operation success | same file: cycle and missing issue; `c5-consumer-errors.test.ts` independently asserts cycle stderr, message, no stdout, exit 11 |
| `users register/list/revoke/regenerate` | `commands.test.ts`: each operation success, including token regeneration | same file: duplicate/missing user and auth rejection with codes |
| `mentions list/view/read/unread/rebuild` | `tests/e2e/mentions.test.ts`: each subcommand success payload/state | same file: missing user/mention and access denied, using `assertError` (requires nonzero exit and JSON result) |
| `push`, `pull` | `tests/e2e/push.test.ts`, `pull.test.ts`: CLI success stdout/result/evidence and exit 0 | `tests/cli/c5-consumer-errors.test.ts`: both on plain tracker yield `NOT_A_GIT_REPO`, nonempty message, no stdout, exit 13 |
| `config view/update` | `tests/cli/config-migration.test.ts`: view and valid update | `c5-consumer-errors.test.ts`: uninitialized view (1), invalid update (10), stderr/message/no stdout |
| `migrate` | `config-migration.test.ts`: dry-run success; `tests/e2e/config-migration.test.ts`: dry-run and `--apply` outputs | `c5-consumer-errors.test.ts`: uninitialized precondition, `NOT_INITIALIZED` exit 1 |
| `roadmaps` | `tests/cli/p4-roadmaps-sessions.test.ts`: CRUD/list/view JSON | `c5-consumer-errors.test.ts`: missing UUID view, `NOT_FOUND` exit 5, meaningful message/no stdout; strict-auth write failure in `p4-roadmaps-sessions.test.ts` |
| `milestones` | `p4-roadmaps-sessions.test.ts`, `p4-derived-status-and-session-network.test.ts`: CRUD/remaining-work output | `p4-roadmaps-sessions.test.ts`: invalid date `INVALID_PARAMS` exit 10; strict-auth rejection |
| `sessions add/list/remove` | `p4-roadmaps-sessions.test.ts`, `p4-derived-status-and-session-network.test.ts`: operation output/privacy | `p4-privacy-regressions.test.ts`: invalid input/malformed history nonzero structured failure |
| `sync-status` | `tests/cli/config-migration.test.ts`: local status JSON/exit 0 | same test: unavailable/uninitialized status on stderr and nonzero |
| Removed `next` / legacy `history` | Not retained commands | `commands.test.ts`: neither command accepted; nonzero unknown-command/help behavior |

## Consumer audit and disposition

Traced Tracker calls and exported worktree/resolution/status helpers across `packages/library/src/cli/commands/` and `packages/webapp/server/`, including `writeStdout`, new-model `run()` wrappers, sync response helpers, health, and tracker-init. CLI results are discriminated directly or by `writeStdout`; web results pass through `resultResponse`/`syncResultResponse`, while health checks both results. No current audited consumer serializes a returned `AgentrackError` as success. Web response and sync evidence: `packages/webapp/server/responses.test.ts`, `packages/webapp/server/routes/sync.test.ts`; strict-auth credential entry remains unsupported. Coverage is representative rather than a Cartesian fault matrix. No additional production defect was found in the audited consumer paths.

## Findings and exact open gaps

- **Coordinator correction:** the initial `ALREADY_INITIALIZED` finding and subsequent claim that plain init errors were ignored were both incorrect. `ALREADY_INITIALIZED` is not used by current source, and `writeStdout` already routes returned `AgentrackError` values to stderr and exits with their code. Explicit checks were nevertheless added to both init fallback paths as defensive clarity. `tests/e2e/init-error.test.ts` verifies repeated init and a blocking file produce nonzero errors without overwriting data; this is regression evidence, not proof of a previously demonstrated defect.
- Process-level coverage in `tests/cli/c5-consumer-errors.test.ts`: missing roadmap => `NOT_FOUND`/5; config view uninitialized => `NOT_INITIALIZED`/1; invalid config => `INVALID_PARAMS`/10; relationship cycle => `BLOCKAGE_CYCLE`/11; migration precondition => `NOT_INITIALIZED`/1; both push and pull on a plain tracker => `NOT_A_GIT_REPO`/13. Each asserts stderr JSON, nonempty human message, no success stdout, and nonzero exit. Verification: `cd packages/library && bun test tests/cli` passed **75 tests / 413 assertions**; `bun test tests/e2e/push.test.ts tests/e2e/pull.test.ts tests/e2e/mentions.test.ts tests/e2e/delete.test.ts` passed **36 / 203**; `bun test tests/e2e/init-error.test.ts tests/e2e/config-migration.test.ts` passed **8 / 45**; web response/sync suites passed **13 / 47**; typecheck, lint, and `git diff --check` passed.
- The public audit tests present before this inventory checked representative `AgentrackError` boundaries, array-read corruption, initialization I/O and barrel presence, but did **not** compile a consumer against the generated/packed package. Added `tests/core/c5-packed-consumer.test.ts` for that gap.
- `ErrorCodes` and `TransactionRecoveryError` are exported from internal `core/errors.ts` but are intentionally **not** barrel exports; do not treat them as public package exports. `Tracker.next` is absent as required.
- Coverage listed above proves group-level behavior, not an exhaustive Cartesian test of every method against every I/O/fault condition. In particular this inventory does not establish that each standalone worktree helper is tested for unexpected exceptions (most exercised invalid configuration, Git/no-repo, or expected process failures); `withPublicErrors` cannot prove arbitrary native failures in every wrapped routine.
- The matrix establishes success and representative failure output/exit behavior for each documented retained command/group without multiplying every input/failure code across every subcommand. Some subcommands have success evidence plus group-level failure evidence rather than their own failure case (for example roadmap/milestone/session siblings); no uncovered error-as-success path or missing meaningful failure behavior was identified. A future requirement for per-subcommand fault enumeration would need additional tests, but it is not a C5 blocker under the requested representative scope.
- Declarations can be compiled with the test below, but this is not a consumer runtime test, external package-manager installation test, or cross-platform package test.
- No production source changes were made for C5: pre-existing shared production edits were present in the working tree, and this audit did not edit or stage them.
