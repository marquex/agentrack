import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tracker } from "../../src/core/tracker";

const roots: string[] = [];
async function freshTracker() {
  const root = await mkdtemp(join(tmpdir(), "agentrack-c2-c3-review-"));
  roots.push(root);
  const tracker = new Tracker(root);
  const initialized = await tracker.init();
  expect(initialized.result).toBe("OK");
  return { root, tracker };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
function issueId(value: { id?: string }): string {
  if (!value.id) throw new Error("Issue creation failed");
  return value.id;
}

describe("C2 explicit mutation completion review", () => {
  test("status changes leave other issue histories and explicit edge state unchanged", async () => {
    const { tracker } = await freshTracker();
    const parent = issueId(await tracker.create({ title: "Parent", status: "closed" }));
    const child = issueId(await tracker.create({ title: "Child", parentId: parent, status: "idea" }));
    const sibling = issueId(await tracker.create({ title: "Sibling", parentId: parent }));
    const dependent = issueId(await tracker.create({ title: "Dependent" }));
    await tracker.blockagesAdd(dependent, { blockerIds: [child] });
    await tracker.blockagesResolve(dependent, { blockerIds: [child] });
    const histories = new Map(
      [parent, sibling, dependent].map((id) => [id, tracker.history(id)] as const),
    );
    const edgeBefore = await tracker.blockagesList(dependent);

    expect((await tracker.update(child, { status: "closed" })).result).toBe("OK");
    expect((await tracker.update(child, { status: "idea" })).result).toBe("OK");
    expect((await tracker.view(parent)).status).toBe("closed");
    expect((await tracker.view(sibling)).status).toBe("idea");
    expect(await tracker.history(parent)).toEqual(await histories.get(parent));
    expect(await tracker.history(sibling)).toEqual(await histories.get(sibling));
    expect(await tracker.history(dependent)).toEqual(await histories.get(dependent));
    expect(await tracker.blockagesList(dependent)).toEqual(edgeBefore);
  });

  test("configured status changes are ungated and do not resolve active relationships", async () => {
    const { tracker } = await freshTracker();
    expect(await tracker.configurationUpdate({
      nestingLevels: ["initiative", "task"],
      levelStatuses: [
        { pending: ["queued"], ready: ["working"], closed: ["finished"] },
        { pending: ["draft"], ready: ["doing"], closed: ["shipped"] },
      ],
    })).toMatchObject({ result: "OK" });
    const parent = issueId(await tracker.create({ title: "Closed parent", status: "finished" }));
    const child = issueId(await tracker.create({ title: "Child", parentId: parent, status: "draft" }));
    const dependent = issueId(await tracker.create({ title: "Dependent", status: "queued" }));
    await tracker.blockagesAdd(dependent, { blockerIds: [child] });
    const parentHistory = await tracker.history(parent);

    expect((await tracker.update(child, { status: "shipped" })).result).toBe("OK");
    const childHistory = await tracker.history(child);
    expect((await tracker.update(dependent, { status: "finished" })).result).toBe("OK");
    expect((await tracker.view(child)).status).toBe("shipped");
    expect((await tracker.view(dependent)).status).toBe("finished");
    expect(await tracker.history(parent)).toEqual(parentHistory);
    expect(await tracker.history(child)).toEqual(childHistory);
    expect((await tracker.blockagesList(dependent)).blockedBy[0]).toMatchObject({
      blockerId: child,
      status: "active",
    });
  });

  test("deletion rejects resolved dependency and milestone-trigger references until explicitly removed", async () => {
    const { tracker } = await freshTracker();
    const roadmap = await tracker.roadmapsCreate({ title: "Roadmap" });
    const issue = issueId(await tracker.create({ title: "Referenced issue" }));
    const blocked = issueId(await tracker.create({ title: "Blocked issue" }));
    const milestone = await tracker.milestonesCreate({
      title: "Milestone",
      roadmapId: roadmap.id,
      triggerIssueId: issue,
      targetCompletionDate: "2030-01-01",
    });
    await tracker.blockagesAdd(blocked, { blockerIds: [issue] });
    await tracker.blockagesResolve(blocked, { blockerIds: [issue] });

    const dependencyError = await tracker.issueDelete(issue);
    expect(dependencyError).toMatchObject({ result: "HIERARCHY_CONSTRAINT" });
    expect(dependencyError.message).toContain(issue);
    expect((await tracker.blockagesList(blocked)).blockedBy[0]?.status).toBe("resolved");

    await tracker.blockagesDelete(blocked, { blockerIds: [issue] });
    const triggerError = await tracker.issueDelete(issue);
    expect(triggerError).toMatchObject({ result: "HIERARCHY_CONSTRAINT" });
    expect(triggerError.message).toContain(milestone.id);

    await tracker.milestonesUpdate(milestone.id, { triggerIssueId: null });
    expect((await tracker.issueDelete(issue)).result).toBe("OK");
    expect((await tracker.view(blocked)).id).toBe(blocked);
  });
});

describe("C3 fresh configuration and nesting completion review", () => {
  test("fresh unconfigured tracker supports arbitrary nesting, reopen, and continued writes", async () => {
    const { root, tracker } = await freshTracker();
    const first = issueId(await tracker.create({ title: "Level zero", author: "alice" }));
    const second = issueId(await tracker.create({ title: "Level one", parentId: first }));
    const third = issueId(await tracker.create({ title: "Level two", parentId: second }));
    expect((await tracker.view(first)).level).toBe(0);
    expect((await tracker.view(second)).level).toBe(1);
    expect((await tracker.view(third)).level).toBe(2);
    expect(await tracker.create({ title: "Missing parent", parentId: "missing-id" })).toMatchObject({ result: "NOT_FOUND" });

    const reopened = new Tracker(root);
    expect((await reopened.view(third)).id).toBe(third);
    expect((await reopened.history(first))[0]?.author).toBe("alice");
    expect((await reopened.update(third, { title: "Updated after reopen" })).result).toBe("OK");
    expect((await reopened.view(third)).title).toBe("Updated after reopen");
  });

  test("fresh data retains users, attribution, history and relationships across reopen and writes", async () => {
    const { root, tracker } = await freshTracker();
    expect((await tracker.usersRegister("alice")).result).toBe("OK");
    const parent = issueId(await tracker.create({ title: "Parent", author: "alice" }));
    const child = issueId(await tracker.create({ title: "Child", parentId: parent, author: "alice" }));
    const blocker = issueId(await tracker.create({ title: "Blocker", author: "alice" }));
    expect((await tracker.blockagesAdd(child, { blockerIds: [blocker], author: "alice" })).result).toBe("OK");
    const originalHistory = await tracker.history(child);
    const originalEdges = await tracker.blockagesList(child);
    const originalUsers = await tracker.usersList();
    expect(originalHistory.some((event) => event.author === "alice")).toBe(true);
    expect(originalUsers.map((user) => user.name)).toContain("alice");

    const reopened = new Tracker(root);
    expect((await reopened.view(child)).parentId).toBe(parent);
    expect(await reopened.history(child)).toEqual(originalHistory);
    expect(await reopened.blockagesList(child)).toEqual(originalEdges);
    expect(await reopened.usersList()).toEqual(originalUsers);
    expect((await reopened.update(child, { title: "Updated", author: "alice" })).result).toBe("OK");
    const after = await reopened.history(child);
    expect(after.slice(0, originalHistory.length)).toEqual(originalHistory);
    expect(after.at(-1)?.author).toBe("alice");
    expect((await reopened.view(child)).id).toBe(child);
    expect((await reopened.view(child)).parentId).toBe(parent);
    expect(await reopened.blockagesList(child)).toEqual(originalEdges);
    expect(await reopened.usersList()).toEqual(originalUsers);
  });

  test("one unnamed-level status configuration applies at every depth and categories stay level-specific", async () => {
    const { tracker } = await freshTracker();
    expect(await tracker.configurationUpdate({
      levelStatuses: [{ pending: ["same"], ready: ["ready"], closed: ["closed"] }],
    })).toMatchObject({ result: "OK" });
    const root = issueId(await tracker.create({ title: "Root", status: "same" }));
    const child = issueId(await tracker.create({ title: "Child", parentId: root, status: "same" }));
    const grandchild = issueId(await tracker.create({ title: "Grandchild", parentId: child, status: "ready" }));
    expect((await tracker.view(root)).level).toBe(0);
    expect((await tracker.view(child)).level).toBe(1);
    expect((await tracker.view(grandchild)).level).toBe(2);
    expect((await tracker.list({ status: "same" })).map((entry) => entry.id).sort()).toEqual([root, child].sort());
    expect((await tracker.list({ statusCategory: "pending" })).map((entry) => entry.id).sort()).toEqual([root, child].sort());
    expect((await tracker.list({ statusCategory: "ready" })).map((entry) => entry.id)).toEqual([grandchild]);
  });
});
