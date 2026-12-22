import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireTrackerLock,
  localTransactionDirectory,
  recoverTransaction,
  runTransaction,
  TrackerLockError,
  withRecoveredTracker,
} from "../../src/core/transaction.js";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "agentrack-tx-test-"));
  roots.push(root);
  const tracker = join(root, "tracker");
  await mkdir(tracker);
  return { root, tracker };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
async function installJournal(tracker: string, committed: boolean) {
  const lock = await acquireTrackerLock(tracker);
  const journal = join(localTransactionDirectory(lock.trackerPath), "transaction");
  await mkdir(journal);
  const old = "old\n";
  const next = "new\n";
  const id = randomUUID();
  const file = (contents: string) => ({
    exists: true,
    sha256: hash(contents),
    base64: Buffer.from(contents).toString("base64"),
  });
  await writeFile(
    join(journal, "manifest.json"),
    JSON.stringify({
      version: 1,
      id,
      trackerPath: lock.trackerPath,
      files: { "record.json": { old: file(old), next: file(next) } },
    }),
  );
  if (committed) await writeFile(join(journal, "COMMIT"), `${id}\n`);
  await writeFile(join(tracker, "record.json"), "partial\n");
  await recoverTransaction(lock);
  await lock.release();
  return committed ? next : old;
}

describe("transaction foundation", () => {
  test("commits a complete write/delete set and serializes reads", async () => {
    const { tracker } = await fixture();
    const result = await runTransaction(tracker, "test", async (tx) => {
      tx.write("nested/a.json", '{"a":1}\n');
      tx.write("nested/b.json", new Uint8Array([0, 1, 2]));
      tx.delete("absent.json");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(await readFile(join(tracker, "nested/a.json"), "utf8")).toBe('{"a":1}\n');
    expect([...(await readFile(join(tracker, "nested/b.json")))]).toEqual([0, 1, 2]);
    const value = await withRecoveredTracker(tracker, "read", async () =>
      readFile(join(tracker, "nested/a.json"), "utf8"),
    );
    expect(value).toContain('"a":1');
  });

  test("commits an empty file and recovers its empty staged bytes", async () => {
    const { tracker } = await fixture();
    await runTransaction(tracker, "empty", (tx) => tx.write("empty", new Uint8Array()));
    expect((await readFile(join(tracker, "empty"))).byteLength).toBe(0);
  });

  test("normalizes equivalent relative target spellings into one write-set entry", async () => {
    const { tracker } = await fixture();
    await runTransaction(tracker, "aliases", (tx) => {
      tx.write("nested/../record", "first");
      tx.write("record", "final");
    });
    expect(await readFile(join(tracker, "record"), "utf8")).toBe("final");
  });

  test("rejects a pre-existing local transaction directory symlink into the worktree", async () => {
    const { tracker } = await fixture();
    const localDirectory = localTransactionDirectory(await realpath(tracker));
    await symlink(tracker, localDirectory, "dir");
    await expect(acquireTrackerLock(tracker)).rejects.toThrow(
      /real directory|outside the tracked worktree/,
    );
    expect(await readFile(join(tracker, "lock")).catch(() => undefined)).toBeUndefined();
  });

  test("does not leave temporary replacement files in the worktree", async () => {
    const { tracker } = await fixture();
    await runTransaction(tracker, "no-worktree-temp", (tx) => {
      tx.write("nested/record.json", "payload");
    });
    const names = await Array.fromAsync(new Bun.Glob("**/*tmp-*").scan({ cwd: tracker }));
    expect(names).toEqual([]);
  });

  test("rejects traversal and symlink targets without changing outside files", async () => {
    const { root, tracker } = await fixture();
    await writeFile(join(root, "outside"), "safe");
    await Bun.$`ln -s ${root} ${join(tracker, "link")}`;
    await expect(
      runTransaction(tracker, "unsafe", (tx) => tx.write("../outside", "bad")),
    ).rejects.toThrow();
    await expect(
      runTransaction(tracker, "unsafe", (tx) => tx.write("link/outside", "bad")),
    ).rejects.toThrow();
    expect(await readFile(join(root, "outside"), "utf8")).toBe("safe");
  });

  test("reports live lock owner on bounded timeout and only releases its own lock", async () => {
    const { tracker } = await fixture();
    const held = await acquireTrackerLock(tracker, { operation: "holder" });
    try {
      await expect(
        acquireTrackerLock(tracker, { timeoutMs: 30, retryMs: 5 }),
      ).rejects.toMatchObject({
        name: "TrackerLockError",
        owner: { operation: "holder", pid: process.pid },
      } satisfies Partial<TrackerLockError>);
    } finally {
      await held.release();
    }
  });

  test("recovery restores uncommitted sets and rolls committed sets forward", async () => {
    const first = await fixture();
    expect(await installJournal(first.tracker, false)).toBe("old\n");
    expect(await readFile(join(first.tracker, "record.json"), "utf8")).toBe("old\n");
    const second = await fixture();
    expect(await installJournal(second.tracker, true)).toBe("new\n");
    expect(await readFile(join(second.tracker, "record.json"), "utf8")).toBe("new\n");
  });

  test("corrupt later manifest entry leaves earlier targets untouched", async () => {
    const { tracker } = await fixture();
    const lock = await acquireTrackerLock(tracker);
    const journal = join(localTransactionDirectory(lock.trackerPath), "transaction");
    await mkdir(journal);
    const snapshot = (text: string) => ({
      exists: true,
      sha256: hash(text),
      base64: Buffer.from(text).toString("base64"),
    });
    const id = randomUUID();
    await writeFile(
      join(journal, "manifest.json"),
      JSON.stringify({
        version: 1,
        id,
        trackerPath: lock.trackerPath,
        files: {
          "a.json": { old: snapshot("old-a"), next: snapshot("new-a") },
          "z.json": {
            old: snapshot("old-z"),
            next: { ...snapshot("new-z"), sha256: "0".repeat(64) },
          },
        },
      }),
    );
    await writeFile(join(journal, "COMMIT"), `${id}\n`);
    await writeFile(join(tracker, "a.json"), "partial-a");
    await writeFile(join(tracker, "z.json"), "partial-z");
    await expect(recoverTransaction(lock)).rejects.toThrow();
    expect(await readFile(join(tracker, "a.json"), "utf8")).toBe("partial-a");
    expect(await readFile(join(tracker, "z.json"), "utf8")).toBe("partial-z");
    await lock.release();
  });

  test("multiprocess increments are serialized without lost updates", async () => {
    const { tracker } = await fixture();
    await writeFile(join(tracker, "counter"), "0");
    const moduleUrl = new URL("../../src/core/transaction.ts", import.meta.url).href;
    const script = `import {runTransaction} from ${JSON.stringify(moduleUrl)}; const p=${JSON.stringify(tracker)}; for(let i=0;i<8;i++){await runTransaction(p,"child",async tx=>{const n=Number(Buffer.from((await tx.read("counter"))!).toString()); await new Promise(r=>setTimeout(r,2)); tx.write("counter",String(n+1));});}`;
    const children = Array.from({ length: 4 }, () =>
      Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" }),
    );
    const results = await Promise.all(
      children.map(async (child) => ({
        code: await child.exited,
        err: await new Response(child.stderr).text(),
      })),
    );
    expect(results).toEqual(results.map(() => ({ code: 0, err: "" })));
    expect(await readFile(join(tracker, "counter"), "utf8")).toBe("32");
  });
});
