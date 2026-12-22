import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTestDir, createTestDir, runCLI } from "./commands/cli-test-helper";

const dirs: string[] = [];
function fixture(): string {
  const dir = createTestDir("agentrack-cli-p4");
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) cleanupTestDir(dir);
});
async function json<T>(dir: string, ...args: string[]): Promise<T> {
  const result = await runCLI(dir, ...args);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout) as T;
}

describe("P4 roadmap, milestone, and session CLI", () => {
  test("roadmap and milestone CRUD, remaining work, nullable fields, and explicit deletion", async () => {
    const dir = fixture();
    await json(dir, "init");
    const roadmap = await json<{ id: string }>(dir, "roadmaps", "create", "--title", "Roadmap");
    expect((await json<unknown[]>(dir, "roadmaps", "list")).length).toBe(1);
    expect((await json<{ id: string }>(dir, "roadmaps", "view", roadmap.id)).id).toBe(roadmap.id);
    await json(dir, "roadmaps", "update", roadmap.id, "--title", "Updated");
    const issue = await json<{ id: string }>(dir, "create", "Trigger");
    const milestone = await json<{
      id: string;
      targetCompletionDate: string | null;
      triggerIssueId: string | null;
    }>(
      dir,
      "milestones",
      "create",
      "--title",
      "Ship",
      "--roadmap-id",
      roadmap.id,
      "--target-completion-date",
      "2030-02-28",
      "--trigger-issue-id",
      issue.id,
    );
    expect(milestone.targetCompletionDate).toBe("2030-02-28");
    expect(milestone.triggerIssueId).toBe(issue.id);
    expect((await json<{ id: string }>(dir, "milestones", "view", milestone.id)).id).toBe(
      milestone.id,
    );
    expect(
      (await json<unknown[]>(dir, "milestones", "list", "--roadmap-id", roadmap.id)).length,
    ).toBe(1);
    await json(
      dir,
      "milestones",
      "update",
      milestone.id,
      "--target-completion-date",
      "null",
      "--trigger-issue-id",
      "null",
      "--assignee",
      "null",
    );
    const remaining = await json<{ graph: unknown }>(
      dir,
      "milestones",
      "remaining-work",
      milestone.id,
    );
    expect(remaining.graph).toBeDefined();
    const invalidDate = await runCLI(
      dir,
      "milestones",
      "update",
      milestone.id,
      "--target-completion-date",
      "2030-02-30",
    );
    expect(invalidDate.exitCode).toBe(10);
    expect(invalidDate.stdout).toBe("");
    expect(JSON.parse(invalidDate.stderr)).toMatchObject({ result: "INVALID_PARAMS" });
    await json(dir, "milestones", "delete", milestone.id);
    await json(dir, "roadmaps", "delete", roadmap.id);
    expect((await json<unknown[]>(dir, "roadmaps", "list")).length).toBe(0);
  });

  test("session references are explicit, listable, removable, and error output is JSON", async () => {
    const dir = fixture();
    await json(dir, "init");
    const issue = await json<{ id: string }>(dir, "create", "Issue");
    const added = await json<{ id: string; uri?: string }>(
      dir,
      "sessions",
      "add",
      issue.id,
      "--provider",
      "local",
      "--external-session-id",
      "session-secret-id",
      "--uri",
      "file:///private/session",
    );
    expect(added.uri).toBe("file:///private/session");
    expect((await json<unknown[]>(dir, "sessions", "list", issue.id)).length).toBe(1);
    await json(dir, "sessions", "remove", issue.id, added.id);
    expect((await json<unknown[]>(dir, "sessions", "list", issue.id)).length).toBe(0);
    const failed = await runCLI(dir, "roadmaps", "view", "00000000-0000-4000-8000-000000000000");
    expect(failed.exitCode).toBe(5);
    expect(failed.stdout).toBe("");
    expect(JSON.parse(failed.stderr)).toMatchObject({ result: "NOT_FOUND" });
  });

  test("strict auth rejects P4 writes with the public token-required error", async () => {
    const dir = fixture();
    await json(dir, "init");
    const configPath = join(dir, ".agentrack", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      auth: { mode: string; defaultUser: string };
    };
    config.auth.mode = "strict";
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

    const result = await runCLI(dir, "roadmaps", "create", "--title", "Restricted");
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({ result: "TOKEN_REQUIRED" });
  });
});
