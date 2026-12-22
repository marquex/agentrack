import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tracker } from "../../src/core/tracker";

describe("Tracker P4 public integration", () => {
  const dirs: string[] = [];
  afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "agentrack-p4-api-")); dirs.push(dir);
    const tracker = new Tracker(dir); await tracker.init();
    return { dir, tracker };
  }

  test("roadmap and milestone APIs delegate without nested transactions and derive status", async () => {
    const { tracker } = await setup();
    const issue = await tracker.create({ title: "trigger" });
    const roadmap = await tracker.roadmapsCreate({ title: "Plan" });
    const milestone = await tracker.milestonesCreate({ title: "Ship", roadmapId: roadmap.id, triggerIssueId: issue.id, targetCompletionDate: "2025-01-01" });
    expect((await tracker.roadmapsList()).map((value) => value.id)).toContain(roadmap.id);
    expect((await tracker.milestonesView(milestone.id)).status).toBe("goal");
    await tracker.update(issue.id, { status: "closed" });
    expect((await tracker.milestonesView(milestone.id)).status).toBe("completed");
    expect(await tracker.issueDelete(issue.id)).toMatchObject({ result: "HIERARCHY_CONSTRAINT" });
    expect((await tracker.milestonesRemainingWork(milestone.id)).milestone.status).toBe("completed");
  });

  test("session-reference APIs use issue events and preserve attribution", async () => {
    const { tracker } = await setup();
    const issue = await tracker.create({ title: "session owner" });
    const reference = await tracker.sessionReferencesAdd(issue.id, { provider: "agent", externalSessionId: "external-1", description: "private" });
    expect(await tracker.sessionReferencesList(issue.id)).toEqual([reference]);
    await tracker.sessionReferencesRemove(issue.id, reference.id);
    expect(await tracker.sessionReferencesList(issue.id)).toEqual([]);
    expect((await tracker.eventsList(issue.id)).map((event) => event.type)).toContain("session-reference-removed");
  });
});
