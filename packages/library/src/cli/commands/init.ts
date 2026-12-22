import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { AgentrackError, ErrorCodes } from "../../core/errors";
import { Tracker } from "../../core/tracker";
import {
  DEFAULT_BRANCH,
  commitGitignoreChange,
  commitWorktreeData,
  initWorktree,
  isWorktreeInitialized,
} from "../../core/worktree";
import { normalizeBranchName, writeBranchPointer, defaultWorktreeOptions } from "../../core/branch-config";
import type { WorktreeOptions } from "../../core/branch-config";
import { writeStderr, writeStdout } from "../output";

/**
 * Handler for the `agt init` command.
 *
 * When inside a git repo, sets up a git worktree for agentrack data
 * (orphan branch, default _agentrack). When not inside a git repo, falls back
 * to classic Tracker.init() which creates a plain directory.
 *
 * Accepts optional `--branch <name>` flag to customize the branch/directory names.
 */
export async function initAction(options?: { branch?: string }): Promise<void> {
  try {
    const cwd = process.cwd();

    // Resolve branch/directory from flag or defaults
    let opts: WorktreeOptions;
    if (options?.branch !== undefined) {
      const normalized = normalizeBranchName(options.branch);
      if (normalized instanceof AgentrackError) throw normalized;
      opts = normalized;
    } else {
      opts = defaultWorktreeOptions();
    }

    // Avoid worktree APIs outside Git: their returned generic public error
    // cannot distinguish a non-repository from another Git failure.
    if (!isGitRepository(cwd)) {
      const result = await new Tracker().init(opts.dir);
      if (result instanceof AgentrackError) throw result;
      writeStdout(result);
      process.exit(0);
    }

    // Try worktree-based init (only works in git repos)
    try {
      // Initialization is intentionally non-idempotent: never mutate an existing
      // destination (including a mounted worktree) on a repeated init.
      const initialized = isWorktreeInitialized(cwd, opts);
      if (initialized instanceof AgentrackError) throw initialized;
      if (initialized) {
        throw new AgentrackError(
          ErrorCodes.INVALID_STATE.result,
          `Cannot initialize: destination ${resolve(cwd, opts.dir)} already exists and is initialized. ` +
            "Existing tracker data was left unchanged. Choose another --branch or inspect the existing tracker.",
          ErrorCodes.INVALID_STATE.exitCode,
        );
      }

      // Perform worktree setup (checks preconditions, detects scenario, mounts)
      const worktreeResult = initWorktree(cwd, opts);
      if (worktreeResult instanceof AgentrackError) throw worktreeResult;
      if (worktreeResult.scenario === "already_initialized") {
        throw new AgentrackError(
          ErrorCodes.INVALID_STATE.result,
          `Cannot initialize: destination ${worktreeResult.path} is already initialized. Existing tracker data was left unchanged.`,
          ErrorCodes.INVALID_STATE.exitCode,
        );
      }

      // The worktree already contains data files from the plumbing commands
      // (or remote fetch). We only need to ensure the issues/ directory exists
      // (plumbing creates files but not the issues/ subdirectory).
      const issuesDir = join(resolve(cwd, opts.dir), "issues");
      if (!existsSync(issuesDir)) {
        mkdirSync(issuesDir, { recursive: true });
      }

      // Ensure mentions.json exists (upgrade scenario for joins)
      const mentionsPath = join(resolve(cwd, opts.dir), "mentions.json");
      if (!existsSync(mentionsPath)) {
        writeFileSync(mentionsPath, "{}\n", "utf-8");
      }

      // Write branch to config.json inside the worktree (only for non-default)
      if (opts.branch !== DEFAULT_BRANCH) {
        writeBranchToConfig(cwd, opts);
      }

      // Write pointer file at repo root for discovery
      if (opts.branch !== DEFAULT_BRANCH) {
        const pointerWrite = writeBranchPointer(cwd, opts.branch);
        if (pointerWrite instanceof AgentrackError) throw pointerWrite;
      }

      // Auto-commit gitignore change and initialized data (fresh scenario)
      if (worktreeResult.scenario === "fresh") {
        // Also commit the pointer file if present
        const gitignoreCommit = commitGitignoreChange(cwd, opts.dir);
        if (gitignoreCommit instanceof AgentrackError) throw gitignoreCommit;
        const dataCommit = commitWorktreeData(cwd, `init agentrack data`, opts);
        if (dataCommit instanceof AgentrackError) throw dataCommit;
      }

      writeStdout({
        result: "OK",
        scenario: worktreeResult.scenario,
        path: worktreeResult.path,
        ...(worktreeResult.scenario === "fresh"
          ? { published: worktreeResult.published, remote: worktreeResult.remote }
          : {}),
      });
      process.exit(0);
    } catch (worktreeErr) {
      // If not a git repo, fall back to classic directory-based init
      if (
        worktreeErr instanceof AgentrackError &&
        worktreeErr.result === "NOT_A_GIT_REPO"
      ) {
        const tracker = new Tracker();
        const result = await tracker.init(opts.dir);
        if (result instanceof AgentrackError) throw result;
        writeStdout(result);
        process.exit(0);
      }
      throw worktreeErr;
    }
  } catch (err) {
    if (err instanceof AgentrackError) {
      writeStderr({ result: err.result, message: err.message });
      process.exit(err.exitCode);
    }
    // Unexpected errors
    writeStderr({ result: "INTERNAL_ERROR", message: (err as Error).message });
    process.exit(1);
  }
}

function isGitRepository(cwd: string): boolean {
  try {
    return execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() === "true";
  } catch {
    return false;
  }
}

/**
 * Write the branch name into config.json inside the worktree.
 */
function writeBranchToConfig(cwd: string, opts: WorktreeOptions): void {
  const configPath = resolve(cwd, opts.dir, "config.json");
  if (!existsSync(configPath)) return;

  try {
    const content = readFileSync(configPath, "utf-8");
    const config = JSON.parse(content) as Record<string, unknown>;
    config["branch"] = opts.branch;
    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf-8");
  } catch {
    // Non-critical — config update is best-effort
  }
}
