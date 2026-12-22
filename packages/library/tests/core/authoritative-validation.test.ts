import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertAuthoritativeRecordsValid } from "../../src/core/authoritative-validation";
import { runTrackerOperation } from "../../src/core/tracker-transaction";
import { runTransaction, type TransactionContext } from "../../src/core/transaction";

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "agentrack-authoritative-validation-"));
  const tracker = join(base, ".agentrack");
  await mkdir(join(tracker, "issues"), { recursive: true });
  const history = (title: string) => [
    { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "alice" },
    {
      type: "custom-note",
      timestamp: "2025-01-01T00:00:00.500Z",
      author: "alice",
      content: { legacy: true },
    },
    {
      type: "update",
      timestamp: "2025-01-01T00:00:01.000Z",
      author: "alice",
      content: {
        title,
        parentId: null,
        status: "in-progress",
        assignee: null,
        tags: [],
        priority: 3,
      },
    },
  ];
  await writeFile(
    join(tracker, "config.json"),
    JSON.stringify({ auth: { mode: "open", defaultUser: "anonymous" } }),
  );
  await writeFile(
    join(tracker, "index.json"),
    JSON.stringify({
      open: ["a", "b"].map((id) => ({
        id,
        title: id,
        path: `issues/${id}.json`,
        status: "in-progress",
        assignee: null,
        parentId: null,
        tags: [],
        priority: 3,
      })),
      closed: [],
      childrenOf: {},
    }),
  );
  await writeFile(
    join(tracker, "dependencies.json"),
    JSON.stringify({ blockedBy: {}, blocks: {} }),
  );
  await writeFile(join(tracker, "users.json"), JSON.stringify({ users: [] }));
  await writeFile(join(tracker, "issues/a.json"), JSON.stringify(history("a")));
  await writeFile(join(tracker, "issues/b.json"), JSON.stringify(history("b")));
  return { base, tracker };
}

describe("authoritative record write guard foundation", () => {
  test("rejects a write for an unrelated malformed history without changing tracker bytes", async () => {
    const { base, tracker } = await fixture();
    try {
      const malformedPath = join(tracker, "issues/b.json");
      await writeFile(
        malformedPath,
        JSON.stringify([{ type: "creation", timestamp: "not-a-date", author: "alice" }]),
      );
      const before = new Map<string, Buffer>();
      for (const path of [
        "config.json",
        "index.json",
        "dependencies.json",
        "users.json",
        "issues/a.json",
        "issues/b.json",
      ])
        before.set(path, await readFile(join(tracker, path)));

      await expect(
        runTrackerOperation(tracker, "create", (context) => {
          context.write("config.json", '{"shouldNotWrite":true}\n');
        }),
      ).rejects.toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
        message: expect.stringContaining("event 0 for 'b' has an invalid event envelope"),
      });

      for (const [path, bytes] of before)
        expect(await readFile(join(tracker, path))).toEqual(bytes);
      const readable = await runTrackerOperation(tracker, "view", (context) =>
        context.read("issues/b.json"),
      );
      expect(readable).toBeDefined();
      await expect(
        runTrackerOperation(tracker, "futureWrite", () => "unreachable"),
      ).rejects.toThrow(/invalid event envelope/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("rejects invalid milestone dates and empty custom event types on unrelated writes without changing bytes", async () => {
    const { base, tracker } = await fixture();
    try {
      const roadmapId = "123e4567-e89b-42d3-a456-426614174000";
      const milestoneId = "123e4567-e89b-42d3-a456-426614174001";
      const storePath = join(tracker, "roadmaps/events.json");
      await mkdir(join(tracker, "roadmaps"), { recursive: true });
      const baseStore = (milestoneEvents: unknown[]) => ({
        version: 1,
        roadmaps: {
          [roadmapId]: [
            {
              type: "roadmap-created",
              timestamp: "2025-01-01T00:00:00.000Z",
              author: "alice",
              content: { title: "Plan" },
            },
          ],
        },
        milestones: { [milestoneId]: milestoneEvents },
      });
      const creation = {
        type: "milestone-created",
        timestamp: "2025-01-01T00:00:01.000Z",
        author: "alice",
        content: {
          title: "Ship",
          description: "",
          roadmapId,
          targetCompletionDate: "2025-02-31",
          triggerIssueId: null,
          assignee: null,
        },
      };
      await writeFile(storePath, JSON.stringify(baseStore([creation])));
      const beforeDate = await readFile(storePath);
      const configPath = join(tracker, "config.json");
      const beforeDateConfig = await readFile(configPath);
      await expect(
        runTrackerOperation(tracker, "create", (context) => context.write("config.json", "{}")),
      ).rejects.toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
        message: expect.stringContaining("valid calendar date"),
      });
      expect(await readFile(storePath)).toEqual(beforeDate);
      expect(await readFile(configPath)).toEqual(beforeDateConfig);

      const validCreation = {
        ...creation,
        content: { ...creation.content, targetCompletionDate: null },
      };
      for (const [update, diagnostic] of [
        [{ unsupported: "value" }, "unsupported fields"],
        [{ triggerIssueId: "zzzzzzzzzz" }, "does not exist"],
      ] as const) {
        await writeFile(
          storePath,
          JSON.stringify(
            baseStore([
              validCreation,
              {
                type: "milestone-updated",
                timestamp: "2025-01-01T00:00:02.000Z",
                author: "alice",
                content: update,
              },
            ]),
          ),
        );
        const beforeStore = await readFile(storePath);
        const beforeConfig = await readFile(configPath);
        await expect(
          runTrackerOperation(tracker, "create", (context) => context.write("config.json", "{}")),
        ).rejects.toMatchObject({
          result: "INVALID_STATE",
          exitCode: 15,
          message: expect.stringContaining(diagnostic),
        });
        expect(await readFile(storePath)).toEqual(beforeStore);
        expect(await readFile(configPath)).toEqual(beforeConfig);
      }

      const issuePath = join(tracker, "issues/a.json");
      const events = JSON.parse(await readFile(issuePath, "utf8")) as Array<
        Record<string, unknown>
      >;
      events[1] = { ...events[1], type: "   " };
      await writeFile(issuePath, JSON.stringify(events));
      const beforeIssue = await readFile(issuePath);
      const beforeConfig = await readFile(join(tracker, "config.json"));
      await expect(
        runTrackerOperation(tracker, "create", (context) => context.write("config.json", "{}")),
      ).rejects.toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
        message: expect.stringContaining("invalid event envelope"),
      });
      expect(await readFile(issuePath)).toEqual(beforeIssue);
      expect(await readFile(join(tracker, "config.json"))).toEqual(beforeConfig);

      events[1] = { ...events[1], type: "session-reference-added", content: { legacy: true } };
      await writeFile(issuePath, JSON.stringify(events));
      const beforeCollision = await readFile(issuePath);
      const beforeCollisionConfig = await readFile(configPath);
      await expect(
        runTrackerOperation(tracker, "create", (context) => context.write("config.json", "{}")),
      ).rejects.toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
        message: expect.stringContaining("ambiguous legacy custom-event collision"),
      });
      expect(await readFile(issuePath)).toEqual(beforeCollision);
      expect(await readFile(configPath)).toEqual(beforeCollisionConfig);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("categorizes filesystem failures without exposing raw filesystem messages", async () => {
    const { base, tracker } = await fixture();
    try {
      for (const code of ["EACCES", "EMFILE", "EIO", "ESECRET"]) {
        try {
          await runTransaction(tracker, `filesystem-${code}`, async (context) => {
            const failingContext: TransactionContext = {
              trackerPath: context.trackerPath,
              read: async (path) => {
                if (path === "config.json")
                  throw Object.assign(new Error("/private/secret/tracker/config.json"), { code });
                return context.read(path);
              },
              write: context.write,
              delete: context.delete,
            };
            await assertAuthoritativeRecordsValid(failingContext);
          });
          expect.unreachable("Expected filesystem validation to fail");
        } catch (error) {
          expect(error).toMatchObject({ result: "IO_ERROR", exitCode: 1 });
          const message = (error as Error).message;
          expect(message).toContain("filesystem operation failed");
          expect(message).not.toContain("/private/secret");
          expect(message).toContain(code === "ESECRET" ? "failed." : `(${code})`);
          if (code === "ESECRET") expect(message).not.toContain(code);
        }
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("rejects structurally consistent v0 snapshots with dependency cycles", async () => {
    const { base, tracker } = await fixture();
    try {
      const aBlocksB = { blockerId: "a", blockedId: "b", status: "active" };
      const bBlocksA = { blockerId: "b", blockedId: "a", status: "active" };
      await writeFile(
        join(tracker, "dependencies.json"),
        JSON.stringify({
          blockedBy: { a: [bBlocksA], b: [aBlocksB] },
          blocks: { a: [aBlocksB], b: [bBlocksA] },
        }),
      );
      await expect(
        runTrackerOperation(tracker, "create", () => "unreachable"),
      ).rejects.toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
        message: expect.stringContaining("ACTIVE_DEPENDENCY_CYCLE"),
      });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("accepts legacy v0 and migrated v1 data, and rejects unknown versions", async () => {
    const { base, tracker } = await fixture();
    try {
      await runTrackerOperation(tracker, "create", () => "ok");
      const marker = join(tracker, ".agentrack-format.json");
      for (const id of ["a", "b"]) {
        const path = join(tracker, "issues", `${id}.json`);
        const events = JSON.parse(await readFile(path, "utf8")) as Array<Record<string, unknown>>;
        events.push({
          type: "level-assigned",
          timestamp: "2025-01-01T00:00:02.000Z",
          author: "migration",
          content: { level: 0 },
        });
        await writeFile(path, JSON.stringify(events));
      }
      await writeFile(marker, JSON.stringify({ formatVersion: 1 }));
      await runTrackerOperation(tracker, "update", () => "ok");
      await writeFile(marker, JSON.stringify({ formatVersion: 99 }));
      await expect(runTrackerOperation(tracker, "eventsAdd", () => "ok")).rejects.toThrow(
        /unsupported version/,
      );
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
