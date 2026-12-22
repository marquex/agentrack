import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import { initWorktree, pushWorktree, WORKTREE_BRANCH, WORKTREE_DIR } from "../../src/core/worktree";
import { AgentrackError } from "../../src/core/errors";

const BIN_PATH = join(import.meta.dir, "..", "..", "src", "bin.ts");
const roots: string[] = [];

function tempDir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  roots.push(path);
  return realpathSync(path);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function createLocalProject(root: string): string {
  const project = join(root, "project");
  mkdirSync(project);
  git(project, "init", "-b", "main");
  git(project, "config", "user.email", "sync-status-test@example.invalid");
  git(project, "config", "user.name", "Sync Status Test");
  writeFileSync(join(project, "README.md"), "fixture\n");
  git(project, "add", "README.md");
  git(project, "commit", "-m", "initial");
  return project;
}

async function readStatus(project: string, blockerDir: string, gitCalls: string) {
  const env = { ...process.env, PATH: `${blockerDir}:${process.env.PATH ?? ""}`, SYNC_STATUS_GIT_CALLS: gitCalls };
  const child = spawn({ cmd: [process.execPath, "run", BIN_PATH, "sync-status"], cwd: project, env, stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(child.stdout).text();
  const stderr = await new Response(child.stderr).text();
  return { stdout, stderr, exitCode: await child.exited };
}

function blockGitCalls(root: string): { blockerDir: string; calls: string } {
  const blockerDir = join(root, "git-blocker");
  mkdirSync(blockerDir);
  const calls = join(root, "git-calls.log");
  const blocker = join(blockerDir, "git");
  writeFileSync(blocker, `#!/bin/sh\nprintf 'called\\n' >> "$SYNC_STATUS_GIT_CALLS"\nexit 97\n`);
  execFileSync("chmod", ["+x", blocker]);
  return { blockerDir, calls };
}

describe("CLI sync-status reflects detectable unpushed work", () => {
  test("reports a real no-remote push as local-only and status reads do not invoke Git", async () => {
    const root = tempDir("agentrack-sync-status-no-remote-");
    const project = createLocalProject(root);
    const initialized = initWorktree(project);
    expect(initialized).not.toBeInstanceOf(AgentrackError);
    expect(git(project, "worktree", "list", "--porcelain")).toContain(`worktree ${join(project, WORKTREE_DIR)}`);

    writeFileSync(join(project, WORKTREE_DIR, "local-change.txt"), "local only\n");
    const pushed = pushWorktree(project, undefined, { branch: WORKTREE_BRANCH, dir: WORKTREE_DIR });
    expect(pushed).not.toBeInstanceOf(AgentrackError);
    if (pushed instanceof AgentrackError) throw pushed;
    expect(pushed.published).toBe(false);

    const { blockerDir, calls } = blockGitCalls(root);
    const result = await readStatus(project, blockerDir, calls);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      result: "OK",
      remote: "not-configured",
      push: { lastAttempt: { outcome: "local-only", localCommit: pushed.localCommit } },
    });
    expect(await Bun.file(calls).exists()).toBe(false);
  });

  test("reports failed publication and preserves the prior successful push evidence", async () => {
    const root = tempDir("agentrack-sync-status-failed-push-");
    const remote = join(root, "remote.git");
    mkdirSync(remote);
    git(remote, "init", "--bare");
    const project = createLocalProject(root);
    git(project, "remote", "add", "origin", remote);
    git(project, "push", "-u", "origin", "main");
    const initialized = initWorktree(project);
    expect(initialized).not.toBeInstanceOf(AgentrackError);
    expect(git(project, "worktree", "list", "--porcelain")).toContain(`worktree ${join(project, WORKTREE_DIR)}`);

    writeFileSync(join(project, WORKTREE_DIR, "published.txt"), "first push\n");
    const successfulPush = pushWorktree(project, undefined, { branch: WORKTREE_BRANCH, dir: WORKTREE_DIR });
    expect(successfulPush).not.toBeInstanceOf(AgentrackError);
    if (successfulPush instanceof AgentrackError) throw successfulPush;
    expect(successfulPush.published).toBe(true);

    git(project, "remote", "set-url", "origin", join(root, "unavailable.git"));
    writeFileSync(join(project, WORKTREE_DIR, "unpublished.txt"), "failed push\n");
    const failedPush = pushWorktree(project, undefined, { branch: WORKTREE_BRANCH, dir: WORKTREE_DIR });
    expect(failedPush).toBeInstanceOf(AgentrackError);
    if (!(failedPush instanceof AgentrackError)) throw new Error("Expected the real push to fail");
    expect(failedPush.result).toBe("PUSH_FAILED");
    const failedLocalCommit = /local commit ([0-9a-f]{40,64}) remains available/.exec(failedPush.message)?.[1];
    expect(failedLocalCommit).toBeTruthy();
    expect(failedLocalCommit).not.toBe(successfulPush.localCommit);

    const { blockerDir, calls } = blockGitCalls(root);
    const result = await readStatus(project, blockerDir, calls);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      result: "OK",
      remote: "configured",
      push: {
        lastAttempt: { outcome: "failure", localCommit: failedLocalCommit },
        lastSuccess: { outcome: "success", localCommit: successfulPush.localCommit },
      },
    });
    expect(await Bun.file(calls).exists()).toBe(false);
  });
});
