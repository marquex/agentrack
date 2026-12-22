import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentrackError, SyncStatusStore, Tracker, applyMigration, commitGitignoreChange, commitWorktreeData, dryRunMigration, initFreshWorktree, initJoinWorktree, initWorktree, isWorktreeInitialized, normalizeBranchName, pullWorktree, pushWorktree, readBranchPointer, resolveTrackerDir, resolveWorktreeOptions, writeBranchPointer } from "../../src";
import { runTrackerOperation } from "../../src/core/tracker-transaction";

describe("public error-as-value boundary", () => {
  test("tracker operations return structured errors for missing and invalid trackers", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      const tracker = new Tracker(root);
      expect("next" in tracker).toBe(false);
      expect(String(tracker)).toBe("[object Object]");
      expect(Reflect.apply(tracker.hasOwnProperty, tracker, ["cwd"])).toBe(true);
      const missing = await tracker.view("agt-missing" as never);
      expect(missing).toBeInstanceOf(AgentrackError);
      if (missing instanceof AgentrackError) expect(missing.result).toBe("NOT_INITIALIZED");

      const initialized = await tracker.init();
      expect(initialized).not.toBeInstanceOf(AgentrackError);
      const duplicate = await tracker.init();
      expect(duplicate).toBeInstanceOf(AgentrackError);
      const invalid = await tracker.update("agt-missing" as never, {});
      expect(invalid).toBeInstanceOf(AgentrackError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("user registration and management failures are AgentrackError without writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      const tracker = new Tracker(root);
      await tracker.init();
      const registration = await tracker.usersRegister("Alice");
      expect(registration).not.toBeInstanceOf(AgentrackError);
      const usersPath = join(root, ".agentrack", "users.json");
      const before = await readFile(usersPath, "utf8");

      const duplicate = await tracker.usersRegister("ALICE");
      expect(duplicate).toBeInstanceOf(AgentrackError);
      if (duplicate instanceof AgentrackError) {
        expect(duplicate.result).toBe("USER_ALREADY_EXISTS");
        expect(duplicate.exitCode).toBe(8);
      }
      expect(await readFile(usersPath, "utf8")).toBe(before);

      const missing = await tracker.usersRevoke("missing-user");
      expect(missing).toBeInstanceOf(AgentrackError);
      if (missing instanceof AgentrackError) {
        expect(missing.result).toBe("USER_NOT_FOUND");
        expect(missing.exitCode).toBe(9);
      }
      expect(await readFile(usersPath, "utf8")).toBe(before);

      const denied = await tracker.usersRegenerate("alice");
      expect(denied).toBeInstanceOf(AgentrackError);
      if (denied instanceof AgentrackError) {
        expect(denied.result).toBe("INVALID_TOKEN");
        expect(denied.exitCode).toBe(3);
      }
      expect(await readFile(usersPath, "utf8")).toBe(before);

      const unknown = await tracker.usersRegenerate("anonymous");
      expect(unknown).toBeInstanceOf(AgentrackError);
      if (unknown instanceof AgentrackError) expect(unknown.result).toBe("USER_NOT_FOUND");
      expect(await readFile(usersPath, "utf8")).toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("an error returned after staged writes aborts the transaction", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      const tracker = new Tracker(root);
      const initialized = await tracker.init();
      expect(initialized).not.toBeInstanceOf(AgentrackError);
      const configPath = join(root, ".agentrack", "config.json");
      const before = await readFile(configPath, "utf8");
      const operation = runTrackerOperation(join(root, ".agentrack"), "boundary-test", (context) => {
        context.write("config.json", "{}\\n");
        return new AgentrackError("INVALID_PARAMS", "Rejected after staging.", 10);
      });
      await expect(operation).rejects.toBeInstanceOf(AgentrackError);
      expect(await readFile(configPath, "utf8")).toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("exported resolution, branch-pointer, and worktree inspection operations return errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      expect(readBranchPointer(root)).toBeNull();
      await writeFile(join(root, ".agentrack.json"), "not-json");
      expect(readBranchPointer(root)).toBeInstanceOf(AgentrackError);
      expect(resolveWorktreeOptions(root)).toBeInstanceOf(AgentrackError);
      expect(resolveTrackerDir(root)).toBeInstanceOf(AgentrackError);
      expect(writeBranchPointer(join(root, "missing-parent"), "_x")).toBeInstanceOf(AgentrackError);
      expect(isWorktreeInitialized(root)).toBeInstanceOf(AgentrackError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("SyncStatusStore returns errors for operational failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      const store = new SyncStatusStore(join(root, "missing-worktree"), "_agentrack");
      expect(await store.read()).toBeInstanceOf(AgentrackError);
      expect(await store.recordPull({ outcome: "invalid" as never })).toBeInstanceOf(AgentrackError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("branch normalization returns validation errors as values", () => {
    expect(normalizeBranchName("valid-name")).toEqual({ branch: "_valid-name", dir: ".valid-name" });
    expect(normalizeBranchName("bad/name")).toBeInstanceOf(AgentrackError);
  });

  test("fresh init reports remote publication evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    const local = join(root, "local");
    try {
      execFileSync("git", ["init", local], { stdio: "ignore" });
      execFileSync("git", ["-C", local, "config", "user.name", "Boundary Test"]);
      execFileSync("git", ["-C", local, "config", "user.email", "boundary@example.invalid"]);
      const result = initFreshWorktree(local);
      expect(result).not.toBeInstanceOf(AgentrackError);
      if (!(result instanceof AgentrackError) && result.scenario === "fresh") {
        expect(result.published).toBe(false);
        expect(result.remote).toBe("not-configured");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("mount failure after successful push reports confirmed publication", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    const remote = join(root, "remote.git");
    const local = join(root, "local");
    try {
      execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
      execFileSync("git", ["init", local], { stdio: "ignore" });
      execFileSync("git", ["-C", local, "config", "user.name", "Boundary Test"]);
      execFileSync("git", ["-C", local, "config", "user.email", "boundary@example.invalid"]);
      execFileSync("git", ["-C", local, "remote", "add", "origin", remote]);
      await mkdir(join(local, ".agentrack"));
      await writeFile(join(local, ".agentrack", "keep.txt"), "prevent mount\n");
      const result = initFreshWorktree(local);
      expect(result).toBeInstanceOf(AgentrackError);
      if (result instanceof AgentrackError) {
        expect(result.message).toContain("confirmed published to origin");
      }
      expect(() => execFileSync("git", ["--git-dir", remote, "show-ref", "--verify", "refs/heads/_agentrack"])).not.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("worktree initialization exports return errors instead of throwing", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      expect(initFreshWorktree(root)).toBeInstanceOf(AgentrackError);
      expect(initJoinWorktree(root)).toBeInstanceOf(AgentrackError);
      expect(initWorktree(root)).toBeInstanceOf(AgentrackError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("commit helpers return errors for Git failures instead of swallowing them", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      expect(commitGitignoreChange(root)).toBeInstanceOf(AgentrackError);
      expect(commitWorktreeData(root, "test")).toBeInstanceOf(AgentrackError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("fresh init surfaces remote publication failure without retrying as join", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    const remote = join(root, "remote.git");
    const seed = join(root, "seed");
    const local = join(root, "local");
    try {
      execFileSync("git", ["init", "--bare", remote]);
      execFileSync("git", ["init", seed]);
      execFileSync("git", ["-C", seed, "config", "user.name", "Boundary Test"]);
      execFileSync("git", ["-C", seed, "config", "user.email", "boundary@example.invalid"]);
      execFileSync("git", ["-C", seed, "checkout", "-b", "_agentrack"]);
      execFileSync("git", ["-C", seed, "commit", "--allow-empty", "-m", "remote conflict"]);
      execFileSync("git", ["-C", seed, "remote", "add", "origin", remote]);
      execFileSync("git", ["-C", seed, "push", "origin", "_agentrack"]);
      execFileSync("git", ["init", local]);
      execFileSync("git", ["-C", local, "remote", "add", "origin", remote]);

      const result = initFreshWorktree(local);
      expect(result).toBeInstanceOf(AgentrackError);
      if (result instanceof AgentrackError) expect(result.result).toBe("PUSH_FAILED");
      expect(() => execFileSync("git", ["-C", local, "show-ref", "--verify", "refs/heads/_agentrack"])).not.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("migration errors are values and plain-filesystem push/pull return NOT_A_GIT_REPO", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-public-api-"));
    try {
      for (const result of [await dryRunMigration(join(root, "missing")), await applyMigration(join(root, "missing"))]) {
        expect(result).toBeInstanceOf(AgentrackError);
      }
      const tracker = new Tracker(root);
      const initialized = await tracker.init();
      expect(initialized).not.toBeInstanceOf(AgentrackError);
      const configPath = join(root, ".agentrack", "config.json");
      const before = await readFile(configPath, "utf8");
      const push = pushWorktree(root);
      const pull = pullWorktree(root);
      expect(push).toBeInstanceOf(AgentrackError);
      expect(pull).toBeInstanceOf(AgentrackError);
      if (push instanceof AgentrackError) expect(push.result).toBe("NOT_A_GIT_REPO");
      if (pull instanceof AgentrackError) expect(pull.result).toBe("NOT_A_GIT_REPO");
      expect(await readFile(configPath, "utf8")).toBe(before);
      expect(existsSync(join(root, ".git"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
