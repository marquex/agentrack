import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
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

  describe("create()", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("creates an issue with title only", async () => {
      const result = await tracker.create({ title: "Test Issue" });

      expect(result.result).not.toBe("undefined");
      if ("id" in result) {
        expect(result.id).toHaveLength(10);
      }
    });

    test("creates issue file with creation + update events", async () => {
      const result = await tracker.create({ title: "Test Issue" });

      if ("id" in result) {
        const issuePath = join(testDir, ".agentrack", "issues", `${result.id}.json`);
        expect(existsSync(issuePath)).toBe(true);

        const events = JSON.parse(readFileSync(issuePath, "utf-8"));
        expect(events).toHaveLength(3);
        expect(events[0].type).toBe("creation");
        expect(events[1].type).toBe("level-assigned");
        expect(events[1].content.level).toBe(0);
        expect(events[2].type).toBe("update");
        expect(events[2].content.title).toBe("Test Issue");
      }
    });

    test("inserts entry into index", async () => {
      const result = await tracker.create({ title: "Test Issue" });

      if ("id" in result) {
        const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
        expect(index.open).toHaveLength(1);
        expect(index.open[0].id).toBe(result.id);
        expect(index.open[0].title).toBe("Test Issue");
      }
    });

    test("creates issue with all properties", async () => {
      // Create parent first (hierarchy validation requires parent to exist)
      const parent = await tracker.create({ title: "Parent Issue" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const parentId = parent.id;

      const result = await tracker.create({
        title: "Full Issue",
        description: "A description",
        status: "todo",
        priority: 1,
        assignee: "bob",
        tags: ["bug", "urgent"],
        parentId,
      });

      if ("id" in result) {
        const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
        const entry = index.open.find((e: { id: string }) => e.id === result.id);
        expect(entry.title).toBe("Full Issue");
        expect(entry.status).toBe("todo");
        expect(entry.priority).toBe(1);
        expect(entry.assignee).toBe("bob");
        expect(entry.tags).toEqual(["bug", "urgent"]);
        expect(entry.parentId).toBe(parentId);
      }
    });

    test("creates with closed status goes to closed array", async () => {
      const result = await tracker.create({
        title: "Pre-closed",
        status: "closed",
      });

      if ("id" in result) {
        const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
        expect(index.open).toHaveLength(0);
        expect(index.closed).toHaveLength(1);
        expect(index.closed[0].id).toBe(result.id);
      }
    });

    test("throws NOT_INITIALIZED when no .agentrack/ exists", async () => {
      const uninitDir = join(
        tmpdir(),
        `agentrack-uninit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      );
      mkdirSync(uninitDir, { recursive: true });
      const uninitTracker = new Tracker(uninitDir);
      const err = await uninitTracker.create({ title: "Test" });
      expect(err).toBeInstanceOf(AgentrackError);

      rmSync(uninitDir, { recursive: true, force: true });
    });

    test("uses author from params", async () => {
      const result = await tracker.create({ title: "Authored", author: "alice" });

      if ("id" in result) {
        const issuePath = join(testDir, ".agentrack", "issues", `${result.id}.json`);
        const events = JSON.parse(readFileSync(issuePath, "utf-8"));
        expect(events[0].author).toBe("alice");
        expect(events[1].author).toBe("alice");
      }
    });

    test("uses anonymous as default author", async () => {
      const result = await tracker.create({ title: "Default Authored" });

      if ("id" in result) {
        const issuePath = join(testDir, ".agentrack", "issues", `${result.id}.json`);
        const events = JSON.parse(readFileSync(issuePath, "utf-8"));
        expect(events[0].author).toBe("anonymous");
      }
    });
  });

  describe("list()", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("returns empty array when no issues", async () => {
      const result = await tracker.list();
      expect(result).toEqual([]);
    });

    test("returns all issues when no filters", async () => {
      await tracker.create({ title: "Issue 1" });
      await tracker.create({ title: "Issue 2" });

      const result = await tracker.list();
      expect(result).toHaveLength(2);
    });

    test("status filter is exact and category filter is explicit", async () => {
      await tracker.create({ title: "Pending", status: "idea" });
      await tracker.create({ title: "Ready", status: "todo" });
      await tracker.create({ title: "Closed", status: "closed" });

      expect(await tracker.list({ status: "open" })).toHaveLength(0);
      expect((await tracker.list({ status: "idea" })).map((entry) => entry.title)).toEqual(["Pending"]);
      expect((await tracker.list({ statusCategory: "ready" })).map((entry) => entry.title)).toEqual(["Ready"]);
    });

    test("filters by status=closed", async () => {
      await tracker.create({ title: "Open Issue" });
      await tracker.create({ title: "Closed Issue", status: "closed" });

      const result = await tracker.list({ status: "closed" });
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("Closed Issue");
    });

    test("filters by specific status", async () => {
      await tracker.create({ title: "Idea Issue", status: "idea" });
      await tracker.create({ title: "Todo Issue", status: "todo" });

      const result = await tracker.list({ status: "todo" });
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("Todo Issue");
    });

    test("filters by assignee", async () => {
      await tracker.create({ title: "Alice's Issue", assignee: "alice" });
      await tracker.create({ title: "Bob's Issue", assignee: "bob" });

      const result = await tracker.list({ assignee: "alice" });
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("Alice's Issue");
    });

    test("filters by tags (AND filter)", async () => {
      await tracker.create({ title: "Bug", tags: ["bug"] });
      await tracker.create({ title: "Bug + Urgent", tags: ["bug", "urgent"] });
      await tracker.create({ title: "Feature", tags: ["feature"] });

      const result = await tracker.list({ tags: ["bug", "urgent"] });
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("Bug + Urgent");
    });

    test("filters by parentId=null (top-level only)", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if ("id" in parent) {
        await tracker.create({ title: "Child", parentId: parent.id });
      }

      const result = await tracker.list({ parentId: null });
      expect(result).toHaveLength(1);
      expect(result[0].title).toBe("Parent");
    });

    test("filters by specific parentId (children of a given issue)", async () => {
      const parent = await tracker.create({ title: "Parent" });
      if ("id" in parent) {
        await tracker.create({ title: "Child 1", parentId: parent.id });
        await tracker.create({ title: "Child 2", parentId: parent.id });
        await tracker.create({ title: "Orphan" });
      }

      const result = await tracker.list({ parentId: parent.id });
      expect(result).toHaveLength(2);
      expect(result.every((e) => e.parentId === parent.id)).toBe(true);
    });

    test("sorts by priority ASC then id ASC", async () => {
      // Create with different priorities
      await tracker.create({ title: "High P", priority: 1 });
      await tracker.create({ title: "Low P", priority: 5 });
      await tracker.create({ title: "Med P", priority: 3 });

      const result = await tracker.list();
      expect(result[0].title).toBe("High P");
      expect(result[1].title).toBe("Med P");
      expect(result[2].title).toBe("Low P");
    });

    test("throws NOT_INITIALIZED when no .agentrack/ exists", async () => {
      const uninitDir = join(
        tmpdir(),
        `agentrack-uninit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      );
      mkdirSync(uninitDir, { recursive: true });
      const uninitTracker = new Tracker(uninitDir);
      const err = await uninitTracker.list();
      expect(err).toBeInstanceOf(AgentrackError);

      rmSync(uninitDir, { recursive: true, force: true });
    });
  });

  describe("view()", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("returns computed issue state", async () => {
      const created = await tracker.create({ title: "Test Issue", description: "Details" });

      if ("id" in created) {
        const result = await tracker.view(created.id);

        expect(result.id).toBe(created.id);
        if ("title" in result) {
          expect(result.title).toBe("Test Issue");
          expect(result.description).toBe("Details");
          expect(result.status).toBe("idea");
          expect(result.priority).toBe(3);
          expect(result.assignee).toBeNull();
          expect(result.parentId).toBeNull();
          expect(result.tags).toEqual([]);
          expect(result.createdAt).toBeTruthy();
          expect(result.createdBy).toBe("anonymous");
          expect(result.updatedAt).toBeTruthy();
        }
      }
    });

    test("throws NOT_FOUND for non-existent id", async () => {
      expect((await returnedError(tracker.view("missing12345"))).result).toBe("NOT_FOUND");
    });

    test("throws ISSUE_MISSING when file is deleted", async () => {
      const created = await tracker.create({ title: "Will be deleted" });

      if ("id" in created) {
        // Manually delete the issue file
        const issuePath = join(testDir, ".agentrack", "issues", `${created.id}.json`);
        unlinkSync(issuePath);

        expect((await returnedError(tracker.view(created.id))).result).toBe("ISSUE_MISSING");
      }
    });

    test("throws NOT_INITIALIZED when no .agentrack/ exists", async () => {
      const uninitDir = join(tmpdir(), `no-agentrack-${Date.now()}`);
      mkdirSync(uninitDir, { recursive: true });
      const uninitTracker = new Tracker(uninitDir);
      expect((await returnedError(uninitTracker.view("abc1234567"))).result).toBe("NOT_INITIALIZED");
      rmSync(uninitDir, { recursive: true, force: true });
    });
  });

  describe("update()", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("updates title and returns OK", async () => {
      const created = await tracker.create({ title: "Original" });

      if ("id" in created) {
        const result = await tracker.update(created.id, { title: "Updated" });
        expect(result).toEqual({ result: "OK" });

        // Verify via view
        const viewed = await tracker.view(created.id);
        if ("title" in viewed) {
          expect(viewed.title).toBe("Updated");
        }
      }
    });

    test("updates multiple fields at once", async () => {
      const created = await tracker.create({ title: "Original" });

      if ("id" in created) {
        await tracker.update(created.id, {
          title: "Updated",
          status: "in-progress",
          priority: 1,
          assignee: "alice",
          tags: ["urgent"],
        });

        const viewed = await tracker.view(created.id);
        if ("title" in viewed) {
          expect(viewed.title).toBe("Updated");
          expect(viewed.status).toBe("in-progress");
          expect(viewed.priority).toBe(1);
          expect(viewed.assignee).toBe("alice");
          expect(viewed.tags).toEqual(["urgent"]);
        }
      }
    });

    test("appends update event to issue file", async () => {
      const created = await tracker.create({ title: "Original" });

      if ("id" in created) {
        await tracker.update(created.id, { title: "Updated" });

        const issuePath = join(testDir, ".agentrack", "issues", `${created.id}.json`);
        const events = JSON.parse(readFileSync(issuePath, "utf-8"));
        // creation + level assignment + initial update + our update = 4 events
        expect(events).toHaveLength(4);
        expect(events[2].type).toBe("update");
        expect(events[3].content.title).toBe("Updated");
      }
    });

    test("moves to closed array on status=closed", async () => {
      const created = await tracker.create({ title: "To Close" });

      if ("id" in created) {
        await tracker.update(created.id, { status: "closed" });

        const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
        expect(index.open).toHaveLength(0);
        expect(index.closed).toHaveLength(1);
        expect(index.closed[0].id).toBe(created.id);
      }
    });

    test("moves back to open array on status change from closed", async () => {
      const created = await tracker.create({ title: "Reopen", status: "closed" });

      if ("id" in created) {
        await tracker.update(created.id, { status: "todo" });

        const index = JSON.parse(readFileSync(join(testDir, ".agentrack", "index.json"), "utf-8"));
        expect(index.open).toHaveLength(1);
        expect(index.closed).toHaveLength(0);
        expect(index.open[0].status).toBe("todo");
      }
    });

    test("throws INVALID_PARAMS when no fields provided", async () => {
      const created = await tracker.create({ title: "Test" });

      if ("id" in created) {
        expect((await returnedError(tracker.update(created.id, {}))).result).toBe("INVALID_PARAMS");
      }
    });

    test("throws NOT_FOUND for non-existent id", async () => {
      expect((await returnedError(tracker.update("missing12345", { title: "Test" }))).result).toBe("NOT_FOUND");
    });

    test("update rejects invalid authoritative state when file is deleted", async () => {
      const created = await tracker.create({ title: "Will be deleted" });

      if ("id" in created) {
        const issuePath = join(testDir, ".agentrack", "issues", `${created.id}.json`);
        unlinkSync(issuePath);

        expect(await returnedError(tracker.update(created.id, { title: "Updated" }))).toMatchObject({
          result: "INVALID_STATE",
          exitCode: 15,
          message: expect.stringContaining(`missing issue files for indexed IDs [${created.id}]`),
        });
      }
    });

    test("clears assignee by setting to null", async () => {
      const created = await tracker.create({ title: "Test", assignee: "alice" });

      if ("id" in created) {
        await tracker.update(created.id, { assignee: null });

        const viewed = await tracker.view(created.id);
        if ("assignee" in viewed) {
          expect(viewed.assignee).toBeNull();
        }
      }
    });

    test("rejects detaching a non-root issue because it changes its stored depth", async () => {
      // Create parent first (hierarchy validation requires parent to exist)
      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");

      const created = await tracker.create({ title: "Child", parentId: parent.id });

      if ("id" in created) {
        expect((await returnedError(tracker.update(created.id, { parentId: null }))).result).toBe("HIERARCHY_CONSTRAINT");
        const viewed = await tracker.view(created.id);
        if ("parentId" in viewed) expect(viewed.parentId).toBe(parent.id);
      }
    });
  });

  describe("history()", () => {
    let tracker: Tracker;

    beforeEach(async () => {
      tracker = new Tracker(testDir);
      await tracker.init();
    });

    test("returns raw event array", async () => {
      const created = await tracker.create({ title: "Test" });

      if ("id" in created) {
        const result = await tracker.history(created.id);

        expect(Array.isArray(result)).toBe(true);
        if (Array.isArray(result)) {
          expect(result).toHaveLength(3);
          expect(result[0].type).toBe("creation");
          expect(result[1].type).toBe("level-assigned");
          expect(result[2].type).toBe("update");
        }
      }
    });

    test("returns all events after update", async () => {
      const created = await tracker.create({ title: "Test" });

      if ("id" in created) {
        await tracker.update(created.id, { title: "Updated" });

        const result = await tracker.history(created.id);

        if (Array.isArray(result)) {
          expect(result).toHaveLength(4);
          expect(result[3].type).toBe("update");
        }
      }
    });

    test("throws NOT_FOUND for non-existent id", async () => {
      expect((await returnedError(tracker.history("missing12345"))).result).toBe("NOT_FOUND");
    });

    test("throws ISSUE_MISSING when file is deleted", async () => {
      const created = await tracker.create({ title: "Test" });

      if ("id" in created) {
        const issuePath = join(testDir, ".agentrack", "issues", `${created.id}.json`);
        unlinkSync(issuePath);

        expect((await returnedError(tracker.history(created.id))).result).toBe("ISSUE_MISSING");
      }
    });

    test("throws NOT_INITIALIZED when no .agentrack/ exists", async () => {
      const uninitDir = join(tmpdir(), `no-agentrack-${Date.now()}`);
      mkdirSync(uninitDir, { recursive: true });
      const uninitTracker = new Tracker(uninitDir);
      const err = await uninitTracker.history("abc1234567");
      expect(err).toBeInstanceOf(AgentrackError);

      rmSync(uninitDir, { recursive: true, force: true });
    });
  });
});
