import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tracker } from "../../../src/core/tracker";

const config = {
  nestingLevels: ["initiative", "task"],
  levelStatuses: [
    { pending: ["idea"], ready: ["ready"], closed: ["closed"] },
    { pending: ["draft"], ready: ["ready"], closed: ["complete"] },
  ],
};

describe("Tracker P3 level integration", () => {
  let root: string;
  let tracker: Tracker;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "agentrack-levels-"));
    tracker = new Tracker(root);
    await tracker.init();
    expect(await tracker.configurationUpdate(config)).toEqual({ result: "OK" });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("creates assigned levels and uses each level's first pending status", async () => {
    const parent = await tracker.create({ title: "Parent" });
    if (!("id" in parent)) throw new Error("parent create failed");
    const child = await tracker.create({ title: "Child", parentId: parent.id });
    if (!("id" in child)) throw new Error("child create failed");
    const parentView = await tracker.view(parent.id);
    const childView = await tracker.view(child.id);
    expect(parentView).toMatchObject({ level: 0, status: "idea" });
    expect(childView).toMatchObject({ level: 1, status: "draft" });
  });

  test("applies exact status and level-aware category filters", async () => {
    const parent = await tracker.create({ title: "Parent", status: "ready" });
    if (!("id" in parent)) throw new Error("parent create failed");
    const child = await tracker.create({ title: "Child", parentId: parent.id, status: "ready" });
    if (!("id" in child)) throw new Error("child create failed");
    expect((await tracker.list({ status: "ready" })).map((entry) => entry.id).sort()).toEqual([parent.id, child.id].sort());
    expect((await tracker.list({ statusCategory: "ready" })).map((entry) => entry.id).sort()).toEqual([parent.id, child.id].sort());
    expect(await tracker.list({ status: "closed" })).toEqual([]);
  });

  test("validates status changes and rejects depth-changing reparenting", async () => {
    const parent = await tracker.create({ title: "Parent" });
    if (!("id" in parent)) throw new Error("parent create failed");
    const child = await tracker.create({ title: "Child", parentId: parent.id });
    if (!("id" in child)) throw new Error("child create failed");
    const invalidStatus = await tracker.update(child.id, { status: "idea" });
    expect(invalidStatus).toMatchObject({
      result: "INVALID_PARAMS",
      exitCode: 10,
      message: expect.stringContaining("not configured for level 1"),
    });
    const detachError = await tracker.update(child.id, { parentId: null });
    expect(detachError).toMatchObject({
      result: "HIERARCHY_CONSTRAINT",
      exitCode: 12,
      message: expect.stringContaining("cannot be detached"),
    });
    expect(await tracker.update(child.id, { status: "complete" })).toEqual({ result: "OK" });
  });

  test("uses level-specific status categories for index buckets and transitions", async () => {
    const configured = await tracker.configurationUpdate({
      nestingLevels: ["initiative", "task"],
      levelStatuses: [
        { pending: ["idea"], ready: ["shared", "closed"], closed: ["done"] },
        { pending: ["draft"], ready: ["todo"], closed: ["shared"] },
      ],
    });
    expect(configured).toEqual({ result: "OK" });
    const parent = await tracker.create({ title: "Parent", status: "closed" });
    if (!("id" in parent)) throw new Error("parent create failed");
    const child = await tracker.create({ title: "Child", parentId: parent.id, status: "shared" });
    if (!("id" in child)) throw new Error("child create failed");

    let index = JSON.parse(await Bun.file(join(root, ".agentrack", "index.json")).text());
    expect(index.open.map((entry: { id: string }) => entry.id)).toContain(parent.id);
    expect(index.closed.map((entry: { id: string }) => entry.id)).toContain(child.id);
    expect((await tracker.list({ statusCategory: "ready" })).map((entry) => entry.id)).toEqual([parent.id]);
    expect((await tracker.list({ statusCategory: "closed" })).map((entry) => entry.id)).toEqual([child.id]);

    await tracker.update(parent.id, { status: "done" });
    await tracker.update(child.id, { status: "todo" });
    index = JSON.parse(await Bun.file(join(root, ".agentrack", "index.json")).text());
    expect(index.closed.map((entry: { id: string }) => entry.id)).toContain(parent.id);
    expect(index.open.map((entry: { id: string }) => entry.id)).toContain(child.id);
  });

  test("configuration view remains readable when an unrelated issue record is corrupt", async () => {
    const created = await tracker.create({ title: "Corrupt later" });
    if (!("id" in created)) throw new Error("create failed");
    await Bun.write(join(root, ".agentrack", "issues", `${created.id}.json`), "not-json");
    expect(await tracker.configurationView()).toMatchObject({ nestingLevels: config.nestingLevels });
  });

  test("rejects configuration changes that invalidate existing issue state", async () => {
    const created = await tracker.create({ title: "Parent" });
    if (!("id" in created)) throw new Error("create failed");
    const result = await tracker.configurationUpdate({ nestingLevels: ["initiative", "task"], levelStatuses: [{ pending: ["new"], ready: ["ready"], closed: ["closed"] }, config.levelStatuses[1]!] });
    expect(result).toHaveProperty("result", "INVALID_PARAMS");
    expect(await tracker.configurationView()).toMatchObject({ nestingLevels: config.nestingLevels });
  });
});
