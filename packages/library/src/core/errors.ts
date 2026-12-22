/**
 * Typed error class for all agentrack operations.
 * Each error has a result code, human-readable message, and CLI exit code.
 */
export class AgentrackError extends Error {
  /**
   * @param result - Machine-readable error code (e.g. "NOT_FOUND")
   * @param message - Human-readable error description
   * @param exitCode - CLI exit code associated with this error
   */
  constructor(
    public readonly result: string,
    public override readonly message: string,
    public readonly exitCode: number,
  ) {
    super(message);
    this.name = "AgentrackError";
  }
}

/**
 * Error codes with their associated CLI exit codes.
 * Each code maps to a unique exit code for programmatic error handling.
 */
export const ErrorCodes = {
  /** No `.agentrack/` directory found in cwd. */
  NOT_INITIALIZED: { result: "NOT_INITIALIZED", exitCode: 1 },
  /** `.agentrack/` directory already exists. */
  ALREADY_INITIALIZED: { result: "ALREADY_INITIALIZED", exitCode: 0 },
  /** Authentication token is required but not provided. */
  TOKEN_REQUIRED: { result: "TOKEN_REQUIRED", exitCode: 2 },
  /** The provided authentication token is invalid. */
  INVALID_TOKEN: { result: "INVALID_TOKEN", exitCode: 3 },
  /** No default user configured for unauthenticated access. */
  DEFAULT_USER_MISSING: { result: "DEFAULT_USER_MISSING", exitCode: 4 },
  /** Requested issue or resource not found. */
  NOT_FOUND: { result: "NOT_FOUND", exitCode: 5 },
  /** Issue exists in index but file is missing on disk. */
  ISSUE_MISSING: { result: "ISSUE_MISSING", exitCode: 6 },
  /** Requested comment not found on the issue. */
  COMMENT_NOT_FOUND: { result: "COMMENT_NOT_FOUND", exitCode: 7 },
  /** User with the same name already exists. */
  USER_ALREADY_EXISTS: { result: "USER_ALREADY_EXISTS", exitCode: 8 },
  /** Requested user not found. */
  USER_NOT_FOUND: { result: "USER_NOT_FOUND", exitCode: 9 },
  /** Invalid parameters provided to an operation. */
  INVALID_PARAMS: { result: "INVALID_PARAMS", exitCode: 10 },
  /** Adding blockage would create a dependency cycle. */
  BLOCKAGE_CYCLE: { result: "BLOCKAGE_CYCLE", exitCode: 11 },
  /** An explicit hierarchy or reference constraint was violated. */
  HIERARCHY_CONSTRAINT: { result: "HIERARCHY_CONSTRAINT", exitCode: 12 },
  /** Not inside a git repository. */
  NOT_A_GIT_REPO: { result: "NOT_A_GIT_REPO", exitCode: 13 },
  /** .agentrack/ exists but is not a git worktree (legacy directory). */
  MIGRATION_REQUIRED: { result: "MIGRATION_REQUIRED", exitCode: 14 },
  /** Invalid state for the requested operation. */
  INVALID_STATE: { result: "INVALID_STATE", exitCode: 15 },
  /** git push failed. */
  PUSH_FAILED: { result: "PUSH_FAILED", exitCode: 16 },
  /** git pull failed. */
  PULL_FAILED: { result: "PULL_FAILED", exitCode: 17 },
  /** Invalid branch name provided to --branch flag. */
  INVALID_BRANCH_NAME: { result: "INVALID_BRANCH_NAME", exitCode: 18 },
  /** Branch already exists but does not contain agentrack data. */
  BRANCH_CONFLICT: { result: "BRANCH_CONFLICT", exitCode: 19 },
  /** Mention with the given ID doesn't exist. */
  MENTION_NOT_FOUND: { result: "MENTION_NOT_FOUND", exitCode: 20 },
  /** Authenticated user is not the mentioned user (for read/unread commands). */
  MENTION_ACCESS_DENIED: { result: "MENTION_ACCESS_DENIED", exitCode: 21 },
  /** Custom event type collides with a reserved agentrack event type. */
  RESERVED_EVENT_TYPE: { result: "RESERVED_EVENT_TYPE", exitCode: 22 },
  /** Commit decision may be durable but roll-forward recovery did not complete. */
  COMMIT_OUTCOME_UNKNOWN: { result: "COMMIT_OUTCOME_UNKNOWN", exitCode: 23 },
  /** A transaction journal must be inspected or recovered before retrying. */
  TRANSACTION_RECOVERY_REQUIRED: { result: "TRANSACTION_RECOVERY_REQUIRED", exitCode: 24 },
} as const;

/** A local transaction journal needs operator/restart recovery before retrying. */
export class TransactionRecoveryError extends AgentrackError {
  readonly retryGuidance =
    "Do not retry the operation until transaction recovery succeeds. Preserve the journal and inspect it before manual intervention.";
  readonly journalPath!: string;
  readonly transactionId?: string;

  constructor(journalPath: string, options?: ErrorOptions, transactionId?: string) {
    super(
      ErrorCodes.TRANSACTION_RECOVERY_REQUIRED.result,
      "A tracker transaction requires recovery. Do not retry the operation until recovery succeeds; preserve and inspect the transaction journal before manual intervention.",
      ErrorCodes.TRANSACTION_RECOVERY_REQUIRED.exitCode,
    );
    this.name = "TransactionRecoveryError";
    if (options?.cause !== undefined) this.cause = options.cause;
    // Keep local paths out of ordinary public/API serialization; available to internal recovery tooling.
    Object.defineProperty(this, "journalPath", { enumerable: false, value: journalPath });
    if (transactionId !== undefined)
      Object.defineProperty(this, "transactionId", { enumerable: true, value: transactionId });
  }
}
