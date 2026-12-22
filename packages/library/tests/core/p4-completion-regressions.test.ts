import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tracker } from "../../src/core/tracker";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function trackerFixture() {
  const root = await mkdtemp(join(tmpdir(), "agentrack-p4-regression-"));
  roots.push(root);
  const tracker = new Tracker(root);
  await tracker.init();
  return { root: join(root, ".agentrack"), tracker };
}

describe("P4 completion regression coverage", () => {
  test("malformed roadmap history blocks writes without replacing the authoritative bytes", async () => {
    const { root, tracker } = await trackerFixture();
    const roadmap = await tracker.roadmapsCreate({ title: "Plan" });
    const storePath = join(root, "roadmaps", "events.json");
    const store = JSON.parse(await readFile(storePath, "utf8"));
    store.roadmaps[roadmap.id].push({
      type: "unknown-event",
      timestamp: "2025-01-02T00:00:00.000Z",
      author: "test",
      content: { title: "must not be accepted" },
    });
    const malformedBytes = `${JSON.stringify(store)}\n`;
    await writeFile(storePath, malformedBytes);

    const result = await tracker.roadmapsUpdate(roadmap.id, { title: "overwrite attempt" });
    expect(result).toMatchObject({ result: "INVALID_STATE" });
    expect(await readFile(storePath, "utf8")).toBe(malformedBytes);
  });
});
