import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { recoverTransactionSync } from "./sync-recovery.js";

export interface SyncLockOwner {
  operation: "pull" | "push";
  trackerPath: string;
  hostname: string;
  pid: number;
  acquiredAt: string;
  token: string;
}

export interface SyncLockOptions {
  timeoutMs?: number;
  retryMs?: number;
}

export class SyncLockError extends Error {
  readonly lockPath: string;
  readonly owner: SyncLockOwner | undefined;

  constructor(message: string, lockPath: string, owner?: SyncLockOwner) {
    super(message);
    this.name = "SyncLockError";
    this.lockPath = lockPath;
    this.owner = owner;
  }
}

export interface SyncLock {
  readonly trackerPath: string;
  readonly directory: string;
  readonly owner: SyncLockOwner;
  release(): void;
}

export class SyncRecoveryRequiredError extends Error {
  readonly journalPath: string;
  constructor(journalPath: string) {
    super(`Pending tracker transaction journal requires recovery before Git sync: ${journalPath}`);
    this.name = "SyncRecoveryRequiredError";
    this.journalPath = journalPath;
  }
}

/** Must match transaction-lock.ts so sync and transactions coordinate on one lock. */
export function syncLockDirectory(canonicalPath: string): string {
  const key = createHash("sha256").update(canonicalPath).digest("hex").slice(0, 24);
  return join(dirname(canonicalPath), `.agentrack-local-${key}`);
}

function syncDirectory(path: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY);
    fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!new Set(["EINVAL", "ENOTSUP", "EISDIR"]).has(code ?? "")) throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readOwner(lockPath: string): SyncLockOwner | undefined {
  try {
    return JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")) as SyncLockOwner;
  } catch {
    return undefined;
  }
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Recover a pending transaction while the canonical sync lock is held. */
export function assertNoPendingTransaction(lock: Pick<SyncLock, "directory" | "trackerPath">): void {
  recoverTransactionSync(lock);
}

function removeIncompleteOwnedLock(lockPath: string, dev: number, ino: number, token: string): void {
  try {
    const info = lstatSync(lockPath);
    if (!info.isDirectory() || info.dev !== dev || info.ino !== ino) return;
    const actual = readOwner(lockPath);
    // Missing owner metadata is safe to remove only for the exact directory inode
    // created by this acquisition attempt.
    if (actual && actual.token !== token) return;
    rmSync(lockPath, { recursive: true });
  } catch {
    // Preserve the original acquisition error; leave artifacts for manual inspection.
  }
}

/** Acquire the same local interprocess lock used by tracker transactions, synchronously. */
export function acquireSyncLock(
  trackerPath: string,
  operation: SyncLockOwner["operation"],
  options: SyncLockOptions = {},
): SyncLock {
  const canonical = realpathSync(resolve(trackerPath));
  const directory = syncLockDirectory(canonical);
  let createdDirectory = false;
  try {
    mkdirSync(directory, { mode: 0o700 });
    createdDirectory = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (createdDirectory) syncDirectory(dirname(directory));
  const dirStat = lstatSync(directory);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error("Tracker lock/journal path must be a real directory, not a symlink");
  }
  const realDirectory = realpathSync(directory);
  const outsidePath = relative(canonical, realDirectory);
  if (
    realDirectory !== resolve(directory) || outsidePath === "" ||
    (outsidePath !== ".." && !outsidePath.startsWith(`..${sep}`) && !isAbsolute(outsidePath))
  ) {
    throw new Error("Tracker lock/journal directory must resolve outside the tracked worktree");
  }
  if (statSync(directory).dev !== statSync(canonical).dev) {
    throw new Error("Tracker lock/journal directory is not on the same filesystem as the tracker; refusing unsafe coordination");
  }

  const lockPath = join(directory, "lock");
  const token = randomUUID();
  const owner: SyncLockOwner = {
    operation,
    trackerPath: canonical,
    hostname: hostname(),
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
    token,
  };
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  const retryMs = options.retryMs ?? 25;

  while (true) {
    let createdLock: { dev: number; ino: number } | undefined;
    try {
      mkdirSync(lockPath, { mode: 0o700 });
      const createdInfo = lstatSync(lockPath);
      createdLock = { dev: createdInfo.dev, ino: createdInfo.ino };
      syncDirectory(directory);
      const ownerPath = join(lockPath, "owner.json");
      const fd = openSync(ownerPath, "wx", 0o600);
      try {
        writeFileSync(fd, `${JSON.stringify(owner)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      syncDirectory(lockPath);
      let released = false;
      return {
        trackerPath: canonical,
        directory,
        owner,
        release() {
          if (released) return;
          const actual = readOwner(lockPath);
          if (actual?.token !== token) {
            throw new SyncLockError("Lock ownership changed; refusing to release another owner's lock", lockPath, actual);
          }
          rmSync(lockPath, { recursive: true });
          syncDirectory(directory);
          released = true;
        },
      };
    } catch (error) {
      if (createdLock) {
        removeIncompleteOwnedLock(lockPath, createdLock.dev, createdLock.ino, token);
      }
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = readOwner(lockPath);
      if (!existing) {
        throw new SyncLockError(
          "Tracker lock owner metadata is missing or unreadable; refusing to wait or alter the lock. Inspect pending transaction artifacts before recovery.",
          lockPath,
        );
      }
      if (existing.pid === process.pid && existing.hostname === owner.hostname) {
        throw new SyncLockError(
          `Tracker lock is already held by this process for ${existing.operation}; synchronous sync cannot wait for an operation that needs this event loop.`,
          lockPath,
          existing,
        );
      }
      if (Date.now() >= deadline) {
        const details = existing
          ? ` Owner: ${existing.operation} pid ${existing.pid} on ${existing.hostname}, acquired ${existing.acquiredAt}.`
          : " Owner metadata is unavailable.";
        throw new SyncLockError(
          `Timed out waiting for tracker lock.${details} Stop cooperating processes, inspect pending transaction artifacts, then recover before manually removing a stale lock. Elapsed time alone does not establish staleness.`,
          lockPath,
          existing,
        );
      }
      pause(Math.min(retryMs, Math.max(1, deadline - Date.now())));
    }
  }
}

export function withSyncLock<T>(
  trackerPath: string,
  operation: SyncLockOwner["operation"],
  fn: (lock: SyncLock) => T,
  options?: SyncLockOptions,
): T {
  const lock = acquireSyncLock(trackerPath, operation, options);
  try {
    assertNoPendingTransaction(lock);
    return fn(lock);
  } finally {
    lock.release();
  }
}
