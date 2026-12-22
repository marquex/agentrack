import { afterEach, describe, expect, test } from "bun:test";
import {
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { acquireTrackerLock, withTrackerLock } from "../../src/core/transaction-lock";
import { TransactionRecoveryError } from "../../src/core/errors";
import {
  acquireSyncLock,
  SyncLockError,
  syncLockDirectory,
  withSyncLock,
} from "../../src/core/sync-lock";

describe("sync lock", () => {
  const dirs: string[] = [];
  function trackerDir(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "agentrack-sync-lock-")));
    dirs.push(root);
    const tracker = join(root, "tracker");
    mkdirSync(tracker);
    return tracker;
  }
  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  test("uses the canonical transaction lock identity and releases normally", async () => {
    const tracker = trackerDir();
    const alias = join(dirname(tracker), "alias");
    // Resolve the same directory through a symlink, as separate callers may use aliases.
    const { symlinkSync } = await import("node:fs");
    symlinkSync(tracker, alias);
    const lock = acquireSyncLock(alias, "push");
    const canonical = realpathSync(tracker);
    expect(lock.trackerPath).toBe(canonical);
    expect(lock.directory).toBe(syncLockDirectory(canonical));
    // The async acquisition should never return while the sync lock is held.
    await expect(acquireTrackerLock(tracker, { timeoutMs: 30, retryMs: 5 })).rejects.toThrow();
    lock.release();
    const transactionLock = await acquireTrackerLock(tracker, { timeoutMs: 100, retryMs: 5 });
    await transactionLock.release();
  });

  test("times out with owner diagnostics and does not steal an existing lock", () => {
    const tracker = trackerDir();
    const held = acquireSyncLock(tracker, "pull");
    try {
      expect(() => acquireSyncLock(tracker, "push", { timeoutMs: 20, retryMs: 5 })).toThrow(
        SyncLockError,
      );
      try {
        acquireSyncLock(tracker, "push", { timeoutMs: 1, retryMs: 1 });
      } catch (error) {
        expect((error as SyncLockError).owner?.operation).toBe("pull");
        expect((error as Error).message).toContain(
          "synchronous sync cannot wait for an operation that needs this event loop",
        );
      }
      expect(held.owner.operation).toBe("pull");
    } finally {
      held.release();
    }
  });

  test("fails immediately and preserves a lock with missing or unreadable owner metadata", () => {
    for (const metadata of [undefined, "not-json"]) {
      const tracker = trackerDir();
      const lockPath = join(syncLockDirectory(realpathSync(tracker)), "lock");
      mkdirSync(lockPath, { recursive: true });
      if (metadata !== undefined) writeFileSync(join(lockPath, "owner.json"), metadata);
      const before = performance.now();
      expect(() => acquireSyncLock(tracker, "push", { timeoutMs: 1_000, retryMs: 5 })).toThrow(
        /owner metadata is missing or unreadable/,
      );
      expect(performance.now() - before).toBeLessThan(100);
      expect(() => realpathSync(lockPath)).not.toThrow();
      const ownerPath = join(lockPath, "owner.json");
      if (metadata === undefined) expect(() => realpathSync(ownerPath)).toThrow();
      else expect(readFileSync(ownerPath, "utf8")).toBe(metadata);
    }
  });

  test("waits only boundedly for an owner in another process", () => {
    const tracker = trackerDir();
    const directory = syncLockDirectory(realpathSync(tracker));
    const lockPath = join(directory, "lock");
    mkdirSync(lockPath, { recursive: true });
    writeFileSync(
      join(lockPath, "owner.json"),
      JSON.stringify({
        operation: "remote-test",
        trackerPath: realpathSync(tracker),
        hostname: "another-host",
        pid: process.pid + 1,
        acquiredAt: new Date().toISOString(),
        token: "other-owner",
      }),
    );
    let error: unknown;
    const before = performance.now();
    try {
      acquireSyncLock(tracker, "pull", { timeoutMs: 25, retryMs: 5 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SyncLockError);
    expect((error as SyncLockError).owner?.operation).toBe("remote-test");
    expect(performance.now() - before).toBeGreaterThanOrEqual(20);
  });

  test("fails closed and preserves an incomplete journal before sync work", () => {
    const tracker = trackerDir();
    const directory = syncLockDirectory(realpathSync(tracker));
    mkdirSync(directory);
    const journal = join(directory, "transaction");
    mkdirSync(journal);
    let gitWorkWouldRun = false;
    expect(() =>
      withSyncLock(tracker, "push", () => {
        gitWorkWouldRun = true;
      }),
    ).toThrow(TransactionRecoveryError);
    expect(gitWorkWouldRun).toBe(false);
    expect(lstatSync(journal).isDirectory()).toBe(true);
  });

  test("same-process contention fails immediately so the async tracker operation can complete", async () => {
    const tracker = trackerDir();
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let operationFinished = false;
    const operation = withTrackerLock(tracker, { operation: "async-test" }, async () => {
      signalStarted();
      await new Promise<void>((resolve) => setTimeout(resolve, 15));
      operationFinished = true;
    });
    await started;

    const before = performance.now();
    expect(() => acquireSyncLock(tracker, "pull", { timeoutMs: 1_000, retryMs: 5 })).toThrow(
      SyncLockError,
    );
    expect(performance.now() - before).toBeLessThan(100);
    expect(operationFinished).toBe(false);
    await operation;
    expect(operationFinished).toBe(true);
  });

  test("a transaction lock excludes sync operations", async () => {
    const tracker = trackerDir();
    const held = await acquireTrackerLock(tracker);
    try {
      expect(() => acquireSyncLock(tracker, "pull", { timeoutMs: 20, retryMs: 5 })).toThrow(
        SyncLockError,
      );
    } finally {
      await held.release();
    }
    const sync = acquireSyncLock(tracker, "pull");
    sync.release();
  });
});
