import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Tracker } from "../../../src/core/tracker";

type WorkerResult = {
  worker: number;
  createIds: string[];
  commentIds: string[];
  relationshipIds: string[];
};

describe("Tracker independent-process concurrency", () => {
  let root: string | undefined;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  test("retains every acknowledged create and comment and keeps the index consistent", async () => {
    root = await mkdtemp(join(tmpdir(), "agentrack-process-concurrency-"));
    const tracker = new Tracker(root);
    await tracker.init();
    const shared = await tracker.create({ title: "Shared comment target" });
    if (!("id" in shared)) throw new Error("Could not create shared comment target");

    const workerCount = 4;
    const operationsPerWorker = 30;
    const workerPath = fileURLToPath(
      new URL("./tracker-process-concurrency.worker.ts", import.meta.url),
    );
    const results = await Promise.all(
      Array.from({ length: workerCount }, async (_, worker) => {
        const child = Bun.spawn(
          [
            process.execPath,
            workerPath,
            root as string,
            String(worker),
            String(operationsPerWorker),
            shared.id,
          ],
          { stdout: "pipe", stderr: "pipe" },
        );
        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect(exitCode, `worker ${worker} stderr: ${stderr}`).toBe(0);
        return JSON.parse(stdout) as WorkerResult;
      }),
    );

    const acknowledgedCreates = results.flatMap((result) => result.createIds);
    const acknowledgedComments = results.flatMap((result) => result.commentIds);
    expect(acknowledgedCreates).toHaveLength(workerCount * operationsPerWorker);
    expect(new Set(acknowledgedCreates).size).toBe(acknowledgedCreates.length);
    expect(acknowledgedComments).toHaveLength(workerCount * operationsPerWorker);
    expect(new Set(acknowledgedComments).size).toBe(acknowledgedComments.length);
    const acknowledgedRelationships = results.flatMap((result) => result.relationshipIds);
    expect(acknowledgedRelationships).toHaveLength(workerCount * operationsPerWorker);
    expect(new Set(acknowledgedRelationships)).toEqual(new Set(acknowledgedCreates));

    const trackerDir = join(root, ".agentrack");
    const index = JSON.parse(await readFile(join(trackerDir, "index.json"), "utf8")) as {
      open: Array<{ id: string; title: string; path: string }>;
      closed: Array<{ id: string }>;
    };
    const entries = [...index.open, ...index.closed];
    const expectedIds = new Set([shared.id, ...acknowledgedCreates]);
    expect(entries).toHaveLength(expectedIds.size);
    expect(new Set(entries.map((entry) => entry.id))).toEqual(expectedIds);

    for (const id of acknowledgedCreates) {
      const entry = entries.find((candidate) => candidate.id === id);
      expect(entry).toBeDefined();
      const events = JSON.parse(await readFile(join(trackerDir, entry!.path), "utf8")) as Array<{
        type: string;
        content?: { title?: string; blockerId?: string };
      }>;
      expect(events.filter((event) => event.type === "creation")).toHaveLength(1);
      expect(events.filter((event) => event.type === "update")).toHaveLength(2);
      expect(events.find((event) => event.type === "update")?.content?.title).toBe(entry!.title);
      expect(events.filter((event) => event.type === "blockage-added" && event.content?.blockerId === shared.id)).toHaveLength(1);
    }

    const sharedEntry = entries.find((entry) => entry.id === shared.id);
    expect(sharedEntry).toBeDefined();
    const sharedEvents = JSON.parse(
      await readFile(join(trackerDir, sharedEntry!.path), "utf8"),
    ) as Array<{ type: string; content?: { id?: string } }>;
    expect(sharedEvents.filter((event) => event.type === "comment")).toHaveLength(acknowledgedComments.length);
    const retainedCommentIds = new Set(
      sharedEvents
        .filter((event) => event.type === "comment")
        .map((event) => event.content?.id)
        .filter((id): id is string => id !== undefined),
    );
    for (const commentId of acknowledgedComments) {
      expect(retainedCommentIds.has(commentId), `missing acknowledged comment ${commentId}`).toBe(
        true,
      );
    }
    expect(retainedCommentIds.size).toBe(acknowledgedComments.length);

    const listed = await tracker.list();
    expect(new Set(listed.map((entry) => entry.id))).toEqual(expectedIds);
    expect(listed).toHaveLength(expectedIds.size);

    const dependencies = JSON.parse(
      await readFile(join(trackerDir, "dependencies.json"), "utf8"),
    ) as {
      blockedBy: Record<string, Array<{ blockerId: string; blockedId: string; status: string }>>;
      blocks: Record<string, Array<{ blockerId: string; blockedId: string; status: string }>>;
    };
    for (const id of acknowledgedRelationships) {
      const edge = { blockerId: shared.id, blockedId: id, status: "active" };
      expect(dependencies.blockedBy[id]).toEqual([edge]);
      expect(dependencies.blocks[shared.id]).toContainEqual(edge);
    }
    expect(dependencies.blocks[shared.id]).toHaveLength(acknowledgedRelationships.length);

    // Four acknowledged operations per created issue/comment pair: create, update,
    // comment, and relationship. Each is performed by an independent OS process.
    expect(acknowledgedCreates.length * 3 + acknowledgedComments.length).toBe(480);
  }, 120_000);

  test("independent processes serialize incompatible relationship changes", async () => {
    root = await mkdtemp(join(tmpdir(), "agentrack-process-cycle-"));
    const tracker = new Tracker(root);
    await tracker.init();
    const first = await tracker.create({ title: "First endpoint" });
    const second = await tracker.create({ title: "Second endpoint" });
    if (!("id" in first) || !("id" in second)) throw new Error("Could not seed cycle fixture");

    const sourcePath = fileURLToPath(new URL("../../../src/core/tracker.ts", import.meta.url));
    const source = `
      import { Tracker } from ${JSON.stringify(sourcePath)};
      const [root, blockedId, blockerId] = process.argv.slice(1);
      const result = await new Tracker(root).blockagesAdd(blockedId, { blockerIds: [blockerId] });
      process.stdout.write(JSON.stringify({ result: result.result }));
    `;
    const invoke = async (blockedId: string, blockerId: string) => {
      const child = Bun.spawn([process.execPath, "-e", source, root!, blockedId, blockerId], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(exitCode, stderr).toBe(0);
      return JSON.parse(stdout) as { result: string };
    };

    const outcomes = await Promise.all([invoke(first.id, second.id), invoke(second.id, first.id)]);
    expect(outcomes.filter((outcome) => outcome.result === "OK")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.result !== "OK")).toHaveLength(1);

    const dependencies = JSON.parse(
      await readFile(join(root, ".agentrack", "dependencies.json"), "utf8"),
    ) as { blockedBy: Record<string, Array<{ blockerId: string; status: string }>> };
    const activeEdges = Object.entries(dependencies.blockedBy).flatMap(([blockedId, edges]) =>
      edges.filter((edge) => edge.status === "active").map((edge) => [edge.blockerId, blockedId]),
    );
    expect(activeEdges).toHaveLength(1);
  }, 30_000);
});
