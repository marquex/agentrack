import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, normalize, resolve } from "node:path";
import type { WorktreeInitResult, WorktreePullResult, WorktreeSyncResult } from "../types";
import type { WorktreeInitSuccess, WorktreePullSuccess, WorktreeSyncSuccess } from "../types/api";
import { AgentrackError, ErrorCodes } from "./errors";
import { resolveWorktreeOptionsUnsafe as resolveWorktreeOptions, type WorktreeOptions } from "./branch-config";
import { resolveTrackerDirUnsafe as resolveTrackerDir } from "./resolution";
import { withSyncLock } from "./sync-lock";
import { recordSyncStatusLocked } from "./sync-status";
import { withPublicErrors } from "./public-errors";

/** Default branch name used for the agentrack data worktree. */
export const DEFAULT_BRANCH = "_agentrack";

/** Default directory name for the agentrack data worktree. */
export const DEFAULT_DIR = ".agentrack";

/** @deprecated Use DEFAULT_BRANCH instead. */
export const WORKTREE_BRANCH = DEFAULT_BRANCH;

/** @deprecated Use DEFAULT_DIR instead. */
export const WORKTREE_DIR = DEFAULT_DIR;

/**
 * Default file contents for the orphan branch.
 * These match the Tracker.init() defaults exactly.
 */
const DEFAULT_CONFIG = { auth: { mode: "open", defaultUser: "anonymous" } };
const DEFAULT_INDEX = { open: [], closed: [], childrenOf: {} };
const DEFAULT_DEPENDENCIES = { blockedBy: {}, blocks: {} };
const DEFAULT_USERS = { users: [] };

// ─── Git helpers ─────────────────────────────────────────────────────

/**
 * Execute a git command synchronously using array-based argument passing.
 * Uses execFileSync to avoid shell injection.
 */
function gitExec(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
}

/**
 * Check if `cwd` is inside a git repository.
 */
function isGitRepo(cwd: string): boolean {
  try {
    gitExec(cwd, ["rev-parse", "--git-dir"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get the current branch name.
 */
function getCurrentBranch(cwd: string): string {
  return gitExec(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
}

/**
 * Check if a remote named 'origin' is configured.
 */
function hasRemote(cwd: string): boolean {
  const remotes = gitExec(cwd, ["remote"]);
  return remotes.split("\n").some((r) => r.trim() === "origin");
}

/**
 * Create a blob object from content via stdin.
 * Returns the blob hash.
 */
function gitHashObject(cwd: string, content: string): string {
  // execFileSync supports Buffer input via input option
  return execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd,
    encoding: "utf-8",
    input: content,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

/**
 * Create a tree object from formatted entries.
 */
function gitMkTree(cwd: string, entries: string): string {
  return execFileSync("git", ["mktree"], {
    cwd,
    encoding: "utf-8",
    input: entries,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

/**
 * Create a commit from a tree hash.
 */
function gitCommitTree(cwd: string, tree: string, message: string): string {
  return execFileSync("git", ["commit-tree", tree, "-m", message], {
    cwd,
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

// ─── Gitignore helpers ───────────────────────────────────────────────

/**
 * Check if the gitignore content already has an entry for the given directory.
 * Matches common patterns: /dir/, dir/, /dir, dir
 */
function gitignoreHasEntry(content: string, dir: string): boolean {
  return content.split("\n").some((rawLine) => {
    const line = rawLine.trim();
    // Skip comments and empty lines
    if (!line || line.startsWith("#")) return false;
    return (
      line === `/${dir}/` ||
      line === `${dir}/` ||
      line === `/${dir}` ||
      line === dir
    );
  });
}

/**
 * Ensure .gitignore has an entry for the given directory.
 * Appends the entry if missing. Does NOT stage or commit.
 * Returns true if an entry was added.
 */
function ensureGitignoreEntry(cwd: string, dir: string): boolean {
  const gitignorePath = join(cwd, ".gitignore");
  if (existsSync(gitignorePath)) {
    const content = readFileSync(gitignorePath, "utf-8");
    if (gitignoreHasEntry(content, dir)) {
      return false;
    }
    // Append entry (ensure newline before if file doesn't end with one)
    const suffix = content.endsWith("\n") ? "" : "\n";
    writeFileSync(gitignorePath, `${content}${suffix}/${dir}/\n`, "utf-8");
  } else {
    writeFileSync(gitignorePath, `/${dir}/\n`, "utf-8");
  }
  return true;
}

// ─── Precondition checks ─────────────────────────────────────────────

/**
 * Validate preconditions before worktree initialization.
 * Throws AgentrackError if any precondition fails.
 */
function checkPreconditions(cwd: string, opts: WorktreeOptions): void {
  // Must be inside a git repo
  if (!isGitRepo(cwd)) {
    throw new AgentrackError(
      ErrorCodes.NOT_A_GIT_REPO.result,
      "Not inside a git repository",
      ErrorCodes.NOT_A_GIT_REPO.exitCode,
    );
  }

  // Worktree dir must not exist as a non-worktree (legacy)
  const agentrackPath = join(cwd, opts.dir);
  if (existsSync(agentrackPath)) {
    const stat = statSync(agentrackPath);
    if (!stat.isDirectory()) {
      throw new AgentrackError(
        ErrorCodes.MIGRATION_REQUIRED.result,
        `${opts.dir} exists but is not a directory. Remove it and re-run init.`,
        ErrorCodes.MIGRATION_REQUIRED.exitCode,
      );
    }
    // Directory exists — if not a worktree, it's a legacy directory
    if (!isWorktreeInitializedUnsafe(cwd, opts)) {
      throw new AgentrackError(
        ErrorCodes.MIGRATION_REQUIRED.result,
        `${opts.dir}/ exists but is not a git worktree. Remove it manually and re-run init.`,
        ErrorCodes.MIGRATION_REQUIRED.exitCode,
      );
    }
    // If it IS a valid worktree, caller should handle ALREADY_INITIALIZED
  }

  // Must not be on the target branch
  const currentBranch = getCurrentBranch(cwd);
  if (currentBranch === opts.branch) {
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      `Cannot init: currently on the ${opts.branch} branch. Switch to a code branch first.`,
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }

  // Check if branch already exists locally with non-agentrack data
  try {
    const existingCommit = gitExec(cwd, ["rev-parse", "--verify", opts.branch]).trim();
    // Branch exists — validate it contains agentrack data
    const files = gitExec(cwd, ["ls-tree", "--name-only", existingCommit]).trim();
    const fileList = files
      .split("\n")
      .map((f) => f.trim())
      .filter(Boolean);
    const expectedFiles = ["config.json", "index.json", "dependencies.json", "users.json"];
    const hasAgentrackData = expectedFiles.every((f) => fileList.includes(f));

    if (!hasAgentrackData) {
      throw new AgentrackError(
        ErrorCodes.BRANCH_CONFLICT.result,
        `Branch '${opts.branch}' already exists but does not contain agentrack data`,
        ErrorCodes.BRANCH_CONFLICT.exitCode,
      );
    }
    // Branch exists with agentrack data — allow re-init (re-creation of worktree)
  } catch (err) {
    // If it's our BRANCH_CONFLICT error, re-throw it
    if (err instanceof AgentrackError) throw err;
    // rev-parse failed — branch doesn't exist locally, proceed with creation
  }
}

// ─── Public API ──────────────────────────────────────────────────────

/** Fail closed when initialization would replace an existing local branch ref. */
function rejectExistingLocalBranch(cwd: string, branch: string): void {
  try {
    gitExec(cwd, ["rev-parse", "--verify", `refs/heads/${branch}`]);
  } catch {
    return;
  }

  throw new AgentrackError(
    ErrorCodes.BRANCH_CONFLICT.result,
    `Cannot initialize tracker branch '${branch}': a local branch with that name already exists. ` +
      `Its ref and any worktrees were left unchanged. Inspect or back up that branch, then ` +
      `move it to a different name before retrying initialization.`,
    ErrorCodes.BRANCH_CONFLICT.exitCode,
  );
}

/**
 * Detect which init scenario: 'fresh' (no remote branch) or 'join' (remote branch exists).
 */
function detectInitScenarioUnsafe(cwd: string, opts?: WorktreeOptions): "fresh" | "join" {
  const { branch } = opts ?? { branch: DEFAULT_BRANCH, dir: DEFAULT_DIR };
  if (!hasRemote(cwd)) return "fresh";
  try {
    const result = gitExec(cwd, ["ls-remote", "--heads", "origin", branch]);
    return result.trim().length > 0 ? "join" : "fresh";
  } catch {
    throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "Unable to inspect the configured tracker branch on origin; initialization stopped without retrying or changing the remote.", ErrorCodes.INVALID_STATE.exitCode);
  }
}

export function detectInitScenario(cwd: string, opts?: WorktreeOptions): "fresh" | "join" | AgentrackError {
  return withPublicErrors(() => detectInitScenarioUnsafe(cwd, opts));
}

/**
 * Check if the worktree directory is a valid git worktree for the target branch.
 * When opts is not provided, uses default branch/dir.
 */
export function isWorktreeInitialized(cwd: string, opts?: WorktreeOptions): boolean | AgentrackError {
  return withPublicErrors(() => isWorktreeInitializedUnsafe(cwd, opts));
}

function isWorktreeInitializedUnsafe(cwd: string, opts?: WorktreeOptions): boolean {
  const { dir } = opts ?? { branch: DEFAULT_BRANCH, dir: DEFAULT_DIR };
  const worktreeList = gitExec(cwd, ["worktree", "list", "--porcelain"]);
  const normalizedCwd = resolve(cwd);
  const expectedPath = normalize(join(normalizedCwd, dir));
  return worktreeList.split("\n").some((line) => {
    if (!line.startsWith("worktree ")) return false;
    const wtPath = line.slice("worktree ".length);
    return normalize(wtPath) === expectedPath;
  });
}

/**
 * Scenario A: create orphan branch with initial data, push, mount worktree.
 * Uses git plumbing commands to avoid modifying the working tree.
 */
function initFreshWorktreeUnsafe(cwd: string, opts?: WorktreeOptions): WorktreeInitSuccess {
  const worktreeOpts = opts ?? { branch: DEFAULT_BRANCH, dir: DEFAULT_DIR };
  rejectExistingLocalBranch(cwd, worktreeOpts.branch);
  const remoteConfigured = hasRemote(cwd);
  // 1. Create blob objects for initial files
  const configBlob = gitHashObject(cwd, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  const indexBlob = gitHashObject(cwd, `${JSON.stringify(DEFAULT_INDEX, null, 2)}\n`);
  const depsBlob = gitHashObject(cwd, `${JSON.stringify(DEFAULT_DEPENDENCIES, null, 2)}\n`);
  const usersBlob = gitHashObject(cwd, `${JSON.stringify(DEFAULT_USERS, null, 2)}\n`);
  const mentionsBlob = gitHashObject(cwd, `${JSON.stringify({}, null, 2)}\n`);
  const formatBlob = gitHashObject(cwd, `${JSON.stringify({ formatVersion: 1 }, null, 2)}\n`);

  // 2. Create a tree object referencing these blobs
  const treeInput = [
    `100644 blob ${configBlob}\tconfig.json`,
    `100644 blob ${indexBlob}\tindex.json`,
    `100644 blob ${depsBlob}\tdependencies.json`,
    `100644 blob ${usersBlob}\tusers.json`,
    `100644 blob ${mentionsBlob}\tmentions.json`,
    `100644 blob ${formatBlob}\t.agentrack-format.json`,
  ].join("\n");
  const tree = gitMkTree(cwd, treeInput);

  // 3. Create a commit from the tree
  const commit = gitCommitTree(cwd, tree, `init ${worktreeOpts.branch} branch`);

  // 4. Create the branch ref without ever replacing an existing ref.
  try {
    gitExec(cwd, ["branch", worktreeOpts.branch, commit]);
  } catch {
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      "Failed to create the local tracker branch.",
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }

  // 5. Push once when origin is configured; do not retry failed pushes as joins.
  if (remoteConfigured) {
    try {
      gitExec(cwd, ["push", "-u", "origin", worktreeOpts.branch]);
    } catch {
      throw new AgentrackError(
        ErrorCodes.PUSH_FAILED.result,
        "Could not confirm remote publication after creating the local tracker branch; the local branch remains available and initialization did not mount a worktree.",
        ErrorCodes.PUSH_FAILED.exitCode,
      );
    }
  }

  // 6. Ensure .gitignore entry
  ensureGitignoreEntry(cwd, worktreeOpts.dir);

  // 7. Mount worktree
  try {
    gitExec(cwd, ["worktree", "add", worktreeOpts.dir, worktreeOpts.branch]);
  } catch {
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      remoteConfigured
        ? "The tracker branch was confirmed published to origin and remains local, but its worktree could not be mounted."
        : "No origin push was attempted; the local tracker branch remains available, but its worktree could not be mounted.",
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }

  return {
    scenario: "fresh",
    path: resolve(cwd, worktreeOpts.dir),
    published: remoteConfigured,
    remote: remoteConfigured ? "configured" : "not-configured",
  };
}

/**
 * Scenario B: fetch remote branch, create tracking branch, mount worktree.
 */
function initJoinWorktreeUnsafe(cwd: string, opts?: WorktreeOptions): WorktreeInitSuccess {
  const worktreeOpts = opts ?? { branch: DEFAULT_BRANCH, dir: DEFAULT_DIR };
  // Refuse before fetching so a conflict cannot change local refs or contact a remote.
  rejectExistingLocalBranch(cwd, worktreeOpts.branch);
  // 1. Fetch the remote branch
  try {
    gitExec(cwd, ["fetch", "origin", worktreeOpts.branch]);
  } catch {
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      "Remote branch fetch failed; no local tracker worktree was mounted.",
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }

  // 2. Create local tracking branch without replacing an existing ref.
  try {
    gitExec(cwd, ["branch", worktreeOpts.branch, `origin/${worktreeOpts.branch}`]);
  } catch {
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      "Remote branch fetch completed, but the local tracking branch could not be created.",
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }

  // 3. Ensure .gitignore entry
  ensureGitignoreEntry(cwd, worktreeOpts.dir);

  // 4. Mount worktree
  try {
    gitExec(cwd, ["worktree", "add", worktreeOpts.dir, worktreeOpts.branch]);
  } catch {
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      "The local tracking branch was created but the worktree could not be mounted.",
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }

  return { scenario: "join", path: resolve(cwd, worktreeOpts.dir) };
}

/**
 * Initialize the agentrack worktree. Performs precondition checks, detects the
 * scenario, and delegates to the appropriate setup function.
 *
 * Returns the init result, or throws AgentrackError on failure.
 *
 * When opts is not provided, uses default branch/dir.
 */
function initWorktreeUnsafe(cwd: string, opts?: WorktreeOptions): WorktreeInitSuccess {
  const worktreeOpts = opts ?? { branch: DEFAULT_BRANCH, dir: DEFAULT_DIR };

  // Worktree inspection requires a Git repository; preserve the explicit
  // non-Git result so consumers can offer plain-directory initialization.
  if (!isGitRepo(cwd)) {
    throw new AgentrackError(
      ErrorCodes.NOT_A_GIT_REPO.result,
      "Not inside a git repository",
      ErrorCodes.NOT_A_GIT_REPO.exitCode,
    );
  }

  // Check if already initialized
  if (isWorktreeInitializedUnsafe(cwd, worktreeOpts)) {
    return { scenario: "already_initialized", path: resolve(cwd, worktreeOpts.dir) };
  }

  // Validate preconditions (throws on failure)
  checkPreconditions(cwd, worktreeOpts);

  // Detect scenario and delegate
  const scenario = detectInitScenarioUnsafe(cwd, worktreeOpts);
  if (scenario === "fresh") {
    return initFreshWorktreeUnsafe(cwd, worktreeOpts);
  }
  return initJoinWorktreeUnsafe(cwd, worktreeOpts);
}

export function initFreshWorktree(cwd: string, opts?: WorktreeOptions): WorktreeInitResult {
  return withPublicErrors(() => initFreshWorktreeUnsafe(cwd, opts));
}

export function initJoinWorktree(cwd: string, opts?: WorktreeOptions): WorktreeInitResult {
  return withPublicErrors(() => initJoinWorktreeUnsafe(cwd, opts));
}

export function initWorktree(cwd: string, opts?: WorktreeOptions): WorktreeInitResult {
  return withPublicErrors(() => initWorktreeUnsafe(cwd, opts));
}

/**
 * Stage and commit .gitignore changes (and pointer file if present) on the current code branch.
 * Used after initWorktree() to persist the worktree dir gitignore entry and pointer file.
 * No-op if there are no changes to commit.
 */
function hasCachedChanges(cwd: string): boolean {
  try {
    gitExec(cwd, ["diff", "--cached", "--quiet"]);
    return false;
  } catch (error) {
    if (typeof error === "object" && error !== null && "status" in error && error.status === 1) return true;
    throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "Unable to inspect staged Git changes.", ErrorCodes.INVALID_STATE.exitCode);
  }
}

function commitGitignoreChangeUnsafe(cwd: string, dir?: string): void {
  const entry = dir ?? DEFAULT_DIR;
  gitExec(cwd, ["add", ".gitignore"]);
  if (existsSync(join(cwd, ".agentrack.json"))) gitExec(cwd, ["add", ".agentrack.json"]);
  if (!hasCachedChanges(cwd)) return;
  try {
    gitExec(cwd, ["commit", "-m", `chore: add ${entry}/ to .gitignore`]);
  } catch {
    throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "Gitignore changes remain staged; the code-branch commit failed.", ErrorCodes.INVALID_STATE.exitCode);
  }
}

export function commitGitignoreChange(cwd: string, dir?: string): void | AgentrackError {
  return withPublicErrors(() => commitGitignoreChangeUnsafe(cwd, dir));
}

/**
 * Stage all changes in the worktree and commit them with the given message.
 * Used after tracker.init() to persist initial data to the worktree branch.
 */
function commitWorktreeDataUnsafe(cwd: string, message: string, opts?: WorktreeOptions): void {
  const dir = opts?.dir ?? DEFAULT_DIR;
  const worktreeDir = join(cwd, dir);
  gitExec(worktreeDir, ["add", "-A"]);
  if (!hasCachedChanges(worktreeDir)) return;
  try {
    gitExec(worktreeDir, ["commit", "-m", message]);
  } catch {
    throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "Tracker data remains staged; the local data commit failed.", ErrorCodes.INVALID_STATE.exitCode);
  }
}

export function commitWorktreeData(cwd: string, message: string, opts?: WorktreeOptions): void | AgentrackError {
  return withPublicErrors(() => commitWorktreeDataUnsafe(cwd, message, opts));
}

/**
 * Resolve the project root and worktree options for push/pull operations.
 *
 * `cwd` may be either the PROJECT ROOT (where `.agentrack.json` lives) or the
 * DATA DIR (the worktree itself, e.g. `.agentrack/` or `.e2edata/`). This
 * function walks up from `cwd` to locate the agentrack data directory, then
 * derives the project root as its parent. When no data directory is found, it
 * falls back to `cwd` itself (preserving the legacy "cwd is the project root"
 * behavior so existing callers keep working).
 *
 * When `opts` is not provided, the branch/dir are resolved from the pointer
 * file at the project root (via `resolveWorktreeOptions`), so callers do not
 * need to know whether a custom branch (e.g. `_e2edata`) is configured.
 *
 * @internal
 */
function resolveWorktreeContext(
  cwd: string,
  opts?: WorktreeOptions,
): { projectRoot: string; opts: WorktreeOptions } {
  const trackerDir = resolveTrackerDir(cwd);
  const projectRoot = trackerDir ? dirname(trackerDir) : resolve(cwd);
  const worktreeOpts = opts ?? resolveWorktreeOptions(projectRoot);
  return { projectRoot, opts: worktreeOpts };
}

/**
 * Stage all changes, auto-commit, and push to remote.
 *
 * `cwd` may be either the project root or the worktree/data directory; the
 * project root and active branch are resolved automatically. When `opts` is
 * provided it takes precedence over the pointer file.
 */
function pushWorktreeUnsafe(cwd: string, message?: string, opts?: WorktreeOptions): WorktreeSyncSuccess {
  const { projectRoot, opts: worktreeOpts } = resolveWorktreeContext(cwd, opts);
  const worktreeDir = join(projectRoot, worktreeOpts.dir);

  // Reject plain filesystem trackers before worktree probes, lock resolution,
  // staging, or any possibility of remote interaction.
  if (!isGitRepo(projectRoot)) {
    throw new AgentrackError(ErrorCodes.NOT_A_GIT_REPO.result, "Tracker data is not mounted in a Git worktree; push requires a Git repository.", ErrorCodes.NOT_A_GIT_REPO.exitCode);
  }

  // Verify worktree is initialized before resolving a lock identity (the worktree
  // may not exist yet); all Git sync work itself runs under the shared local lock.
  if (!isWorktreeInitializedUnsafe(projectRoot, worktreeOpts)) {
    throw new AgentrackError(
      ErrorCodes.NOT_INITIALIZED.result,
      "Agentrack not initialized. Run `agt init` first.",
      ErrorCodes.NOT_INITIALIZED.exitCode,
    );
  }

  return withSyncLock(worktreeDir, "push", (lock) => {
  const remote = hasRemote(projectRoot) ? "configured" : "not-configured";
  let localCommit: string | undefined;
  let hasStagedChanges = false;
  let hasUnpushedCommits = false;
  try {
    gitExec(worktreeDir, ["add", "-A"]);
    hasStagedChanges = hasCachedChanges(worktreeDir);

    if (hasStagedChanges) {
      const commitMessage = message || `sync: ${new Date().toISOString()}`;
      try {
        gitExec(worktreeDir, ["commit", "-m", commitMessage]);
      } catch {
        throw new AgentrackError(
          ErrorCodes.PUSH_FAILED.result,
          "Local tracker changes remain staged because the local commit failed.",
          ErrorCodes.PUSH_FAILED.exitCode,
        );
      }
    }

    try {
      const count = gitExec(worktreeDir, ["rev-list", "--count", "@{upstream}..HEAD"]).trim();
      hasUnpushedCommits = parseInt(count, 10) > 0;
    } catch {
      // Preserve current behavior: missing/unavailable upstream means attempt push.
      hasUnpushedCommits = true;
    }
    localCommit = gitExec(worktreeDir, ["rev-parse", "HEAD"]).trim();
  } catch (error) {
    let observationError: string | undefined;
    try { recordSyncStatusLocked(lock, worktreeOpts.branch, "push", { outcome: "failure", remote, ...(localCommit ? { localCommit } : {}) }); }
    catch { observationError = "Local sync observation could not be persisted."; }
    const failure = error instanceof AgentrackError ? error : new AgentrackError(
      ErrorCodes.PUSH_FAILED.result,
      "Local Git staging or inspection failed before remote publication.",
      ErrorCodes.PUSH_FAILED.exitCode,
    );
    if (observationError) Object.assign(failure, { observationError });
    throw failure;
  }
  if (!hasStagedChanges && !hasUnpushedCommits) {
    let observationError: string | undefined;
    try { recordSyncStatusLocked(lock, worktreeOpts.branch, "push", { outcome: "no-op", remote }); }
    catch { observationError = "Local sync observation could not be persisted."; }
    return { synced: false, message: "No changes to sync", localCommit, published: false, ...(observationError ? { observationError } : {}) };
  }

  // Push to remote; keep the existing command and semantics exactly.
  if (remote === "configured") {
    try {
      gitExec(worktreeDir, ["push"]);
    } catch {
      let observationError: string | undefined;
      try { recordSyncStatusLocked(lock, worktreeOpts.branch, "push", { outcome: "failure", remote, localCommit }); }
      catch { observationError = "Local sync observation could not be persisted."; }
      const error = new AgentrackError(
        ErrorCodes.PUSH_FAILED.result,
        `Remote publication failed; local commit ${localCommit} remains available.`,
        ErrorCodes.PUSH_FAILED.exitCode,
      );
      if (observationError) Object.assign(error, { observationError });
      throw error;
    }
  }

  let observationError: string | undefined;
  try { recordSyncStatusLocked(lock, worktreeOpts.branch, "push", { outcome: remote === "configured" ? "success" : "local-only", remote, localCommit }); }
  catch { observationError = "Local sync observation could not be persisted."; }
  return {
    synced: true,
    commitCount: hasStagedChanges ? 1 : 0,
    localCommit,
    published: remote === "configured",
    ...(observationError ? { observationError } : {}),
  };
  });
}

/** @internal Finalize a successful Git pull without conflating evidence failures with Git failure. */
export function finalizeSuccessfulPull(
  lock: Parameters<typeof recordSyncStatusLocked>[0],
  branch: string,
  remote: "configured" | "not-configured" | "unknown",
  updated: boolean,
  inspectLocalCommit: () => string,
): WorktreePullSuccess & { warning?: string } {
  let localCommit: string | undefined;
  let warning: string | undefined;
  try { localCommit = inspectLocalCommit(); }
  catch { warning = "Git pull succeeded, but the resulting local commit could not be inspected."; }

  let observationError: string | undefined;
  try { recordSyncStatusLocked(lock, branch, "pull", { outcome: "success", remote, ...(localCommit ? { localCommit } : {}) }); }
  catch { observationError = "Local sync observation could not be persisted."; }
  return {
    updated,
    ...(localCommit ? { localCommit } : {}),
    ...(warning ? { warning } : {}),
    ...(observationError ? { observationError } : {}),
  };
}

/**
 * Pull latest from remote into the worktree.
 *
 * `cwd` may be either the project root or the worktree/data directory; the
 * project root and active branch are resolved automatically. When `opts` is
 * provided it takes precedence over the pointer file.
 */
function pullWorktreeUnsafe(cwd: string, opts?: WorktreeOptions): WorktreePullSuccess & { warning?: string } {
  const { projectRoot, opts: worktreeOpts } = resolveWorktreeContext(cwd, opts);
  const worktreeDir = join(projectRoot, worktreeOpts.dir);

  // Reject plain filesystem trackers before worktree probes or remote interaction.
  if (!isGitRepo(projectRoot)) {
    throw new AgentrackError(ErrorCodes.NOT_A_GIT_REPO.result, "Tracker data is not mounted in a Git worktree; pull requires a Git repository.", ErrorCodes.NOT_A_GIT_REPO.exitCode);
  }

  // Verify worktree is initialized
  if (!isWorktreeInitializedUnsafe(projectRoot, worktreeOpts)) {
    throw new AgentrackError(
      ErrorCodes.NOT_INITIALIZED.result,
      "Agentrack not initialized. Run `agt init` first.",
      ErrorCodes.NOT_INITIALIZED.exitCode,
    );
  }

  return withSyncLock(worktreeDir, "pull", (lock) => {
    const remote = hasRemote(projectRoot) ? "configured" : "not-configured";
    let output: string;
    try {
      output = gitExec(worktreeDir, ["pull"]);
    } catch {
      let observationError: string | undefined;
      try { recordSyncStatusLocked(lock, worktreeOpts.branch, "pull", { outcome: "failure", remote }); }
      catch { observationError = "Local sync observation could not be persisted."; }
      const failure = new AgentrackError(
        ErrorCodes.PULL_FAILED.result,
        "Remote pull failed; local tracker data was not confirmed updated.",
        ErrorCodes.PULL_FAILED.exitCode,
      );
      if (observationError) Object.assign(failure, { observationError });
      throw failure;
    }

    // Git pull succeeded. Evidence retrieval and evidence persistence are
    // independent best-effort steps and cannot turn that success into PULL_FAILED.
    return finalizeSuccessfulPull(lock, worktreeOpts.branch, remote, !output.includes("Already up to date"),
      () => gitExec(worktreeDir, ["rev-parse", "HEAD"]).trim());
  });
}

/** Explicit push boundary: failures are returned as AgentrackError values. */
export function pushWorktree(cwd: string, message?: string, opts?: WorktreeOptions): WorktreeSyncResult {
  return withPublicErrors(() => pushWorktreeUnsafe(cwd, message, opts));
}

/** Explicit pull boundary: failures are returned as AgentrackError values. */
export function pullWorktree(cwd: string, opts?: WorktreeOptions): WorktreePullResult | (WorktreePullSuccess & { warning?: string }) {
  return withPublicErrors(() => pullWorktreeUnsafe(cwd, opts));
}
