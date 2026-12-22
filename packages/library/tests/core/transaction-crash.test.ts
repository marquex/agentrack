import { afterEach, describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireTrackerLock,
  localTransactionDirectory,
  recoverTransaction,
  runTransaction,
} from "../../src/core/transaction.js";
import { installCrashImage } from "./transaction-crash-fixture.js";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "agentrack-tx-crash-"));
  roots.push(root);
  const tracker = join(root, "tracker");
  await mkdir(tracker);
  return { root, tracker };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function recoverTwice(tracker: string) {
  const lock = await acquireTrackerLock(tracker, { operation: "crash-recovery-test" });
  try {
    await recoverTransaction(lock);
    await recoverTransaction(lock);
  } finally {
    await lock.release();
  }
}

// These fixtures synthesize journal/target images to complement process-kill tests.
// They validate recovery decisions and repeatability, not power-loss behavior of a filesystem.
describe("transaction crash recovery fault images", () => {
  test("preserves an incomplete journal with neither manifest nor commit decision", async () => {
    const { tracker } = await fixture();
    await writeFile(join(tracker, "untouched"), "preserve-me\n");
    const lock = await acquireTrackerLock(tracker);
    const journal = join(lock.directory, "transaction");
    await mkdir(journal);
    await lock.release();

    const recoveryLock = await acquireTrackerLock(tracker);
    try {
      await expect(recoverTransaction(recoveryLock)).rejects.toMatchObject({
        result: "TRANSACTION_RECOVERY_REQUIRED",
        retryGuidance: expect.stringContaining("Do not retry"),
      });
      await expect(recoverTransaction(recoveryLock)).rejects.toMatchObject({
        result: "TRANSACTION_RECOVERY_REQUIRED",
      });
    } finally {
      await recoveryLock.release();
    }
    expect(await readFile(join(tracker, "untouched"), "utf8")).toBe("preserve-me\n");
    expect((await lstat(journal)).isDirectory()).toBe(true);
    expect(await readFile(join(journal, "manifest.json")).catch(() => undefined)).toBeUndefined();
  });

  test.each([
    {
      phase: "manifest durable before commit decision",
      committed: false,
      applied: 0,
      expected: ["old-a\n", "old-b\n"],
    },
    {
      phase: "commit durable before target replacement",
      committed: true,
      applied: 0,
      expected: ["next-a\n", "next-b\n"],
    },
    {
      phase: "one target replaced",
      committed: true,
      applied: 1,
      expected: ["next-a\n", "next-b\n"],
    },
    {
      phase: "all targets replaced before journal cleanup",
      committed: true,
      applied: 2,
      expected: ["next-a\n", "next-b\n"],
    },
    {
      phase: "uncommitted partial target set",
      committed: false,
      applied: 1,
      expected: ["old-a\n", "old-b\n"],
    },
  ])("recovers idempotently from $phase", async ({ committed, applied, expected }) => {
    const { tracker } = await fixture();
    const lock = await acquireTrackerLock(tracker);
    await installCrashImage(lock, { committed, appliedTargets: applied });
    await lock.release();

    await recoverTwice(tracker);
    expect(await readFile(join(tracker, "records/a"), "utf8")).toBe(expected[0]);
    expect(await readFile(join(tracker, "records/b"), "utf8")).toBe(expected[1]);
    await expect(
      readFile(join(localTransactionDirectory(tracker), "transaction")),
    ).rejects.toThrow();
  });

  test("does not silently reclaim a lock whose recorded process is gone", async () => {
    const { tracker } = await fixture();
    const directory = localTransactionDirectory(await realpath(tracker));
    const lockDir = join(directory, "lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(
      join(lockDir, "owner.json"),
      `${JSON.stringify({
        operation: "dead-owner-fixture",
        trackerPath: tracker,
        hostname: "fixture-host",
        pid: 99999999,
        acquiredAt: "2000-01-01T00:00:00.000Z",
        token: "fixture-token",
      })}\n`,
    );
    await expect(acquireTrackerLock(tracker, { timeoutMs: 5, retryMs: 1 })).rejects.toThrow(
      /Timed out waiting for tracker lock.*manually removing a stale lock/,
    );
    expect(await readFile(join(lockDir, "owner.json"), "utf8")).toContain("fixture-token");
  });

  test("a completed acknowledged write remains present after a fresh recovery", async () => {
    const { tracker } = await fixture();
    await runTransaction(tracker, "acknowledged-write-fixture", (tx) => {
      tx.write("acknowledged", "durable\n");
    });
    // The test observes the returned (acknowledged) completion, then runs recovery as
    // a fresh lock acquisition, as a restarted process would.
    await recoverTwice(tracker);
    expect(await readFile(join(tracker, "acknowledged"), "utf8")).toBe("durable\n");
  });
});
