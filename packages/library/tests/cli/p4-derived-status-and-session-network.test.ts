import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { cleanupTestDir, createTestDir, runCLI } from "./commands/cli-test-helper";

const dirs: string[] = [];
function fixture(): string {
  const dir = createTestDir("agentrack-cli-p4-evidence");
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

describe("C4 CLI derived status, blocker traversal, and session URI privacy", () => {
  test("remaining-work CLI reports derived completion and traverses blocker chains", async () => {
    const dir = fixture();
    await json(dir, "init");
    const trigger = await json<{ id: string }>(dir, "create", "Trigger");
    const blocker = await json<{ id: string }>(dir, "create", "Direct blocker");
    const upstream = await json<{ id: string }>(dir, "create", "Upstream blocker");
    await json(dir, "blockages", "add", trigger.id, "--by", blocker.id);
    await json(dir, "blockages", "add", blocker.id, "--by", upstream.id);
    const roadmap = await json<{ id: string }>(dir, "roadmaps", "create", "--title", "Roadmap");
    const milestone = await json<{ id: string; status: string }>(
      dir,
      "milestones",
      "create",
      "--title",
      "Ship",
      "--roadmap-id",
      roadmap.id,
      "--target-completion-date",
      "2030-01-01",
      "--trigger-issue-id",
      trigger.id,
    );
    expect(milestone.status).toBe("goal");

    await json(dir, "update", trigger.id, "--status", "closed");
    const result = await json<{
      milestone: { status: string };
      graph: {
        triggerIssueId: string;
        issues: Array<{ id: string; role: string }>;
        edges: Array<{ blockedId: string; blockerId: string; resolution: string }>;
      };
    }>(dir, "milestones", "remaining-work", milestone.id);

    expect(result.milestone.status).toBe("completed");
    expect(result.graph.triggerIssueId).toBe(trigger.id);
    expect(result.graph.issues.map(({ id }) => id)).toEqual([
      trigger.id,
      blocker.id,
      upstream.id,
    ]);
    expect(result.graph.edges).toEqual([
      { blockedId: trigger.id, blockerId: blocker.id, resolution: "active" },
      { blockedId: blocker.id, blockerId: upstream.id, resolution: "active" },
    ]);
    await json(dir, "update", trigger.id, "--status", "todo");
    const reopened = await json<{ status: string }>(dir, "milestones", "view", milestone.id);
    expect(reopened.status).toBe("goal");
  });

  test("session add/list/remove accepts a URI without making a network request", async () => {
    const dir = fixture();
    await json(dir, "init");
    const issue = await json<{ id: string }>(dir, "create", "Session-linked issue");
    let requests = 0;
    const server: Server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(200).end("must not be fetched");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP server address");
    const uri = `http://127.0.0.1:${address.port}/private-session`;

    try {
      const reference = await json<{ id: string; uri: string }>(
        dir,
        "sessions",
        "add",
        issue.id,
        "--provider",
        "local-tool",
        "--external-session-id",
        "session-id-that-must-not-be-resolved",
        "--uri",
        uri,
      );
      expect(reference.uri).toBe(uri);
      const listed = await json<Array<{ id: string }>>(dir, "sessions", "list", issue.id);
      expect(listed.length).toBe(1);
      await json(dir, "sessions", "remove", issue.id, reference.id);
      expect(await json<unknown[]>(dir, "sessions", "list", issue.id)).toEqual([]);
      expect(requests).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
