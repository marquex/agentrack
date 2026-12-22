import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AgentrackError, ErrorCodes } from "./errors";
import { withPublicErrors } from "./public-errors";

/** Default branch name for agentrack data. */
export const DEFAULT_BRANCH = "_agentrack";

/** Default directory name for agentrack data. */
export const DEFAULT_DIR = ".agentrack";

/** Pointer file name stored at the repo root. */
const BRANCH_POINTER_FILE = ".agentrack.json";

/**
 * Worktree options that parameterize branch/directory names.
 * Passed to worktree functions instead of using hardcoded constants.
 */
export interface WorktreeOptions {
  branch: string;
  dir: string;
}

/**
 * Normalize a user-provided branch name.
 *
 * Strips leading underscores, validates the name, then prepends
 * `_` for the branch name and `.` for the directory name.
 *
 * @returns Worktree options, or an AgentrackError if the name is invalid.
 */
export function normalizeBranchName(input: string): WorktreeOptions | AgentrackError {
  return withPublicErrors(() => normalizeBranchNameUnsafe(input));
}

/** Internal throwing validator for callers already inside an error boundary. */
export function normalizeBranchNameUnsafe(input: string): WorktreeOptions {
  // Strip leading underscores
  const cleaned = input.replace(/^_+/, "");
  if (!cleaned) {
    throw new AgentrackError(
      ErrorCodes.INVALID_BRANCH_NAME.result,
      "Branch name cannot be empty",
      ErrorCodes.INVALID_BRANCH_NAME.exitCode,
    );
  }

  // Reject slashes — they create nested directories (AC8)
  if (cleaned.includes("/")) {
    throw new AgentrackError(
      ErrorCodes.INVALID_BRANCH_NAME.result,
      "Branch name cannot contain slashes (slashes would create nested directories)",
      ErrorCodes.INVALID_BRANCH_NAME.exitCode,
    );
  }

  // Validate: no spaces or special chars that git rejects
  // Allow: letters, digits, dots, underscores, hyphens
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(cleaned)) {
    throw new AgentrackError(
      ErrorCodes.INVALID_BRANCH_NAME.result,
      `Branch name '${input}' is not a valid git branch name`,
      ErrorCodes.INVALID_BRANCH_NAME.exitCode,
    );
  }

  return {
    branch: `_${cleaned}`,
    dir: `.${cleaned}`,
  };
}

/**
 * Get default worktree options (for when no --branch flag is provided).
 */
export function defaultWorktreeOptions(): WorktreeOptions {
  return { branch: DEFAULT_BRANCH, dir: DEFAULT_DIR };
}

/**
 * Derive directory name from branch name.
 * `_agentrack` → `.agentrack`
 */
export function dirFromBranch(branch: string): string {
  return "." + branch.slice(1);
}

/**
 * Read the branch pointer file from a directory.
 * Returns the branch name or null if no pointer file exists.
 */
export function readBranchPointer(dir: string): string | null | AgentrackError {
  return withPublicErrors(() => readBranchPointerUnsafe(dir));
}

/** Internal throwing implementation for library consumers that own an outer API boundary. */
export function readBranchPointerUnsafe(dir: string): string | null {
  const pointerPath = join(dir, BRANCH_POINTER_FILE);
  let content: string;
  try {
    content = readFileSync(pointerPath, "utf-8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
    throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "Unable to read the tracker branch pointer.", ErrorCodes.INVALID_STATE.exitCode);
  }
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    const branch = (parsed as { branch?: unknown }).branch;
    if (branch === undefined) return null;
    if (typeof branch !== "string" || !branch.trim()) throw new Error();
    return branch;
  } catch {
    throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "The tracker branch pointer is malformed.", ErrorCodes.INVALID_STATE.exitCode);
  }
}

/**
 * Write the branch pointer file to a directory.
 */
export function writeBranchPointer(dir: string, branch: string): void | AgentrackError {
  return withPublicErrors(() => {
    const pointerPath = join(dir, BRANCH_POINTER_FILE);
    writeFileSync(pointerPath, JSON.stringify({ branch }, null, 2) + "\n", "utf-8");
  });
}

/**
 * Resolve worktree options by reading the branch pointer file.
 * Walks up from cwd looking for the pointer file. Falls back to defaults
 * if no pointer file is found.
 *
 * @param cwd - Starting directory to search from
 * @returns WorktreeOptions with the resolved branch and dir
 */
export function resolveWorktreeOptions(cwd: string): WorktreeOptions | AgentrackError {
  return withPublicErrors(() => resolveWorktreeOptionsUnsafe(cwd));
}

/** Internal throwing implementation for library consumers that own an outer API boundary. */
export function resolveWorktreeOptionsUnsafe(cwd: string): WorktreeOptions {
  let current = resolve(cwd);
  while (true) {
    const branch = readBranchPointerUnsafe(current);
    if (branch) return { branch, dir: dirFromBranch(branch) };
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return defaultWorktreeOptions();
}
