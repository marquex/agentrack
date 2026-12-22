import { afterEach, describe, expect, test } from "bun:test";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Tracker } from "../../src/core/tracker.js";

const waitForFile = async (path: string, label: string, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await access(path);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const spawnWorker = (mode: string, root: string, issueId: string, coordination: string) => {
  const workerPath = fileURLToPath(new URL("./tracker-public-reader-isolation.worker.ts", import.meta.url));
  return Bun.spawn([process.execPath, workerPath, mode, root, issueId, coordination], {
    stdout: "pipe",
    stderr: "pipe",
  });
};

describe("cross-process public Tracker reader isolation", () => {
  let root: string | undefined;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  test("view blocks during a multi-file replacement and returns the complete new snapshot", async () => {
    root = await mkdtemp(join(tmpdir(), "agentrack-public-reader-isolation-"));
    const coordination = join(root, "coordination");
    await mkdir(coordination);
    const tracker = new Tracker(root);
    await tracker.init();
    const created = await tracker.create({ title: "original title" });
    if (!("id" in created)) throw new Error("Could not seed public reader fixture");

    const writer = spawnWorker("writer", root, created.id, coordination);
    let reader: ReturnType<typeof spawnWorker> | undefined;
    const writerPaused = join(coordination, "writer-paused");
    const readerStarted = join(coordination, "reader-started");
    const readerResult = join(coordination, "reader-result");
    try {
      await waitForFile(writerPaused, "writer first target replacement");
      const firstReplacedPath = await readFile(writerPaused, "utf8");
      expect(["index.json", `issues/${created.id}.json`]).toContain(firstReplacedPath);

      reader = spawnWorker("reader", root, created.id, coordination);
      await waitForFile(readerStarted, "reader API invocation");
      await new Promise((resolve) => setTimeout(resolve, 100));
      await expect(access(readerResult)).rejects.toThrow();

      await writeFile(join(coordination, "release-writer"), "release", "utf8");
      const [writerExit, readerExit, writerStderr, readerStderr] = await Promise.all([
        writer.exited,
        reader.exited,
        new Response(writer.stderr).text(),
        new Response(reader.stderr).text(),
      ]);
      expect(writerExit, writerStderr).toBe(0);
      expect(readerExit, readerStderr).toBe(0);
      expect(JSON.parse(await readFile(readerResult, "utf8"))).toMatchObject({
        id: created.id,
        title: "committed title",
      });
    } finally {
      await writeFile(join(coordination, "release-writer"), "release", "utf8").catch(() => undefined);
      if (reader && reader.exitCode === null) reader.kill();
      if (writer.exitCode === null) writer.kill();
      await Promise.all([writer.exited, ...(reader ? [reader.exited] : [])]);
    }
  }, 20_000);
});
