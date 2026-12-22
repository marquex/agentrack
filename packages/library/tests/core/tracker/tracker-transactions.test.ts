import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentrackError } from "../../../src/core/errors";
import { Tracker } from "../../../src/core/tracker";
import { localTransactionDirectory } from "../../../src/core/transaction";

describe("Tracker transactional integration", () => {
  let root: string;
  let tracker: Tracker;

  beforeEach(async () => {
    root = join(tmpdir(), `agentrack-tx-${crypto.randomUUID()}`);
    tracker = new Tracker(root);
    await tracker.init();
  });

  afterEach(async () => {
    const trackerPath = await realpath(join(root, ".agentrack"));
    await rm(localTransactionDirectory(trackerPath), { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });

  test("concurrent creates preserve every issue and index entry", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => tracker.create({ title: `Concurrent ${i}` })),
    );
    const ids = results.flatMap((result) => ("id" in result ? [result.id] : []));
    const listed = await tracker.list();

    expect(ids).toHaveLength(12);
    expect(listed).toHaveLength(12);
    expect(new Set(listed.map((entry) => entry.id))).toEqual(new Set(ids));
  });

  test("a failure after staging an event leaves the complete old state", async () => {
    const issue = await tracker.create({ title: "Transactional comment" });
    if (!("id" in issue)) throw new Error("Issue creation failed");
    const comment = await tracker.commentsAdd(issue.id, { content: "original" });
    if (!("commentId" in comment)) throw new Error("Comment creation failed");
    const eventPath = join(root, ".agentrack", "issues", `${issue.id}.json`);
    const before = await readFile(eventPath, "utf8");
    const mentionsPath = join(root, ".agentrack", "mentions.json");
    await writeFile(mentionsPath, "{ malformed", "utf8");

    const result = await tracker.commentsUpdate(issue.id, comment.commentId, { content: "changed" });
    expect(result).toBeInstanceOf(AgentrackError);
    expect(result).toMatchObject({ result: "INTERNAL_ERROR", exitCode: 1 });

    expect(await readFile(eventPath, "utf8")).toBe(before);
    expect(await readFile(mentionsPath, "utf8")).toBe("{ malformed");
  });
});
