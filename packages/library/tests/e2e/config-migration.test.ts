/** E2E: explicit configuration and migration CLI operations. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  E2E_DATA_BRANCH,
  assertError,
  createEphemeralDir,
  ensureE2EWorktree,
  getTrackerDir,
  initGitRepo,
  parseJson,
  resetWorktreeData,
  rmEphemeralDir,
  runAgt,
} from "./setup";

describe("E2E: config and migration CLI", () => {
  let dir: string;
  let trackerDir: string;

  beforeAll(async () => {
    dir = createEphemeralDir();
    initGitRepo(dir);
    await ensureE2EWorktree(dir, E2E_DATA_BRANCH);
    trackerDir = getTrackerDir(dir, E2E_DATA_BRANCH);
  });

  beforeEach(() => resetWorktreeData(dir, E2E_DATA_BRANCH));
  afterAll(() => rmEphemeralDir(dir));

  test("config view and JSON update expose only level/status configuration", async () => {
    const initial = parseJson((await runAgt(["config", "view"], dir)).stdout);
    expect(initial.auth).toBeDefined();

    const changes = {
      nestingLevels: ["initiative", "task"],
      levelStatuses: [
        { pending: ["idea"], ready: ["ready"], closed: ["complete"] },
        { pending: ["draft"], ready: ["in_progress"], closed: ["shipped"] },
      ],
    };
    const updated = await runAgt(["config", "update", "--json", JSON.stringify(changes)], dir);
    expect(updated.exitCode).toBe(0);
    expect(parseJson(updated.stdout)).toEqual({ result: "OK" });
    expect(parseJson((await runAgt(["config", "view"], dir)).stdout)).toMatchObject(changes);
  });

  test("malformed or invalid configuration is an error and does not write", async () => {
    const before = parseJson((await runAgt(["config", "view"], dir)).stdout);

    assertError(await runAgt(["config", "update", "--json", "{"], dir), "INVALID_PARAMS", 10);
    assertError(
      await runAgt(["config", "update", "--json", JSON.stringify({ nestingLevels: [] })], dir),
      "INVALID_PARAMS",
      10,
    );
    expect(parseJson((await runAgt(["config", "view"], dir)).stdout)).toEqual(before);
  });

  test("status-category list does not implicitly migrate legacy data", async () => {
    installLegacyTracker(trackerDir);

    const result = await runAgt(["list", "--status-category", "ready"], dir);
    expect(result.exitCode).not.toBe(0);
    expect(parseJson(result.stderr).result).toBe("INVALID_STATE");
    expect(existsSync(join(trackerDir, ".agentrack-format.json"))).toBe(true);
    expect(readJsonFile(join(trackerDir, ".agentrack-format.json"))).toEqual({ formatVersion: 0 });
    expect(parseJson(readText(join(trackerDir, "issues/root.json")))).toHaveLength(2);
  });

  test("migration defaults to dry-run; --apply is explicit and returns verified backup path", async () => {
    installLegacyTracker(trackerDir);

    const dryRun = await runAgt(["migrate"], dir);
    expect(dryRun.exitCode).toBe(0);
    expect(parseJson(dryRun.stdout)).toMatchObject({
      operation: "dry-run",
      valid: true,
      sourceVersion: 0,
    });
    expect(parseJson(readText(join(trackerDir, ".agentrack-format.json")))).toEqual({
      formatVersion: 0,
    });
    expect(parseJson(readText(join(trackerDir, "issues/root.json")))).toHaveLength(2);

    const applied = await runAgt(["migrate", "--apply"], dir);
    expect(applied.exitCode).toBe(0);
    const result = parseJson(applied.stdout);
    expect(result).toMatchObject({ operation: "apply", valid: true, applied: true });
    expect(typeof result.backupPath).toBe("string");
    expect(existsSync(result.backupPath)).toBe(true);
    expect(parseJson(readText(join(trackerDir, ".agentrack-format.json")))).toEqual({
      formatVersion: 1,
    });
  });

  test("invalid migration emits structured diagnostics and does not write", async () => {
    installLegacyTracker(trackerDir, "unconfigured-status");
    const before = readText(join(trackerDir, "issues/root.json"));

    const result = await runAgt(["migrate", "--apply"], dir);
    assertError(result, "MIGRATION_INVALID", 15);
    expect(parseJson(result.stderr).diagnostics.length).toBeGreaterThan(0);
    expect(readText(join(trackerDir, "issues/root.json"))).toBe(before);
    expect(readJsonFile(join(trackerDir, ".agentrack-format.json"))).toEqual({ formatVersion: 0 });
  });

  test("help documents explicit migration apply and same-depth reparenting", async () => {
    const migrationHelp = await runAgt(["migrate", "--help"], dir);
    expect(migrationHelp.stdout).toContain("--apply");
    expect(migrationHelp.stdout).toContain("backup");

    const updateHelp = await runAgt(["update", "--help"], dir);
    expect(updateHelp.stdout).toContain("preserving the current level");

    const listHelp = await runAgt(["list", "--help"], dir);
    expect(listHelp.stdout).toContain("status-category");
    expect(listHelp.stdout).toContain("pending|ready|closed");
  });
});

function installLegacyTracker(path: string, status = "in-progress"): void {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(join(path, "issues"), { recursive: true });
  const events = [
    { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "alice" },
    {
      type: "update",
      timestamp: "2025-01-01T00:00:01.000Z",
      author: "alice",
      content: {
        title: "Legacy root",
        parentId: null,
        status,
        assignee: null,
        tags: [],
        priority: 3,
      },
    },
  ];
  const entry = {
    id: "root",
    title: "Legacy root",
    path: "issues/root.json",
    status,
    assignee: null,
    parentId: null,
    tags: [],
    priority: 3,
  };
  writeFileSync(
    join(path, "config.json"),
    JSON.stringify({ auth: { mode: "open", defaultUser: "anonymous" } }),
  );
  writeFileSync(
    join(path, "index.json"),
    JSON.stringify({ open: [entry], closed: [], childrenOf: {} }),
  );
  writeFileSync(join(path, "dependencies.json"), JSON.stringify({ blockedBy: {}, blocks: {} }));
  writeFileSync(join(path, "users.json"), JSON.stringify({ users: [] }));
  writeFileSync(join(path, ".agentrack-format.json"), JSON.stringify({ formatVersion: 0 }));
  writeFileSync(join(path, "issues/root.json"), JSON.stringify(events));
}

function readText(path: string): string {
  return readFileSync(path, "utf8");
}

function readJsonFile(path: string): unknown {
  return JSON.parse(readText(path)) as unknown;
}
