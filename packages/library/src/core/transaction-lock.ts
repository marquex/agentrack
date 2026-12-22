import { hostname } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstat, realpath } from "node:fs/promises";

export interface LockOwner {
  operation: string;
  trackerPath: string;
  hostname: string;
  pid: number;
  processStartedAt?: number;
  acquiredAt: string;
  token: string;
}

export interface LockOptions {
  operation?: string;
  timeoutMs?: number;
  retryMs?: number;
}

export class TrackerLockError extends Error {
  readonly lockPath: string;
  readonly owner: LockOwner | undefined;
  constructor(message: string, lockPath: string, owner?: LockOwner) {
    super(message);
    this.name = "TrackerLockError";
    this.lockPath = lockPath;
    this.owner = owner;
  }
}

export interface TrackerLock {
  readonly trackerPath: string;
  readonly directory: string;
  readonly owner: LockOwner;
  release(): Promise<void>;
}

/** Resolve existing tracker worktrees to a shared identity, then use a sibling
 * local directory so journals and locks are never inside the tracked worktree. */
export async function canonicalTrackerPath(trackerPath: string): Promise<string> {
  return realpath(resolve(trackerPath));
}

export function localTransactionDirectory(canonicalPath: string): string {
  const key = createHash("sha256").update(canonicalPath).digest("hex").slice(0, 24);
  return join(dirname(canonicalPath), `.agentrack-local-${key}`);
}

function processStartIdentity(): number | undefined {
  // Linux exposes process start ticks in /proc; this is diagnostic only.
  try {
    const stat = readFileSync(`/proc/${process.pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ticks = Number(fields[19]);
    return Number.isFinite(ticks) ? ticks : undefined;
  } catch {
    return undefined;
  }
}

async function syncDirectory(path: string): Promise<void> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY);
    await handle.sync();
  } catch (error) {
    if (!new Set(["EINVAL", "ENOTSUP", "EISDIR"]).has((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  } finally {
    await handle?.close();
  }
}

async function readOwner(lockPath: string): Promise<LockOwner | undefined> {
  try {
    return JSON.parse(await readFile(join(lockPath, "owner.json"), "utf8")) as LockOwner;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

export async function acquireTrackerLock(
  trackerPath: string,
  options: LockOptions = {},
): Promise<TrackerLock> {
  const canonical = await canonicalTrackerPath(trackerPath);
  const directory = localTransactionDirectory(canonical);
  let directoryCreated = false;
  try {
    await mkdir(directory, { mode: 0o700 });
    directoryCreated = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (directoryCreated) await syncDirectory(dirname(directory));
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error("Tracker lock/journal path must be a real directory, not a symlink");
  }
  const realDirectory = await realpath(directory);
  const insideTracker = relative(canonical, realDirectory);
  if (
    realDirectory !== resolve(directory) ||
    insideTracker === "" ||
    (insideTracker !== ".." && !insideTracker.startsWith(`..${sep}`) && !isAbsolute(insideTracker))
  ) {
    throw new Error("Tracker lock/journal directory must resolve outside the tracked worktree");
  }
  if ((await stat(directory)).dev !== (await stat(canonical)).dev) {
    throw new Error(
      "Tracker lock/journal directory is not on the same filesystem as the tracker; refusing unsafe coordination",
    );
  }
  const lockPath = join(directory, "lock");
  const token = randomUUID();
  const startedAt = processStartIdentity();
  const owner: LockOwner = {
    operation: options.operation ?? "unspecified",
    trackerPath: canonical,
    hostname: hostname(),
    pid: process.pid,
    ...(startedAt === undefined ? {} : { processStartedAt: startedAt }),
    acquiredAt: new Date().toISOString(),
    token,
  };
  const timeoutMs = options.timeoutMs ?? 10_000;
  const retryMs = options.retryMs ?? 25;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      // Persist lock-directory creation before publishing owner metadata. If a sync
      // fails, leave the lock in place rather than risk admitting a second writer.
      await syncDirectory(directory);
      const ownerHandle = await open(join(lockPath, "owner.json"), "wx", 0o600);
      try {
        await ownerHandle.writeFile(`${JSON.stringify(owner)}\n`);
        await ownerHandle.sync();
      } finally {
        await ownerHandle.close();
      }
      await syncDirectory(lockPath);
      let released = false;
      return {
        trackerPath: canonical,
        directory,
        owner,
        async release() {
          if (released) return;
          const actual = await readOwner(lockPath);
          if (actual?.token !== token)
            throw new TrackerLockError(
              "Lock ownership changed; refusing to release another owner's lock",
              lockPath,
              actual,
            );
          await rm(lockPath, { recursive: true });
          await syncDirectory(directory);
          released = true;
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await readOwner(lockPath);
      if (Date.now() >= deadline) {
        const details = existing
          ? ` Owner: ${existing.operation} pid ${existing.pid} on ${existing.hostname}, acquired ${existing.acquiredAt}.`
          : " Owner metadata is unavailable.";
        throw new TrackerLockError(
          `Timed out waiting for tracker lock.${details} Stop cooperating processes, inspect and preserve journal artifacts, then recover before manually removing a stale lock.`,
          lockPath,
          existing,
        );
      }
      await sleep(Math.min(retryMs, Math.max(1, deadline - Date.now())));
    }
  }
}

export async function withTrackerLock<T>(
  trackerPath: string,
  options: LockOptions,
  fn: (lock: TrackerLock) => Promise<T>,
): Promise<T> {
  const lock = await acquireTrackerLock(trackerPath, options);
  try {
    return await fn(lock);
  } finally {
    await lock.release();
  }
}
