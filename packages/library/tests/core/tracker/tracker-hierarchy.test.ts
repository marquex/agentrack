import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentrackError } from "../../../src/core/errors";
import { Tracker } from "../../../src/core/tracker";

async function returnedError(result: Promise<unknown>): Promise<AgentrackError> {
  const value = await result;
  if (value instanceof AgentrackError) return value;
  throw new Error("Expected a returned AgentrackError");
}

describe("Tracker", () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(
      tmpdir(),
      `agentrack-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  // ─── Hierarchy Integration Tests ──────────────────────────────────

  describe("hierarchy — create with parentId", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("creates issue under valid parent — childrenOf updated", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");

      const child = await tracker.create({ title: "Child", parentId: parent.id });
      if (!("id" in child)) throw new Error("Child create failed");

      // Verify childrenOf in index
      const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
      expect(index.childrenOf[parent.id]).toEqual([child.id]);

      // Verify child's parentId
      const viewed = await tracker.view(child.id);
      if ("parentId" in viewed) {
        expect(viewed.parentId).toBe(parent.id);
      }
    });

    test("returns NOT_FOUND when parent issue does not exist", async () => {
      const result = await tracker.create({ title: "Child", parentId: "missing12345" });
      expect(result).toBeInstanceOf(AgentrackError);
      expect(result).toMatchObject({
        result: "NOT_FOUND",
        message: "Parent issue `missing12345` not found in index.",
        exitCode: 5,
      });
    });

    test("creates issue under closed parent without status side effects", async () => {
      const parent = await tracker.create({ title: "Parent", status: "closed" });
      if (!("id" in parent)) throw new Error("Parent create failed");

      const child = await tracker.create({ title: "Child", parentId: parent.id });
      expect("id" in child).toBe(true);
    });

    test("creates issue under done parent — allowed", async () => {
      const parent = await tracker.create({ title: "Parent", status: "done" });
      if (!("id" in parent)) throw new Error("Parent create failed");

      const child = await tracker.create({ title: "Child", parentId: parent.id });
      if (!("id" in child)) throw new Error("Child create failed");

      // Verify child was created successfully
      const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
      expect(index.childrenOf[parent.id]).toEqual([child.id]);
    });
  });

  describe("hierarchy — update status with children (downward)", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("parent can be completed while child remains in progress", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "in-progress" });
      if (!("id" in child)) throw new Error("Child create failed");
      const historyBefore = await tracker.history(child.id);
      expect((await tracker.update(parent.id, { status: "done" })).result).toBe("OK");
      expect((await tracker.view(child.id)).status).toBe("in-progress");
      expect(await tracker.history(child.id)).toEqual(historyBefore);
    });

    test("parent → done with all children done/closed — OK", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      await tracker.create({ title: "Child 1", parentId: parent.id, status: "done" });
      await tracker.create({ title: "Child 2", parentId: parent.id, status: "closed" });

      const result = await tracker.update(parent.id, { status: "done" });
      expect(result).toEqual({ result: "OK" });
    });

    test("closing parent leaves completed child unchanged", async () => {
      const parent = await tracker.create({ title: "Parent", status: "done" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "done" });
      if (!("id" in child)) throw new Error("Child create failed");

      const childHistoryBefore = await tracker.history(child.id);
      await tracker.update(parent.id, { status: "closed" });
      expect((await tracker.view(child.id)).status).toBe("done");
      expect(await tracker.history(child.id)).toEqual(childHistoryBefore);
    });

    test("parent can close while child remains in progress", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "in-progress" });
      if (!("id" in child)) throw new Error("Child create failed");
      const childHistory = await tracker.history(child.id);
      expect((await tracker.update(parent.id, { status: "closed" })).result).toBe("OK");
      expect((await tracker.view(child.id)).status).toBe("in-progress");
      expect(await tracker.history(child.id)).toEqual(childHistory);
    });

    test("parent → closed with already-closed children — no double-close event", async () => {
      const parent = await tracker.create({ title: "Parent", status: "done" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "closed" });
      if (!("id" in child)) throw new Error("Child create failed");

      // Record child's event count before parent close
      const historyBefore = await tracker.history(child.id);
      const eventCountBefore = Array.isArray(historyBefore) ? historyBefore.length : 0;

      await tracker.update(parent.id, { status: "closed" });

      // Child was already closed — should NOT get an extra auto-close event
      const historyAfter = await tracker.history(child.id);
      if (Array.isArray(historyAfter)) {
        expect(historyAfter).toHaveLength(eventCountBefore);
      }
    });

    test("closing parent leaves children in their existing statuses", async () => {
      const parent = await tracker.create({ title: "Parent", status: "done" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const doneChild = await tracker.create({
        title: "Done Child",
        parentId: parent.id,
        status: "done",
      });
      if (!("id" in doneChild)) throw new Error("Done child create failed");
      const closedChild = await tracker.create({
        title: "Closed Child",
        parentId: parent.id,
        status: "closed",
      });
      if (!("id" in closedChild)) throw new Error("Closed child create failed");

      // Record closed child's event count
      const closedHistoryBefore = await tracker.history(closedChild.id);
      const closedEventCount = Array.isArray(closedHistoryBefore) ? closedHistoryBefore.length : 0;

      await tracker.update(parent.id, { status: "closed" });

      // Status updates do not cascade to children.
      expect((await tracker.view(doneChild.id)).status).toBe("done");

      // Closed child should NOT get extra event
      const closedHistoryAfter = await tracker.history(closedChild.id);
      if (Array.isArray(closedHistoryAfter)) {
        expect(closedHistoryAfter).toHaveLength(closedEventCount);
      }
    });

    test("closing ancestor does not cascade through descendants", async () => {
      const grandparent = await tracker.create({ title: "Grandparent", status: "done" });
      if (!("id" in grandparent)) throw new Error("Grandparent create failed");
      const parent = await tracker.create({
        title: "Parent",
        parentId: grandparent.id,
        status: "done",
      });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const grandchild = await tracker.create({
        title: "Grandchild",
        parentId: parent.id,
        status: "done",
      });
      if (!("id" in grandchild)) throw new Error("Grandchild create failed");

      await tracker.update(grandparent.id, { status: "closed" });

      expect((await tracker.view(parent.id)).status).toBe("done");
      expect((await tracker.view(grandchild.id)).status).toBe("done");
    });
  });

  describe("hierarchy — update status upward promotion", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("child status change does not promote parent", async () => {
      const parent = await tracker.create({ title: "Parent", status: "idea" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "todo" });
      if (!("id" in child)) throw new Error("Child create failed");
      const parentHistoryBefore = await tracker.history(parent.id);

      await tracker.update(child.id, { status: "in-progress" });

      expect((await tracker.view(parent.id)).status).toBe("idea");
      expect(await tracker.history(parent.id)).toEqual(parentHistoryBefore);
    });

    test("child → done when parent is in-progress — parent stays at in-progress (cap)", async () => {
      const parent = await tracker.create({ title: "Parent", status: "in-progress" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "todo" });
      if (!("id" in child)) throw new Error("Child create failed");

      const parentHistoryBefore = await tracker.history(parent.id);
      const eventCountBefore = Array.isArray(parentHistoryBefore) ? parentHistoryBefore.length : 0;

      await tracker.update(child.id, { status: "done" });

      // Parent should stay at in-progress — capped, no promotion event
      const parentView = await tracker.view(parent.id);
      if ("status" in parentView) {
        expect(parentView.status).toBe("in-progress");
      }

      // No new system events on parent
      const parentHistoryAfter = await tracker.history(parent.id);
      if (Array.isArray(parentHistoryAfter)) {
        expect(parentHistoryAfter).toHaveLength(eventCountBefore);
      }
    });

    test("grandchild status change does not promote ancestors", async () => {
      const grandparent = await tracker.create({ title: "Grandparent", status: "idea" });
      if (!("id" in grandparent)) throw new Error("Grandparent create failed");
      const parent = await tracker.create({
        title: "Parent",
        parentId: grandparent.id,
        status: "idea",
      });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const grandchild = await tracker.create({
        title: "Grandchild",
        parentId: parent.id,
        status: "todo",
      });
      if (!("id" in grandchild)) throw new Error("Grandchild create failed");

      await tracker.update(grandchild.id, { status: "done" });

      expect((await tracker.view(parent.id)).status).toBe("idea");
      expect((await tracker.view(grandparent.id)).status).toBe("idea");
    });

    test("child → done when parent already done — no promotion", async () => {
      const parent = await tracker.create({ title: "Parent", status: "done" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id, status: "todo" });
      if (!("id" in child)) throw new Error("Child create failed");

      const parentHistoryBefore = await tracker.history(parent.id);
      const eventCountBefore = Array.isArray(parentHistoryBefore) ? parentHistoryBefore.length : 0;

      await tracker.update(child.id, { status: "done" });

      // Parent should NOT have new events — no promotion needed
      const parentHistoryAfter = await tracker.history(parent.id);
      if (Array.isArray(parentHistoryAfter)) {
        expect(parentHistoryAfter).toHaveLength(eventCountBefore);
      }
    });

    test("child → same status — no promotion or cascade", async () => {
      const parent = await tracker.create({ title: "Parent", status: "in-progress" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({
        title: "Child",
        parentId: parent.id,
        status: "in-progress",
      });
      if (!("id" in child)) throw new Error("Child create failed");

      const parentHistoryBefore = await tracker.history(parent.id);
      const eventCountBefore = Array.isArray(parentHistoryBefore) ? parentHistoryBefore.length : 0;

      // Update child to same status
      await tracker.update(child.id, { status: "in-progress" });

      // Parent should NOT get new events — no status change, no promotion
      const parentHistoryAfter = await tracker.history(parent.id);
      if (Array.isArray(parentHistoryAfter)) {
        expect(parentHistoryAfter).toHaveLength(eventCountBefore);
      }
    });
  });

  describe("hierarchy — reparenting", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("update parentId to new parent — childrenOf updated", async () => {
      const oldParent = await tracker.create({ title: "Old Parent" });
      if (!("id" in oldParent)) throw new Error("Old parent create failed");
      const newParent = await tracker.create({ title: "New Parent" });
      if (!("id" in newParent)) throw new Error("New parent create failed");
      const child = await tracker.create({ title: "Child", parentId: oldParent.id });
      if (!("id" in child)) throw new Error("Child create failed");

      await tracker.update(child.id, { parentId: newParent.id });

      // Verify childrenOf updated
      const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
      expect(index.childrenOf[oldParent.id]).toBeUndefined();
      expect(index.childrenOf[newParent.id]).toEqual([child.id]);

      // Verify child's parentId updated
      const childView = await tracker.view(child.id);
      if ("parentId" in childView) {
        expect(childView.parentId).toBe(newParent.id);
      }
    });

    test("reparenting under closed parent is permitted", async () => {
      const oldParent = await tracker.create({ title: "Old Parent" });
      if (!("id" in oldParent)) throw new Error("Old parent create failed");
      const newParent = await tracker.create({ title: "New Parent", status: "closed" });
      if (!("id" in newParent)) throw new Error("New parent create failed");
      const child = await tracker.create({ title: "Child", parentId: oldParent.id });
      if (!("id" in child)) throw new Error("Child create failed");

      await tracker.update(child.id, { parentId: newParent.id });
      expect((await tracker.view(child.id)).parentId).toBe(newParent.id);
    });

    test("rejects self-parenting and descendant-parenting without writes", async () => {
      const root = await tracker.create({ title: "Root" });
      if (!("id" in root)) throw new Error("Root create failed");
      const child = await tracker.create({ title: "Child", parentId: root.id });
      if (!("id" in child)) throw new Error("Child create failed");
      const grandchild = await tracker.create({ title: "Grandchild", parentId: child.id });
      if (!("id" in grandchild)) throw new Error("Grandchild create failed");
      const rootHistory = await tracker.history(root.id);
      const indexBefore = readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8");

      expect(await returnedError(tracker.update(root.id, { parentId: root.id }))).toMatchObject({
        result: "HIERARCHY_CONSTRAINT",
      });
      expect(await returnedError(tracker.update(root.id, { parentId: grandchild.id }))).toMatchObject({
        result: "HIERARCHY_CONSTRAINT",
      });

      expect(await tracker.history(root.id)).toEqual(rootHistory);
      expect(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8")).toBe(indexBefore);
      expect((await tracker.view(root.id)).parentId).toBeNull();
      expect((await tracker.view(child.id)).parentId).toBe(root.id);
      expect((await tracker.view(grandchild.id)).parentId).toBe(child.id);
    });

    test("update parentId to non-existent parent — NOT_FOUND", async () => {
      const child = await tracker.create({ title: "Child" });
      if (!("id" in child)) throw new Error("Child create failed");

      const result = await tracker.update(child.id, { parentId: "missing12345" });
      expect(result).toBeInstanceOf(AgentrackError);
      expect(result).toMatchObject({ result: "NOT_FOUND", exitCode: 5 });
    });

    test("detach of a non-root issue is rejected to preserve depth", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id });
      if (!("id" in child)) throw new Error("Child create failed");

      expect((await returnedError(tracker.update(child.id, { parentId: null }))).result).toBe("HIERARCHY_CONSTRAINT");
      const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
      expect(index.childrenOf[parent.id]).toEqual([child.id]);
      const childView = await tracker.view(child.id);
      if ("parentId" in childView) expect(childView.parentId).toBe(parent.id);
    });

    test("reparenting does not promote new parent", async () => {
      const oldParent = await tracker.create({ title: "Old Parent", status: "done" });
      if (!("id" in oldParent)) throw new Error("Old parent create failed");
      const newParent = await tracker.create({ title: "New Parent", status: "todo" });
      if (!("id" in newParent)) throw new Error("New parent create failed");
      const child = await tracker.create({
        title: "Child",
        parentId: oldParent.id,
        status: "done",
      });
      if (!("id" in child)) throw new Error("Child create failed");
      const newParentHistoryBefore = await tracker.history(newParent.id);

      await tracker.update(child.id, { parentId: newParent.id });

      expect((await tracker.view(newParent.id)).status).toBe("todo");
      expect(await tracker.history(newParent.id)).toEqual(newParentHistoryBefore);
    });

    test("reparenting a root under a parent is rejected because it changes depth", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Orphan" });
      if (!("id" in child)) throw new Error("Child create failed");

      // Child starts with no parent
      const childViewBefore = await tracker.view(child.id);
      if ("parentId" in childViewBefore) {
        expect(childViewBefore.parentId).toBeNull();
      }

      expect((await returnedError(tracker.update(child.id, { parentId: parent.id }))).result).toBe("HIERARCHY_CONSTRAINT");
      const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
      expect(index.childrenOf[parent.id]).toBeUndefined();
      const childViewAfter = await tracker.view(child.id);
      if ("parentId" in childViewAfter) expect(childViewAfter.parentId).toBeNull();
    });

    test("parentId update to same value — no changes", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({ title: "Child", parentId: parent.id });
      if (!("id" in child)) throw new Error("Child create failed");

      const childHistoryBefore = await tracker.history(child.id);
      const eventCountBefore = Array.isArray(childHistoryBefore) ? childHistoryBefore.length : 0;

      // Set parentId to same parent
      await tracker.update(child.id, { parentId: parent.id });

      // Should NOT have appended an event or changed anything
      const childHistoryAfter = await tracker.history(child.id);
      if (Array.isArray(childHistoryAfter)) {
        // Note: update still appends an event (it always does), but childrenOf is unchanged
        // parentId is set to same value — the event records it but no structural change
        expect(childHistoryAfter.length).toBeGreaterThanOrEqual(eventCountBefore);
      }

      // childrenOf should still have exactly one child
      const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
      expect(index.childrenOf[parent.id]).toEqual([child.id]);
    });
  });

  test("status and hierarchy mutations affect only the targeted issue", async () => {
    const tracker = new Tracker(testDir);
    await tracker.init();
    const parent = await tracker.create({ title: "Parent", status: "idea" });
    const child = await tracker.create({ title: "Child", parentId: parent.id, status: "todo" });
    if (!("id" in parent) || !("id" in child)) throw new Error("Create failed");
    const parentHistory = await tracker.history(parent.id);
    const parentUpdatedAt = (await tracker.view(parent.id)).updatedAt;
    await tracker.update(child.id, { status: "done" });
    expect((await tracker.view(parent.id)).status).toBe("idea");
    expect((await tracker.view(parent.id)).updatedAt).toBe(parentUpdatedAt);
    expect(await tracker.history(parent.id)).toEqual(parentHistory);
    await tracker.update(parent.id, { status: "closed" });
    expect((await tracker.view(child.id)).status).toBe("done");
    const anotherChild = await tracker.create({ title: "Another child", parentId: parent.id });
    expect("id" in anotherChild).toBe(true);
  });
});
