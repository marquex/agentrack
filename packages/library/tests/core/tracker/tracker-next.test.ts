import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentrackError } from "../../../src/core/errors";
import { Tracker } from "../../../src/core/tracker";
import type { IndexEntry } from "../../../src/types";

function entries(result: IndexEntry[] | AgentrackError): IndexEntry[] {
  if (Array.isArray(result)) return result;
  throw new Error(`Expected list entries, received ${result.result}: ${result.message}`);
}

describe("Tracker list filters (replacement for removed next API)", () => {
  let testDir: string;
  let tracker: Tracker;

  beforeEach(async () => {
    testDir = join(tmpdir(), `agentrack-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    tracker = new Tracker(testDir);
    await tracker.init();
  });

  afterEach(() => rmSync(testDir, { recursive: true, force: true }));

  test("filters by exact assignee, status, and all requested tags", async () => {
    const matching = await tracker.create({ title: "Match", assignee: "alice", status: "todo", tags: ["bug", "urgent"] });
    await tracker.create({ title: "Wrong status", assignee: "alice", status: "done", tags: ["bug", "urgent"] });
    await tracker.create({ title: "Wrong user", assignee: "bob", status: "todo", tags: ["bug", "urgent"] });
    await tracker.create({ title: "Missing tag", assignee: "alice", status: "todo", tags: ["bug"] });

    const result = entries(await tracker.list({ assignee: "alice", status: "todo", tags: ["bug", "urgent"] }));
    expect(result.map((issue) => issue.id)).toEqual([matching.id]);
  });

  test("filters by configured status category without conflating exact statuses", async () => {
    const todo = await tracker.create({ title: "Todo", status: "todo" });
    const inProgress = await tracker.create({ title: "In progress", status: "in-progress" });
    const done = await tracker.create({ title: "Done", status: "done" });
    if (!("id" in todo) || !("id" in inProgress) || !("id" in done)) throw new Error("Create failed");

    const ready = entries(await tracker.list({ statusCategory: "ready" }));
    expect(ready.map((issue) => issue.id).sort()).toEqual([todo.id, inProgress.id, done.id].sort());
    expect(entries(await tracker.list({ status: "todo" })).map((issue) => issue.id)).toEqual([todo.id]);
  });

  test("filters top-level issues and a specific parent independently", async () => {
    const parent = await tracker.create({ title: "Parent" });
    const child = await tracker.create({ title: "Child", parentId: parent.id });
    const other = await tracker.create({ title: "Other root" });

    expect(entries(await tracker.list({ parentId: null })).map((issue) => issue.id).sort()).toEqual([parent.id, other.id].sort());
    expect(entries(await tracker.list({ parentId: parent.id })).map((issue) => issue.id)).toEqual([child.id]);
  });
});
