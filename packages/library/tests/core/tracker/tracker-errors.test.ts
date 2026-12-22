import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentrackError } from "../../../src/core/errors";
import { Tracker } from "../../../src/core/tracker";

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

  describe("error codes match specification", () => {
    test("NOT_FOUND has exitCode 5", async () => {
      const tracker = new Tracker(testDir);
      await tracker.init();

      const err = await tracker.view("missing12345");
      expect(err).toBeInstanceOf(AgentrackError);
      const e = err as AgentrackError;
      expect(e.result).toBe("NOT_FOUND");
      expect(e.exitCode).toBe(5);

    });

    test("ISSUE_MISSING has exitCode 6", async () => {
      const tracker = new Tracker(testDir);
      await tracker.init();

      const created = await tracker.create({ title: "Delete Me" });
      if ("id" in created) {
        const issuePath = join(testDir, ".agentrack", "issues", `${created.id}.json`);
        unlinkSync(issuePath);

        const err = await tracker.view(created.id);
        expect(err).toBeInstanceOf(AgentrackError);
        const e = err as AgentrackError;
        expect(e.result).toBe("ISSUE_MISSING");
        expect(e.exitCode).toBe(6);

      }
    });

    test("INVALID_PARAMS has exitCode 10", async () => {
      const tracker = new Tracker(testDir);
      await tracker.init();

      const created = await tracker.create({ title: "Test" });
      if ("id" in created) {
        const err = await tracker.update(created.id, {});
        expect(err).toBeInstanceOf(AgentrackError);
        const e = err as AgentrackError;
        expect(e.result).toBe("INVALID_PARAMS");
        expect(e.exitCode).toBe(10);

      }
    });

    test("NOT_INITIALIZED has exitCode 1", async () => {
      const uninitDir = join(
        tmpdir(),
        `agentrack-errcode-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      );
      mkdirSync(uninitDir, { recursive: true });
      const tracker = new Tracker(uninitDir);

      const err = await tracker.create({ title: "Test" });
      expect(err).toBeInstanceOf(AgentrackError);
      const e = err as AgentrackError;
      expect(e.result).toBe("NOT_INITIALIZED");
      expect(e.exitCode).toBe(1);


      rmSync(uninitDir, { recursive: true, force: true });
    });

    test("update rejects invalid authoritative state when issue file is missing", async () => {
      const tracker = new Tracker(testDir);
      await tracker.init();

      const created = await tracker.create({ title: "Will Be Deleted" });
      if ("id" in created) {
        const issuePath = join(testDir, ".agentrack", "issues", `${created.id}.json`);
        unlinkSync(issuePath);

        const err = await tracker.update(created.id, { title: "New Title" });
        expect(err).toBeInstanceOf(AgentrackError);
        const e = err as AgentrackError;
        expect(e.result).toBe("INVALID_STATE");
        expect(e.exitCode).toBe(15);
        expect(e.message).toContain(`missing issue files for indexed IDs [${created.id}]`);

      }
    });

    test("parent status update does not mutate or constrain child status", async () => {
      const tracker = new Tracker(testDir);
      await tracker.init();

      const parent = await tracker.create({ title: "Parent" });
      if (!("id" in parent)) throw new Error("Parent create failed");
      const child = await tracker.create({
        title: "Child",
        parentId: parent.id,
        status: "in-progress",
      });
      if (!("id" in child)) throw new Error("Child create failed");

      await tracker.update(parent.id, { status: "done" });

      const parentView = await tracker.view(parent.id);
      const childView = await tracker.view(child.id);
      expect("status" in parentView && parentView.status).toBe("done");
      expect("status" in childView && childView.status).toBe("in-progress");
    });
  });

  describe("full CRUD cycle", () => {
    test("create -> list -> view -> update -> view -> history", async () => {
      const tracker = new Tracker(testDir);
      await tracker.init();

      // Create
      const created = await tracker.create({
        title: "CRUD Test",
        description: "Testing full cycle",
        status: "idea",
        priority: 2,
        assignee: "alice",
        tags: ["test"],
      });
      expect("id" in created).toBe(true);
      const id = "id" in created ? created.id : "";

      // List — should find the issue
      const listResult = await tracker.list();
      expect(listResult).toHaveLength(1);
      expect(listResult[0].id).toBe(id);
      expect(listResult[0].title).toBe("CRUD Test");

      // View — full computed state
      const view1 = await tracker.view(id);
      if ("title" in view1) {
        expect(view1.title).toBe("CRUD Test");
        expect(view1.description).toBe("Testing full cycle");
        expect(view1.status).toBe("idea");
        expect(view1.priority).toBe(2);
        expect(view1.assignee).toBe("alice");
        expect(view1.tags).toEqual(["test"]);
      }

      // Update
      await tracker.update(id, {
        title: "CRUD Updated",
        status: "done",
        priority: 1,
      });

      // View again — verify changes
      const view2 = await tracker.view(id);
      if ("title" in view2) {
        expect(view2.title).toBe("CRUD Updated");
        expect(view2.status).toBe("done");
        expect(view2.priority).toBe(1);
        // Unchanged fields persist
        expect(view2.assignee).toBe("alice");
        expect(view2.tags).toEqual(["test"]);
      }

      // History includes authoritative level assignment in addition to issue updates.
      const history = await tracker.history(id);
      if (Array.isArray(history)) {
        expect(history).toHaveLength(4);
        expect(history[0].type).toBe("creation");
        expect(history[1].type).toBe("level-assigned");
        expect(history[2].type).toBe("update");
        expect(history[3].type).toBe("update");
      }
    });
  });
});
