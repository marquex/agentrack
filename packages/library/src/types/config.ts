/**
 * Configuration file stored at `.agentrack/config.json` (or custom worktree dir).
 * Controls authentication behavior for all operations.
 */
export type StatusCategory = "pending" | "ready" | "closed";

/** Custom statuses classified independently at each issue level. */
export interface LevelStatusConfig {
  pending: string[];
  ready: string[];
  closed: string[];
}

export interface ConfigFile {
  /** Optional display names and maximum supported depth, indexed from level 0. */
  nestingLevels?: string[];
  /** Optional status categories, indexed by level (or one shared entry without named levels). */
  levelStatuses?: LevelStatusConfig[];
  auth: {
    /** Authentication mode:
     * - "open" — no auth required, uses default user
     * - "read-only" — auth required for writes, reads use default user
     * - "strict" — auth required for all operations
     */
    mode: "open" | "read-only" | "strict";
    /** Default user name used when no token is provided. */
    defaultUser: string;
  };
  /** Branch name used for this agentrack instance (e.g. "_agentrack", "_testing").
   *  Defaults to "_agentrack" when absent. */
  branch?: string;
}
