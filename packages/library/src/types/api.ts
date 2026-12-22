import type { AgentrackError } from "../core/errors";
import type {
  BlockageInfo,
  CommentId,
  ComputedComment,
  ComputedIssue,
  IndexEntry,
  IssueId,
  IssueStatus,
  MentionResult,
  MentionViewResult,
  UserInfo,
} from "./index";

// ─── Init ───────────────────────────────────────────────────────────

/** Result of initializing a new tracker directory. */
export type InitResult = { result: "OK"; path: string } | AgentrackError;

// ─── Configuration ──────────────────────────────────────────────────

export type ConfigurationViewResult = import("./config").ConfigFile | AgentrackError;
export type ConfigurationUpdateResult = { result: "OK" } | AgentrackError;

// ─── Create ─────────────────────────────────────────────────────────

/** Parameters for creating a new issue. */
export interface CreateParams {
  /** The issue title (required). */
  title: string;
  /** Optional description, defaults to "". */
  description?: string;
  /** Optional assignee, defaults to null. */
  assignee?: string;
  /** Optional tags, defaults to []. */
  tags?: string[];
  /** Initial status, defaults to "idea"; configured status names are strings. */
  status?: IssueStatus;
  /** Priority 1-5, defaults to 3. */
  priority?: 1 | 2 | 3 | 4 | 5;
  /** Optional parent issue ID for hierarchy. */
  parentId?: IssueId | null;
  /** Optional level assertion; must match the parent-derived level. */
  level?: number;
  /** Custom file path for the issue (relative to tracker dir). */
  path?: string;
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of creating a new issue. */
export type CreateResult = { id: IssueId } | AgentrackError;

// ─── Update ─────────────────────────────────────────────────────────

/** Parameters for updating an existing issue. At least one field must be provided. */
export interface UpdateParams {
  /** New title. */
  title?: string;
  /** New description. */
  description?: string;
  /** New status; configured status names are strings. */
  status?: IssueStatus;
  /** New assignee, or null to clear. */
  assignee?: string | null;
  /** New tags (replaces existing). */
  tags?: string[];
  /** New priority (1-5). */
  priority?: 1 | 2 | 3 | 4 | 5;
  /** New parent ID, null to detach from parent. Must preserve the stored level. */
  parentId?: IssueId | null;
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of updating an issue. */
export type UpdateResult = { result: "OK" } | AgentrackError;

// ─── List ───────────────────────────────────────────────────────────

/** Parameters for listing issues with optional filters. */
export interface ListParams {
  /** Exact status-name filter. */
  status?: IssueStatus;
  /** Filter by configured status category. */
  statusCategory?: import("./config").StatusCategory;
  /** Filter by assignee name. */
  assignee?: string;
  /** AND filter — issue must have ALL specified tags. */
  tags?: string[];
  /** Filter by parent ID. null = top-level issues only. */
  parentId?: IssueId | null;
}

/** Result of listing issues — sorted by priority ASC, impact DESC, id ASC. */
export type ListResult = IndexEntry[] | AgentrackError;

// ─── View ───────────────────────────────────────────────────────────

/** Result of viewing an issue's full computed state. */
export type ViewResult = ComputedIssue | AgentrackError;

// ─── Events ─────────────────────────────────────────────────────────

import type { Event } from "./event";

export type { Event };

/**
 * Result of retrieving an issue's raw event history.
 * @deprecated Use {@link EventsListResult} instead. Kept as a back-compat alias.
 */
export type HistoryResult = EventsListResult;

/** Parameters for listing an issue's raw events with optional type filtering. */
export interface EventsListParams {
  /** Optional exact-match type filter (reserved or custom). */
  type?: string;
}

/** Result of listing an issue's raw events — an array, or an error. */
export type EventsListResult = Event[] | AgentrackError;

/** Parameters for appending a custom event to an issue's event log. */
export interface EventsAddParams {
  /** Caller-chosen event type; must not collide with a reserved type. */
  type: string;
  /** Arbitrary JSON object payload. Must be a plain object (not array/primitive). */
  content: Record<string, unknown>;
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of appending a custom event. */
export type EventsAddResult = { result: "OK" } | AgentrackError;

// ─── Comments ───────────────────────────────────────────────────────

/** Parameters for adding a comment to an issue. */
export interface CommentAddParams {
  /** The comment content. */
  content: string;
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of adding a comment. */
export type CommentAddResult = { result: "OK"; commentId: CommentId } | AgentrackError;

/** Parameters for updating an existing comment. */
export interface CommentUpdateParams {
  /** The new comment content. */
  content: string;
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of updating a comment. */
export type CommentUpdateResult = { result: "OK" } | AgentrackError;

/** Parameters for deleting a comment. */
export interface CommentDeleteParams {
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of deleting a comment. */
export type CommentDeleteResult = { result: "OK" } | AgentrackError;

/** Result of listing comments for an issue. */
export type CommentsListResult = ComputedComment[] | AgentrackError;

// ─── Blockages ──────────────────────────────────────────────────────

/** Parameters for adding blockage dependencies. */
export interface BlockagesAddParams {
  /** IDs of the blocker issues. */
  blockerIds: IssueId[];
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of adding blockages. */
export type BlockagesAddResult = { result: "OK" } | AgentrackError;

/** Parameters for resolving blockage dependencies. */
export interface BlockagesResolveParams {
  /** IDs of the blocker issues to resolve. */
  blockerIds: IssueId[];
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of resolving blockages. */
export type BlockagesResolveResult = { result: "OK" } | AgentrackError;

/** Parameters for deleting blockage dependencies. */
export interface BlockagesDeleteParams {
  /** IDs of the blocker issues to delete. */
  blockerIds: IssueId[];
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of deleting blockages. */
export type BlockagesDeleteResult = { result: "OK" } | AgentrackError;

/** Result of listing blockage info for an issue. */
export type BlockagesListResult = BlockageInfo | AgentrackError;

// ─── Users ──────────────────────────────────────────────────────────

/** Result of registering a new user. */
export type UsersRegisterResult = { result: "OK"; name: string; token: string } | AgentrackError;

/** Result of listing users — tokens are never included. */
export type UsersListResult = UserInfo[] | AgentrackError;

/** Result of revoking a user. */
export type UsersRevokeResult = { result: "OK" } | AgentrackError;

/** Parameters for regenerating a user token (self-service only). */
export interface UsersRegenerateParams {
  /**
   * Explicit token to authenticate the caller (overrides the `AGT_USER_TOKEN`
   * environment variable). Useful in open-auth mode where the caller wants to
   * prove identity without relying on the ambient environment variable.
   */
  token?: string;
}

/** Result of regenerating a user token (self-service only). */
export type UsersRegenerateResult = { result: "OK"; name: string; token: string } | AgentrackError;

// ─── Worktree ────────────────────────────────────────────────────────

/** Successful fresh initialization, including whether origin publication was confirmed. */
export type WorktreeInitSuccess =
  | {
      scenario: "fresh";
      path: string;
      published: boolean;
      remote: "configured" | "not-configured";
    }
  | { scenario: "join" | "already_initialized"; path: string };

/** Result of initializing a git worktree for agentrack data. */
export type WorktreeInitResult = WorktreeInitSuccess | AgentrackError;

/** Successful result of pushing agentrack data to remote. */
export interface WorktreeSyncSuccess {
  synced: boolean;
  commitCount?: number;
  message?: string;
  /** Local HEAD after staging/commit; this does not imply publication. */
  localCommit?: string;
  /** True only when the existing git push command succeeded. */
  published?: boolean;
  /** Observation persistence failure, independent of Git outcome. */
  observationError?: string;
}

/** Sync failures may carry a failure to persist local observation evidence. */
export type WorktreeSyncError = AgentrackError & {
  /** Observation persistence failure, independent of the Git outcome. */
  observationError?: string;
};

/** Result of pushing agentrack data to remote. */
export type WorktreeSyncResult = WorktreeSyncSuccess | WorktreeSyncError;

/** Successful result of pulling agentrack data from remote. */
export interface WorktreePullSuccess {
  updated: boolean;
  localCommit?: string;
  /** Best-effort warning that pull succeeded but local result inspection failed. */
  warning?: string;
  /** Observation persistence failure, independent of Git outcome. */
  observationError?: string;
}

export type WorktreePullResult = WorktreePullSuccess | WorktreeSyncError;

// ─── Mentions ──────────────────────────────────────────────────────

/** Result of listing mentions for a user. */
export type MentionsListResult = MentionResult[] | AgentrackError;

/** Result of viewing a single mention with full context. */
export type MentionsViewResult = MentionViewResult | AgentrackError;

/** Result of marking a mention as read. */
export type MentionsReadResult = { result: "OK" } | AgentrackError;

/** Result of marking a mention as unread. */
export type MentionsUnreadResult = { result: "OK" } | AgentrackError;

/** Result of rebuilding the mentions index. */
export type MentionsRebuildResult = { result: "OK"; mentionCount: number } | AgentrackError;

// ─── Delete ──────────────────────────────────────────────────────────

/** Parameters for deleting an issue. */
export interface IssueDeleteParams {
  /** Override author (resolved by auth layer if not provided). */
  author?: string;
}

/** Result of deleting an issue. */
export type IssueDeleteResult =
  | { result: "OK"; deletedIds: IssueId[] }
  | AgentrackError;
