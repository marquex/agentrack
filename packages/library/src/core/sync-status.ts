import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { localTransactionDirectory, withRecoveredTracker } from "./transaction.js";
import type { SyncLock } from "./sync-lock.js";
import { withPublicErrorsAsync } from "./public-errors.js";
import type { AgentrackError } from "./errors.js";

export type SyncOutcome = "success" | "failure" | "no-op" | "local-only";
export type RemoteObservation = "configured" | "not-configured" | "unknown";
export type SyncOperationEvidence = {
  outcome: SyncOutcome;
  recordedAt: string;
  /** Commit IDs are optional evidence supplied by the caller, not queried here. */
  localCommit?: string;
  remoteCommit?: string;
};

export interface SyncStatus {
  remote: RemoteObservation;
  /** A successful pull is historical evidence only, not a freshness guarantee. */
  pull: { lastAttempt?: SyncOperationEvidence; lastSuccess?: SyncOperationEvidence };
  /** A successful push is recorded only when the caller explicitly reports it. */
  push: { lastAttempt?: SyncOperationEvidence; lastSuccess?: SyncOperationEvidence };
  freshness: "unknown";
}

export interface SyncRecordInput {
  outcome: SyncOutcome;
  remote?: RemoteObservation;
  localCommit?: string;
  remoteCommit?: string;
  /** Optional operation completion time from the sync caller; defaults to now. */
  observedAt?: string;
}

interface StoredStatus extends SyncStatus { version: 1 }

/**
 * Local-only evidence store. It does not inspect Git, contact a remote, or infer
 * freshness. It uses the same canonical worktree lock as tracker transactions.
 */
export class SyncStatusStore {
  private readonly worktreePath: string;
  private readonly branch: string;

  constructor(worktreePath: string, branch: string) {
    if (!worktreePath.trim()) throw new Error("A tracker worktree path is required");
    if (!branch.trim() || branch.length > 255 || /[\0\r\n]/.test(branch)) {
      throw new Error("A valid tracker branch name is required");
    }
    this.worktreePath = worktreePath;
    this.branch = branch;
  }

  recordPull(input: SyncRecordInput): Promise<SyncStatus | AgentrackError> {
    return withPublicErrorsAsync(() => this.recordUnsafe("pull", input));
  }

  recordPush(input: SyncRecordInput): Promise<SyncStatus | AgentrackError> {
    return withPublicErrorsAsync(() => this.recordUnsafe("push", input));
  }

  read(): Promise<SyncStatus | AgentrackError> {
    return withPublicErrorsAsync(() => withRecoveredTracker(this.worktreePath, "read sync status", async (lock) => {
      const stored = await readStored(statusPath(lock.trackerPath, this.branch));
      return stored ? publicStatus(stored) : emptyStatus();
    }));
  }

  private async recordUnsafe(kind: "pull" | "push", input: SyncRecordInput): Promise<SyncStatus> {
    validateInput(input);
    return withRecoveredTracker(this.worktreePath, `record ${kind} observation`, async (lock) => {
      const path = statusPath(lock.trackerPath, this.branch);
      const current = (await readStored(path)) ?? emptyStored();
      const evidence: SyncOperationEvidence = {
        outcome: input.outcome,
        recordedAt: input.observedAt ?? new Date().toISOString(),
        ...(input.localCommit ? { localCommit: input.localCommit } : {}),
        ...(input.remoteCommit ? { remoteCommit: input.remoteCommit } : {}),
      };
      const priorAttempt = current[kind].lastAttempt;
      const isNewestAttempt = !priorAttempt || evidence.recordedAt >= priorAttempt.recordedAt;
      if (isNewestAttempt) current[kind].lastAttempt = evidence;
      const priorSuccess = current[kind].lastSuccess;
      if (evidence.outcome === "success" && (!priorSuccess || evidence.recordedAt >= priorSuccess.recordedAt)) {
        current[kind].lastSuccess = evidence;
      }
      if (input.remote !== undefined && isNewestAttempt) current.remote = input.remote;
      await writeStored(path, current);
      return publicStatus(current);
    });
  }
}

function emptyStatus(): SyncStatus {
  return { remote: "unknown", pull: {}, push: {}, freshness: "unknown" };
}
function emptyStored(): StoredStatus { return { version: 1, ...emptyStatus() }; }
function publicStatus(value: StoredStatus): SyncStatus {
  return { remote: value.remote, pull: value.pull, push: value.push, freshness: "unknown" };
}
function statusPath(worktreePath: string, branch: string): string {
  const base = join(localTransactionDirectory(worktreePath), "sync-status");
  const key = createHash("sha256").update(branch).digest("hex");
  return join(base, `${key}.json`);
}

/** Record evidence synchronously while the caller already holds the canonical sync lock. */
export function recordSyncStatusLocked(
  lock: Pick<SyncLock, "trackerPath">,
  branch: string,
  kind: "pull" | "push",
  input: SyncRecordInput,
): void {
  validateInput(input);
  const path = statusPath(lock.trackerPath, branch);
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let current: StoredStatus;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isStoredStatus(parsed)) throw new Error();
    current = parsed;
  } catch (error) {
    if (!isMissing(error)) throw new Error("Sync observations are unreadable or malformed; preserved without modification");
    current = emptyStored();
  }
  const evidence: SyncOperationEvidence = {
    outcome: input.outcome,
    recordedAt: input.observedAt ?? new Date().toISOString(),
    ...(input.localCommit ? { localCommit: input.localCommit } : {}),
    ...(input.remoteCommit ? { remoteCommit: input.remoteCommit } : {}),
  };
  const prior = current[kind].lastAttempt;
  const newest = !prior || evidence.recordedAt >= prior.recordedAt;
  if (newest) current[kind].lastAttempt = evidence;
  if (evidence.outcome === "success" && (!current[kind].lastSuccess || evidence.recordedAt >= current[kind].lastSuccess!.recordedAt)) {
    current[kind].lastSuccess = evidence;
  }
  if (input.remote !== undefined && newest) current.remote = input.remote;
  const temporary = join(directory, `.sync-${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    fsyncSync(fd);
    closeSync(fd); fd = undefined;
    renameSync(temporary, path);
    const dirFd = openSync(directory, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  } catch {
    if (fd !== undefined) closeSync(fd);
    rmSync(temporary, { force: true });
    throw new Error("Unable to persist sync observation safely");
  }
}

function validateInput(input: SyncRecordInput): void {
  if (!input || !["success", "failure", "no-op", "local-only"].includes(input.outcome)) {
    throw new Error("Sync outcome must be success or failure");
  }
  if (input.remote !== undefined && !["configured", "not-configured", "unknown"].includes(input.remote)) {
    throw new Error("Invalid remote observation");
  }
  if (input.observedAt !== undefined && !isCanonicalTimestamp(input.observedAt)) {
    throw new Error("Observation timestamp must be a canonical UTC ISO timestamp");
  }
  for (const [label, value] of [["local", input.localCommit], ["remote", input.remoteCommit]] as const) {
    if (value !== undefined && !/^[0-9a-f]{4,128}$/i.test(value)) {
      throw new Error(`${label} commit evidence must be a hexadecimal object ID`);
    }
  }
}

async function readStored(path: string): Promise<StoredStatus | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isStoredStatus(parsed)) throw new Error("invalid sync observation format");
    return parsed;
  } catch (error) {
    if (isMissing(error)) return undefined;
    // Never include file contents or arbitrary parse/I/O messages in diagnostics.
    throw new Error("Sync observations are unreadable or malformed; preserved without modification");
  }
}
function isStoredStatus(value: unknown): value is StoredStatus {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<StoredStatus>;
  if (v.version !== 1 || !["configured", "not-configured", "unknown"].includes(v.remote ?? "") || !v.pull || !v.push) return false;
  return isOperationStatus(v.pull) && isOperationStatus(v.push);
}
function isOperationStatus(value: unknown): value is SyncStatus["pull"] {
  if (!value || typeof value !== "object") return false;
  const status = value as SyncStatus["pull"];
  if (!isEvidence(status.lastAttempt) || !isEvidence(status.lastSuccess, true)) return false;
  if (status.lastSuccess && (!status.lastAttempt || status.lastSuccess.recordedAt > status.lastAttempt.recordedAt)) return false;
  return true;
}
function isEvidence(value: unknown, requireSuccess = false): value is SyncOperationEvidence | undefined {
  if (value === undefined) return true;
  if (!value || typeof value !== "object") return false;
  const evidence = value as SyncOperationEvidence;
  return (evidence.outcome === "success" || (!requireSuccess && ["failure", "no-op", "local-only"].includes(evidence.outcome))) &&
    isCanonicalTimestamp(evidence.recordedAt) &&
    (evidence.localCommit === undefined || (typeof evidence.localCommit === "string" && /^[0-9a-f]{4,128}$/i.test(evidence.localCommit))) &&
    (evidence.remoteCommit === undefined || (typeof evidence.remoteCommit === "string" && /^[0-9a-f]{4,128}$/i.test(evidence.remoteCommit)));
}
function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}
function isMissing(error: unknown): boolean { return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT"; }

async function writeStored(path: string, data: StoredStatus): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.sync-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, path);
    const dir = await open(directory, "r");
    try { await dir.sync(); } finally { await dir.close(); }
  } catch {
    if (handle) await handle.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new Error("Unable to persist sync observation safely");
  }
}
