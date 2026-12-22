// Main API

// Error class
export { AgentrackError } from "./core/errors";
export { withPublicErrors, withPublicErrorsAsync, UNEXPECTED_PUBLIC_ERROR } from "./core/public-errors";
export { Tracker } from "./core/tracker";
export type { RoadmapRecord, MilestoneRecord, MilestoneCreateInput, MilestoneUpdateInput, RemainingWorkResult } from "./core/roadmaps";
export type { SessionReference, SessionReferenceInput } from "./core/session-references";
export { dryRunMigration, applyMigration } from "./core/migration";
export type { MigrationOptions, MigrationDryRunResult, MigrationApplyResult } from "./core/migration";
// Branch configuration
export {
  DEFAULT_BRANCH,
  DEFAULT_DIR,
  normalizeBranchName,
  resolveWorktreeOptions,
  defaultWorktreeOptions,
  dirFromBranch,
  readBranchPointer,
  writeBranchPointer,
} from "./core/branch-config";
export type { WorktreeOptions } from "./core/branch-config";
// Worktree operations
export {
  WORKTREE_BRANCH,
  WORKTREE_DIR,
  detectInitScenario,
  initFreshWorktree,
  initJoinWorktree,
  initWorktree,
  isWorktreeInitialized,
  pullWorktree,
  pushWorktree,
  commitGitignoreChange,
  commitWorktreeData,
} from "./core/worktree";
// Local sync evidence; status reads do not perform Git/network operations.
export { SyncStatusStore } from "./core/sync-status";
export type { SyncStatus, SyncOperationEvidence, SyncRecordInput, SyncOutcome, RemoteObservation } from "./core/sync-status";
// Resolution
export { resolveTrackerDir } from "./core/resolution";
// All data types
export type {
  BlockageAddedEvent,
  BlockageDeletedEvent,
  BlockageEntry,
  BlockageInfo,
  BlockageResolvedEvent,
  CommentDeleteEvent,
  CommentEvent,
  CommentId,
  CommentUpdateEvent,
  ComputedComment,
  ComputedIssue,
  ConfigFile,
  CreationEvent,
  CustomEvent,
  DependenciesFile,
  Event,
  IndexEntry,
  IndexFile,
  IssueId,
  IssueProperties,
  IssueStatus,
  LevelAssignedEvent,
  LevelStatusConfig,
  StatusCategory,
  MentionEntry,
  MentionResult,
  MentionsFile,
  MentionViewResult,
  ReservedEventType,
  UpdateEvent,
  UserEntry,
  UserInfo,
  UsersFile,
} from "./types";
export { RESERVED_EVENT_TYPES, isReservedEventType } from "./types";
// All response types
export type {
  BlockagesAddParams,
  BlockagesAddResult,
  BlockagesDeleteParams,
  BlockagesDeleteResult,
  BlockagesListResult,
  BlockagesResolveParams,
  BlockagesResolveResult,
  CommentAddParams,
  CommentAddResult,
  CommentDeleteParams,
  CommentDeleteResult,
  CommentsListResult,
  CommentUpdateParams,
  CommentUpdateResult,
  ConfigurationUpdateResult,
  ConfigurationViewResult,
  CreateParams,
  CreateResult,
  EventsAddParams,
  EventsAddResult,
  EventsListParams,
  EventsListResult,
  HistoryResult,
  InitResult,
  IssueDeleteParams,
  IssueDeleteResult,
  ListParams,
  ListResult,
  MentionsListResult,
  MentionsReadResult,
  MentionsRebuildResult,
  MentionsUnreadResult,
  MentionsViewResult,
  UpdateParams,
  UpdateResult,
  UsersListResult,
  UsersRegenerateParams,
  UsersRegenerateResult,
  UsersRegisterResult,
  UsersRevokeResult,
  ViewResult,
  WorktreeInitResult,
  WorktreePullResult,
  WorktreeSyncResult,
} from "./types/api";
