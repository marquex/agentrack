import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { AgentrackError } from "../../src/core/errors";
import { RoadmapsService } from "../../src/core/roadmaps";

const roots: string[] = [];
const TRIGGER = "abc123def4";
const BLOCKER = "abc123def5";
const MILESTONE_ID = "00000000-0000-4000-8000-000000000002";
async function fixture(options: { status?: string; level?: number; omitLevel?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "agentrack-roadmaps-"));
  roots.push(dir);
  await mkdir(join(dir, "issues"), { recursive: true });
  await writeFile(
    join(dir, "config.json"),
    JSON.stringify({
      auth: { mode: "open", defaultUser: "test" },
      nestingLevels: ["initiative", "work"],
      levelStatuses: [
        { pending: ["idea"], ready: ["doing"], closed: ["finished", "discarded"] },
        { pending: ["draft"], ready: ["in-progress"], closed: ["done"] },
      ],
    }),
  );
  const issueEvents: Record<string, unknown>[] = [
    { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
    {
      type: "update",
      timestamp: "2025-01-02T00:00:00.000Z",
      author: "seed",
      content: { title: "Trigger", status: options.status ?? "doing" },
    },
  ];
  if (!options.omitLevel)
    issueEvents.push({
      type: "level-assigned",
      timestamp: "2025-01-01T00:00:01.000Z",
      author: "seed",
      content: { level: options.level ?? 0 },
    });
  await writeFile(join(dir, "issues", `${TRIGGER}.json`), JSON.stringify(issueEvents));
  await writeFile(
    join(dir, "index.json"),
    JSON.stringify({
      open: ["finished", "discarded", "done"].includes(options.status ?? "doing")
        ? []
        : [
            {
              id: TRIGGER,
              path: `issues/${TRIGGER}.json`,
              title: "Trigger",
              status: options.status ?? "doing",
              assignee: null,
              parentId: null,
              tags: [],
              priority: 3,
            },
          ],
      closed: ["finished", "discarded", "done"].includes(options.status ?? "doing")
        ? [
            {
              id: TRIGGER,
              path: `issues/${TRIGGER}.json`,
              title: "Trigger",
              status: options.status ?? "doing",
              assignee: null,
              parentId: null,
              tags: [],
              priority: 3,
            },
          ]
        : [],
      childrenOf: {},
    }),
  );
  await writeFile(join(dir, "dependencies.json"), JSON.stringify({ blockedBy: {}, blocks: {} }));
  await writeFile(
    join(dir, "users.json"),
    JSON.stringify({
      users: [{ name: "member", token: "tk_12345678", registeredAt: "2025-01-01T00:00:00.000Z" }],
    }),
  );
  await writeFile(join(dir, ".agentrack-format.json"), JSON.stringify({ formatVersion: 1 }));
  return dir;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createRoadmap(service: RoadmapsService, dir: string) {
  return service.createRoadmap(dir, { title: "Roadmap", token: "tk_12345678" });
}

describe("standalone roadmaps service", () => {
  test("writes use the authoritative-record guard while reads remain available", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const existing = await createRoadmap(service, dir);
    const storePath = join(dir, "roadmaps/events.json");
    const before = await readFile(storePath, "utf8");
    await writeFile(join(dir, "issues", "unrelated.json"), "not-json");
    await expect(
      service.createRoadmap(dir, { title: "Rejected", token: "tk_12345678" }),
    ).rejects.toMatchObject({ result: "INVALID_STATE" });
    expect(await readFile(storePath, "utf8")).toBe(before);
    expect((await service.listRoadmaps(dir)).map((item) => item.id)).toEqual([existing.id]);
  });

  test("authentication gates writes and reads and attributes only the resolved user", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const token = "tk_secret987";
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({
        auth: { mode: "strict", defaultUser: "test" },
        nestingLevels: ["initiative", "work"],
        levelStatuses: [
          { pending: ["idea"], ready: ["doing"], closed: ["finished", "discarded"] },
          { pending: ["draft"], ready: ["in-progress"], closed: ["done"] },
        ],
      }),
    );
    await writeFile(
      join(dir, "users.json"),
      JSON.stringify({
        users: [{ name: "member", token, registeredAt: "2025-01-01T00:00:00.000Z" }],
      }),
    );
    await expect(service.createRoadmap(dir, { title: "Denied" })).rejects.toMatchObject({
      result: "TOKEN_REQUIRED",
    });
    try {
      await service.createRoadmap(dir, { title: "Bad token", token: "tk_notvalid" });
      throw new Error("Expected invalid-token rejection");
    } catch (error) {
      expect(error).toMatchObject({ result: "INVALID_TOKEN" });
      expect((error as Error).message).not.toContain(token);
      expect((error as Error).message).not.toContain("tk_notvalid");
    }
    const roadmap = await service.createRoadmap(dir, { title: "Allowed", token });
    expect(roadmap.createdBy).toBe("member");
    await expect(service.listRoadmaps(dir)).rejects.toMatchObject({ result: "TOKEN_REQUIRED" });
    expect((await service.listRoadmaps(dir, token)).map((item) => item.id)).toEqual([roadmap.id]);
  });

  test("roadmap and milestone CRUD replays event-derived metadata; reads do not write", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    expect(roadmap.createdBy).toBe("member");
    expect(roadmap.updatedAt).toBe(roadmap.createdAt);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "Ship",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
      targetCompletionDate: "2025-02-28",
    });
    expect(milestone.status).toBe("goal");
    const storePath = join(dir, "roadmaps/events.json");
    const before = await readFile(storePath, "utf8");
    expect((await service.viewMilestone(dir, milestone.id)).updatedAt).toBe(milestone.updatedAt);
    expect(await readFile(storePath, "utf8")).toBe(before);
    const changed = await service.updateMilestone(dir, milestone.id, {
      token: "tk_12345678",
      title: "Ship it",
      assignee: "sam",
    });
    expect(changed.createdBy).toBe("member");
    expect(changed.updatedAt).not.toBe(milestone.updatedAt);
    expect(
      (await service.listMilestones(dir, { roadmapId: roadmap.id })).map((item) => item.title),
    ).toEqual(["Ship it"]);
    expect(
      (await service.updateRoadmap(dir, roadmap.id, { title: "Q1", token: "tk_12345678" }))
        .createdBy,
    ).toBe("member");
    await expect(service.deleteRoadmap(dir, roadmap.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
    await service.deleteMilestone(dir, milestone.id);
    await service.deleteRoadmap(dir, roadmap.id);
    expect(await service.listRoadmaps(dir)).toEqual([]);
  });

  test("computed status uses issue level category; top-down and reopen views are derived without writes", async () => {
    const dir = await fixture({ status: "discarded" });
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "M",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
      targetCompletionDate: "2025-03-01",
    });
    expect(milestone.status).toBe("completed");
    const storePath = join(dir, "roadmaps/events.json");
    const before = await readFile(storePath, "utf8");
    expect((await service.viewMilestone(dir, milestone.id)).status).toBe("completed");
    expect(await readFile(storePath, "utf8")).toBe(before);
    await writeFile(
      join(dir, "issues", `${TRIGGER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "update",
          timestamp: "2025-01-03T00:00:00.000Z",
          author: "seed",
          content: { title: "Trigger", status: "doing" },
        },
        {
          type: "level-assigned",
          timestamp: "2025-01-01T00:00:01.000Z",
          author: "seed",
          content: { level: 0 },
        },
      ]),
    );
    expect((await service.viewMilestone(dir, milestone.id)).status).toBe("goal");
    expect(await readFile(storePath, "utf8")).toBe(before);
    const indexPath = join(dir, "index.json");
    const index = JSON.parse(await readFile(indexPath, "utf8"));
    index.open = [{ ...index.closed[0], status: "doing" }];
    index.closed = [];
    await writeFile(indexPath, JSON.stringify(index));
    const topDown = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "Future",
      token: "tk_12345678",
    });
    expect(topDown.status).toBe("idea");
    expect((await service.remainingWork(dir, topDown.id)).graph.reason).toBe("NO_TRIGGER");
  });

  test("completed milestone still reports active blockers and trigger status changes do not touch milestone history", async () => {
    const dir = await fixture({ status: "discarded" });
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "Ship",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
      targetCompletionDate: "2025-03-01",
    });
    expect(milestone.status).toBe("completed");

    await writeFile(
      join(dir, "issues", `${BLOCKER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "update",
          timestamp: "2025-01-02T00:00:00.000Z",
          author: "seed",
          content: { title: "Still blocked", status: "doing" },
        },
        {
          type: "level-assigned",
          timestamp: "2025-01-01T00:00:01.000Z",
          author: "seed",
          content: { level: 0 },
        },
      ]),
    );
    const indexPath = join(dir, "index.json");
    const index = JSON.parse(await readFile(indexPath, "utf8"));
    index.open.push({
      id: BLOCKER,
      path: `issues/${BLOCKER}.json`,
      title: "Still blocked",
      status: "doing",
      assignee: null,
      parentId: null,
      tags: [],
      priority: 3,
    });
    await writeFile(indexPath, JSON.stringify(index));
    const dependency = { blockedId: TRIGGER, blockerId: BLOCKER, status: "active" };
    await writeFile(
      join(dir, "dependencies.json"),
      JSON.stringify({
        blockedBy: { [TRIGGER]: [dependency] },
        blocks: { [BLOCKER]: [dependency] },
      }),
    );

    const storePath = join(dir, "roadmaps/events.json");
    const storeBefore = await readFile(storePath, "utf8");
    const remaining = await service.remainingWork(dir, milestone.id);
    expect(remaining.milestone.status).toBe("completed");
    expect(remaining.graph.issues.map((issue) => issue.id)).toEqual([TRIGGER, BLOCKER]);
    expect(remaining.graph.edges).toEqual([
      { blockedId: TRIGGER, blockerId: BLOCKER, resolution: "active" },
    ]);
    expect(await readFile(storePath, "utf8")).toBe(storeBefore);

    const triggerPath = join(dir, "issues", `${TRIGGER}.json`);
    const triggerEvents = JSON.parse(await readFile(triggerPath, "utf8"));
    triggerEvents.push({
      type: "update",
      timestamp: "2025-01-03T00:00:00.000Z",
      author: "seed",
      content: { status: "doing" },
    });
    await writeFile(triggerPath, JSON.stringify(triggerEvents));
    index.closed = [];
    index.open.push({
      id: TRIGGER,
      path: `issues/${TRIGGER}.json`,
      title: "Trigger",
      status: "doing",
      assignee: null,
      parentId: null,
      tags: [],
      priority: 3,
    });
    await writeFile(indexPath, JSON.stringify(index));

    const reopened = await service.viewMilestone(dir, milestone.id);
    expect(reopened.status).toBe("goal");
    expect(reopened.updatedAt).toBe(milestone.updatedAt);
    expect(await readFile(storePath, "utf8")).toBe(storeBefore);
  });

  test("rejects invalid date, missing trigger, missing level, and status invalid for level", async () => {
    const service = new RoadmapsService();
    const dir = await fixture();
    const roadmap = await createRoadmap(service, dir);
    await expect(
      service.createMilestone(dir, {
        roadmapId: roadmap.id,
        title: "bad",
        token: "tk_12345678",
        targetCompletionDate: "2025-02-29",
      }),
    ).rejects.toMatchObject({ result: "INVALID_PARAMS" });
    await expect(
      service.createMilestone(dir, {
        roadmapId: roadmap.id,
        title: "bad",
        token: "tk_12345678",
        triggerIssueId: "zzzzzzzzzz",
      }),
    ).rejects.toMatchObject({ result: "NOT_FOUND" });
    const missingLevel = await fixture();
    const otherRoadmap = await createRoadmap(service, missingLevel);
    const missingLevelMilestone = await service.createMilestone(missingLevel, {
      roadmapId: otherRoadmap.id,
      title: "M",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
    });
    await writeFile(
      join(missingLevel, "issues", `${TRIGGER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "update",
          timestamp: "2025-01-02T00:00:00.000Z",
          author: "seed",
          content: { title: "Trigger", status: "doing" },
        },
      ]),
    );
    await expect(
      service.viewMilestone(missingLevel, missingLevelMilestone.id),
    ).rejects.toMatchObject({ result: "INVALID_STATE" });
    const badStatus = await fixture();
    const badRoadmap = await createRoadmap(service, badStatus);
    const badStatusMilestone = await service.createMilestone(badStatus, {
      roadmapId: badRoadmap.id,
      title: "M",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
    });
    await writeFile(
      join(badStatus, "issues", `${TRIGGER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "update",
          timestamp: "2025-01-02T00:00:00.000Z",
          author: "seed",
          content: { title: "Trigger", status: "legacy-unknown" },
        },
        {
          type: "level-assigned",
          timestamp: "2025-01-01T00:00:01.000Z",
          author: "seed",
          content: { level: 0 },
        },
      ]),
    );
    await expect(service.viewMilestone(badStatus, badStatusMilestone.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
  });

  test("remaining work traverses active blocker edges and rejects a cycle", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "M",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
      targetCompletionDate: "2025-03-01",
    });
    await writeFile(
      join(dir, "issues", `${BLOCKER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "update",
          timestamp: "2025-01-02T00:00:00.000Z",
          author: "seed",
          content: { title: "Blocker", status: "doing" },
        },
        {
          type: "level-assigned",
          timestamp: "2025-01-01T00:00:01.000Z",
          author: "seed",
          content: { level: 0 },
        },
      ]),
    );
    const indexPath = join(dir, "index.json");
    const index = JSON.parse(await readFile(indexPath, "utf8"));
    index.open.push({
      id: BLOCKER,
      path: `issues/${BLOCKER}.json`,
      title: "Blocker",
      status: "doing",
      assignee: null,
      parentId: null,
      tags: [],
      priority: 3,
    });
    await writeFile(indexPath, JSON.stringify(index));
    const depsPath = join(dir, "dependencies.json");
    const edge = { blockedId: TRIGGER, blockerId: BLOCKER, status: "active" };
    await writeFile(
      depsPath,
      JSON.stringify({ blockedBy: { [TRIGGER]: [edge] }, blocks: { [BLOCKER]: [edge] } }),
    );
    const result = await service.remainingWork(dir, milestone.id);
    expect(result.graph.issues.map((issue) => issue.id)).toEqual([TRIGGER, BLOCKER]);
    expect(result.graph.edges).toHaveLength(1);
    const backEdge = { blockedId: BLOCKER, blockerId: TRIGGER, status: "active" };
    await writeFile(
      depsPath,
      JSON.stringify({
        blockedBy: { [TRIGGER]: [edge], [BLOCKER]: [backEdge] },
        blocks: { [BLOCKER]: [edge], [TRIGGER]: [backEdge] },
      }),
    );
    await expect(service.remainingWork(dir, milestone.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
  });

  test("malformed roadmap and milestone event logs fail closed with typed errors", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const storePath = join(dir, "roadmaps/events.json");
    let store = JSON.parse(await readFile(storePath, "utf8"));
    store.roadmaps[roadmap.id].push({
      type: "roadmap-unknown",
      timestamp: "2025-01-01T00:00:00.000Z",
      author: "member",
      content: { title: "bad" },
    });
    await writeFile(storePath, JSON.stringify(store));
    await expect(service.listRoadmaps(dir)).rejects.toBeInstanceOf(AgentrackError);
    store = JSON.parse(await readFile(storePath, "utf8"));
    store.roadmaps[roadmap.id] = [{ ...store.roadmaps[roadmap.id][0], content: { title: 7 } }];
    await writeFile(storePath, JSON.stringify(store));
    await expect(service.viewRoadmap(dir, roadmap.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
    await writeFile(
      storePath,
      JSON.stringify({
        version: 1,
        roadmaps: {
          [roadmap.id]: [
            {
              type: "roadmap-created",
              timestamp: "2025-01-01T00:00:00.000Z",
              author: "member",
              content: { title: "R" },
            },
          ],
        },
        milestones: {
          [MILESTONE_ID]: [
            {
              type: "milestone-created",
              timestamp: "2025-01-01T00:00:00.000Z",
              author: "member",
              content: {
                title: "M",
                description: 5,
                roadmapId: roadmap.id,
                targetCompletionDate: null,
                triggerIssueId: null,
                assignee: null,
              },
            },
          ],
        },
      }),
    );
    await expect(service.listMilestones(dir)).rejects.toMatchObject({ result: "INVALID_STATE" });
  });

  test("persisted milestone replay rejects non-string dates, IDs and assignees", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "M",
      token: "tk_12345678",
      targetCompletionDate: "2025-03-01",
    });
    const storePath = join(dir, "roadmaps/events.json");
    for (const [field, value] of [
      ["targetCompletionDate", 123],
      ["assignee", 5],
      ["triggerIssueId", "invalid"],
    ] as const) {
      const store = JSON.parse(await readFile(storePath, "utf8"));
      store.milestones[milestone.id][0].content[field] = value;
      await writeFile(storePath, JSON.stringify(store));
      await expect(service.viewMilestone(dir, milestone.id)).rejects.toMatchObject({
        result: "INVALID_STATE",
      });
      const clean = JSON.parse(await readFile(storePath, "utf8"));
      clean.milestones[milestone.id][0].content[field] =
        field === "targetCompletionDate" ? "2025-03-01" : field === "assignee" ? null : null;
      await writeFile(storePath, JSON.stringify(clean));
    }
  });

  test("runtime input validation rejects malformed descriptions, IDs, assignees and date types", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const invalidInputs = [
      { description: 3 },
      { roadmapId: "bad" },
      { assignee: 3 },
      { targetCompletionDate: 123 },
      { triggerIssueId: "bad" },
      { title: 3 },
      { author: "forged" },
    ];
    for (const fields of invalidInputs) {
      await expect(
        service.createMilestone(dir, {
          roadmapId: roadmap.id,
          title: "M",
          token: "tk_12345678",
          ...fields,
        } as never),
      ).rejects.toMatchObject({ result: "INVALID_PARAMS" });
    }
    await expect(service.viewRoadmap(dir, "bad")).rejects.toMatchObject({
      result: "INVALID_PARAMS",
    });
  });

  test("remaining work converts malformed index and dependency structures into typed errors", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "M",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
    });
    const indexPath = join(dir, "index.json");
    const originalIndex = await readFile(indexPath, "utf8");
    await writeFile(indexPath, JSON.stringify({ open: "bad", closed: [], childrenOf: {} }));
    await expect(service.remainingWork(dir, milestone.id)).rejects.toBeInstanceOf(AgentrackError);
    await writeFile(indexPath, originalIndex);
    const depsPath = join(dir, "dependencies.json");
    await writeFile(depsPath, JSON.stringify({ blockedBy: { [TRIGGER]: null }, blocks: {} }));
    await expect(service.remainingWork(dir, milestone.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
    await writeFile(depsPath, "{");
    await expect(service.remainingWork(dir, milestone.id)).rejects.toBeInstanceOf(AgentrackError);
  });

  test("malformed issue histories are rejected instead of replaying partial data", async () => {
    const dir = await fixture();
    const service = new RoadmapsService();
    const roadmap = await createRoadmap(service, dir);
    const milestone = await service.createMilestone(dir, {
      roadmapId: roadmap.id,
      title: "M",
      token: "tk_12345678",
      triggerIssueId: TRIGGER,
    });
    await writeFile(
      join(dir, "issues", `${TRIGGER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "blockage-added",
          timestamp: "2025-01-02T00:00:00.000Z",
          author: "seed",
          content: { blockerId: "bad" },
        },
      ]),
    );
    await expect(service.viewMilestone(dir, milestone.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
    await writeFile(
      join(dir, "issues", `${TRIGGER}.json`),
      JSON.stringify([
        { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
        {
          type: "update",
          timestamp: "2025-01-02T00:00:00.000Z",
          author: "seed",
          content: { title: { bad: true }, status: "doing" },
        },
        {
          type: "level-assigned",
          timestamp: "2025-01-03T00:00:00.000Z",
          author: "seed",
          content: { level: 0 },
        },
      ]),
    );
    await expect(service.viewMilestone(dir, milestone.id)).rejects.toMatchObject({
      result: "INVALID_STATE",
    });
  });
});
