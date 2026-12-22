import { createHash, randomUUID } from "node:crypto";
import { AgentrackError, ErrorCodes, TransactionRecoveryError } from "./errors.js";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type LockOptions, type TrackerLock, withTrackerLock } from "./transaction-lock.js";
export { TransactionRecoveryError };

export {
  acquireTrackerLock,
  canonicalTrackerPath,
  localTransactionDirectory,
  TrackerLockError,
  withTrackerLock,
} from "./transaction-lock.js";
export type { LockOptions, LockOwner, TrackerLock } from "./transaction-lock.js";

export type WriteSetEntry =
  | { path: string; contents: string | Uint8Array }
  | { path: string; delete: true };
export interface TransactionContext {
  readonly trackerPath: string;
  read(path: string): Promise<Uint8Array | undefined>;
  write(path: string, contents: string | Uint8Array): void;
  delete(path: string): void;
}
export type TransactionPhase =
  | { phase: "manifest-durable" }
  | { phase: "commit-durable" }
  | { phase: "target-replaced"; path: string }
  | { phase: "targets-verified" };

export type TransactionIoOperation = "mkdir" | "open" | "write" | "fsync" | "rename" | "unlink";
export type TransactionIoFault = (operation: TransactionIoOperation, path: string) => void;

export interface TransactionOptions extends LockOptions {
  operation?: string;
  /** Internal deterministic crash/failure injection seams; omitted in normal production use. */
  onPhase?: (phase: TransactionPhase) => void | Promise<void>;
  beforeIo?: TransactionIoFault;
}
interface VersionedFile {
  exists: boolean;
  sha256?: string;
  base64?: string;
}
interface Manifest {
  version: 1;
  id: string;
  trackerPath: string;
  files: Record<string, { old: VersionedFile; next: VersionedFile }>;
}

export class CommitOutcomeUnknownError extends AgentrackError {
  readonly transactionId: string;
  readonly retryGuidance =
    "Do not retry this operation. Recover or inspect the transaction before deciding whether to repeat it.";

  constructor(transactionId: string, journalPath: string, cause?: unknown) {
    super(
      ErrorCodes.COMMIT_OUTCOME_UNKNOWN.result,
      `Transaction ${transactionId} has a durable or possibly published commit decision, but recovery did not complete. Do not retry this operation; recover or inspect this transaction first.`,
      ErrorCodes.COMMIT_OUTCOME_UNKNOWN.exitCode,
    );
    this.name = "CommitOutcomeUnknownError";
    this.transactionId = transactionId;
    Object.defineProperty(this, "journalPath", { enumerable: false, value: journalPath });
    if (cause !== undefined) this.cause = cause;
  }
}

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const bytes = (data: string | Uint8Array) =>
  typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
async function fsyncDirectory(path: string, beforeIo?: TransactionIoFault): Promise<void> {
  beforeIo?.("open", path);
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY);
    beforeIo?.("fsync", path);
    await handle.sync();
  } catch (error) {
    // Some supported platforms/filesystems do not permit opening or syncing directories.
    if (!new Set(["EINVAL", "ENOTSUP", "EISDIR"]).has((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  } finally {
    await handle?.close();
  }
}
async function ensureDurableParents(
  root: string,
  parent: string,
  beforeIo?: TransactionIoFault,
): Promise<void> {
  const rel = relative(root, parent);
  let current = root;
  if (!rel) return;
  for (const component of rel.split(sep)) {
    const next = join(current, component);
    try {
      beforeIo?.("mkdir", next);
      await mkdir(next, { mode: 0o700 });
      await fsyncDirectory(current, beforeIo);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const info = await lstat(next);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error(`Unsafe transaction directory: ${next}`);
    current = next;
  }
}
async function durableWrite(
  path: string,
  data: Uint8Array,
  root?: string,
  beforeIo?: TransactionIoFault,
): Promise<void> {
  if (root) await ensureDurableParents(root, dirname(path), beforeIo);
  else {
    beforeIo?.("mkdir", dirname(path));
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  }
  const tmp = `${path}.tmp-${randomUUID()}`;
  beforeIo?.("open", tmp);
  const handle = await open(tmp, "wx", 0o600);
  try {
    beforeIo?.("write", tmp);
    await handle.writeFile(data);
    beforeIo?.("fsync", tmp);
    await handle.sync();
  } finally {
    await handle.close();
  }
  beforeIo?.("rename", path);
  await rename(tmp, path);
  await fsyncDirectory(dirname(path), beforeIo);
}
function encode(data: Uint8Array): VersionedFile {
  return { exists: true, sha256: digest(data), base64: Buffer.from(data).toString("base64") };
}
function decode(file: VersionedFile, label: string): Buffer | undefined {
  if (!file || typeof file !== "object" || typeof file.exists !== "boolean")
    throw new Error(`Malformed snapshot for ${label}`);
  if (!file.exists) {
    if (Object.keys(file).some((key) => key !== "exists"))
      throw new Error(`Unexpected data for absent snapshot ${label}`);
    return undefined;
  }
  if (
    typeof file.base64 !== "string" ||
    typeof file.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(file.sha256)
  ) {
    throw new Error(`Missing or malformed integrity data for ${label}`);
  }
  const data = Buffer.from(file.base64, "base64");
  if (data.toString("base64") !== file.base64 || digest(data) !== file.sha256)
    throw new Error(`Integrity check failed for ${label}`);
  if (Object.keys(file).some((key) => !["exists", "sha256", "base64"].includes(key)))
    throw new Error(`Unexpected snapshot fields for ${label}`);
  return data;
}
function safeTarget(root: string, filePath: string): string {
  if (!filePath || isAbsolute(filePath))
    throw new Error(`Transaction path must be relative: ${filePath}`);
  const target = resolve(root, filePath);
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`Transaction path escapes tracker: ${filePath}`);
  return target;
}
function normalizedRelative(root: string, filePath: string): string {
  return relative(root, safeTarget(root, filePath));
}
async function assertNoSymlinkParents(root: string, target: string): Promise<void> {
  const rel = relative(root, target).split(sep);
  let current = root;
  for (const part of rel) {
    current = join(current, part);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink())
        throw new Error(`Refusing symlink in transaction path: ${current}`);
      if (current !== target && !stat.isDirectory())
        throw new Error(`Non-directory parent in transaction path: ${current}`);
      if (current === target && !stat.isFile())
        throw new Error(`Transaction target is not a regular file: ${current}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
async function readTarget(root: string, relativePath: string): Promise<Buffer | undefined> {
  const target = safeTarget(root, relativePath);
  await assertNoSymlinkParents(root, target);
  try {
    return await readFile(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
async function applyFile(
  root: string,
  journal: string,
  relativePath: string,
  file: VersionedFile,
  beforeIo?: TransactionIoFault,
): Promise<void> {
  const target = safeTarget(root, relativePath);
  await assertNoSymlinkParents(root, target);
  const data = decode(file, relativePath);
  if (data === undefined) {
    try {
      beforeIo?.("unlink", target);
      await unlink(target);
      await fsyncDirectory(dirname(target), beforeIo);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return;
  }
  // Replacement staging stays outside the tracked worktree. The manifest retains
  // the bytes so a consumed stage can always be recreated during roll-forward.
  await ensureDurableParents(root, dirname(target), beforeIo);
  const staged = join(journal, `stage-${randomUUID()}`);
  beforeIo?.("open", staged);
  const handle = await open(staged, "wx", 0o600);
  try {
    beforeIo?.("write", staged);
    await handle.writeFile(data);
    beforeIo?.("fsync", staged);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fsyncDirectory(journal, beforeIo);
  beforeIo?.("rename", target);
  await rename(staged, target);
  await fsyncDirectory(dirname(target), beforeIo);
}
async function verifyFile(
  root: string,
  relativePath: string,
  expected: VersionedFile,
): Promise<boolean> {
  const current = await readTarget(root, relativePath);
  return expected.exists
    ? current !== undefined && digest(current) === expected.sha256
    : current === undefined;
}
async function parseManifest(journal: string): Promise<Manifest> {
  const manifest = JSON.parse(await readFile(join(journal, "manifest.json"), "utf8")) as Manifest;
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.version !== 1 ||
    typeof manifest.id !== "string" ||
    typeof manifest.trackerPath !== "string" ||
    !manifest.files ||
    typeof manifest.files !== "object" ||
    Array.isArray(manifest.files) ||
    Object.keys(manifest).some((key) => !["version", "id", "trackerPath", "files"].includes(key))
  ) {
    throw new Error("Unsupported or malformed transaction manifest");
  }
  for (const [path, pair] of Object.entries(manifest.files)) {
    if (
      !pair ||
      typeof pair !== "object" ||
      !Object.hasOwn(pair, "old") ||
      !Object.hasOwn(pair, "next") ||
      Object.keys(pair).some((key) => key !== "old" && key !== "next")
    ) {
      throw new Error(`Malformed manifest entry for ${path}`);
    }
  }
  return manifest;
}

/** Recover the single serialized write-set journal. Caller must hold the tracker lock. */
export async function recoverTransaction(
  lock: TrackerLock,
  beforeIo?: TransactionIoFault,
): Promise<void> {
  const journal = join(lock.directory, "transaction");
  try {
    await lstat(journal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let transactionId: string | undefined;
  try {
    const localStat = await lstat(lock.directory);
    if (!localStat.isDirectory() || localStat.isSymbolicLink())
      throw new Error("Lock/journal location is not a regular directory");
    const realLocal = await realpath(lock.directory);
    const fromTracker = relative(lock.trackerPath, realLocal);
    if (
      realLocal !== resolve(lock.directory) ||
      fromTracker === "" ||
      (fromTracker !== ".." && !fromTracker.startsWith(`..${sep}`) && !isAbsolute(fromTracker))
    ) {
      throw new Error("Lock/journal location does not resolve outside the tracked worktree");
    }
    const journalStat = await lstat(journal);
    if (!journalStat.isDirectory() || journalStat.isSymbolicLink())
      throw new Error("Journal is not a regular directory");
    const localDevice = (await stat(lock.directory)).dev;
    const trackerDevice = (await stat(lock.trackerPath)).dev;
    if (localDevice !== trackerDevice)
      throw new Error("Transaction journal and tracker are not on the same filesystem");
    // Missing metadata is ambiguous after a crash. Preserve incomplete journals
    // rather than assuming that no transaction data was published.
    try {
      const manifestStat = await lstat(join(journal, "manifest.json"));
      if (!manifestStat.isFile() || manifestStat.isSymbolicLink())
        throw new Error("Manifest is not a regular file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        try {
          await lstat(join(journal, "COMMIT"));
          throw new Error(
            "Commit marker exists without its manifest; preserving recovery evidence",
          );
        } catch (markerError) {
          if ((markerError as NodeJS.ErrnoException).code !== "ENOENT") throw markerError;
        }
        throw new Error(
          "Transaction journal has neither a manifest nor a commit decision. Preserve it and inspect or restore its metadata before retrying; recovery made no target changes.",
        );
      }
      throw error;
    }
    const manifest = await parseManifest(journal);
    transactionId = manifest.id;
    if (manifest.trackerPath !== lock.trackerPath)
      throw new Error("Journal tracker identity does not match locked tracker");
    const decisionPath = join(journal, "COMMIT");
    let committed = false;
    try {
      const decisionStat = await lstat(decisionPath);
      if (!decisionStat.isFile() || decisionStat.isSymbolicLink())
        throw new Error("Commit decision is not a regular file");
      const decision = await readFile(decisionPath, "utf8");
      if (decision !== `${manifest.id}\n`)
        throw new Error("Commit decision does not match transaction manifest");
      committed = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const normalizedPaths = new Set<string>();
    const plan: Array<{ path: string; expected: VersionedFile; needsApply: boolean }> = [];
    // Complete validation and preflight every destination before the first mutation.
    for (const [filePath, pair] of Object.entries(manifest.files)) {
      const normalized = normalizedRelative(lock.trackerPath, filePath);
      if (normalized !== filePath || normalizedPaths.has(normalized))
        throw new Error(`Duplicate or non-canonical journal target: ${filePath}`);
      normalizedPaths.add(normalized);
      const oldData = decode(pair.old, `${filePath} old snapshot`);
      const nextData = decode(pair.next, `${filePath} new snapshot`);
      const expected = committed ? pair.next : pair.old;
      const expectedData = committed ? nextData : oldData;
      const current = await readTarget(lock.trackerPath, filePath);
      const matches =
        expectedData === undefined
          ? current === undefined
          : current !== undefined && digest(current) === digest(expectedData);
      plan.push({ path: filePath, expected, needsApply: !matches });
    }
    for (const item of plan) {
      if (item.needsApply)
        await applyFile(lock.trackerPath, journal, item.path, item.expected, beforeIo);
    }
    for (const item of plan)
      if (!(await verifyFile(lock.trackerPath, item.path, item.expected))) {
        throw new Error(`Recovery verification failed for ${item.path}`);
      }
    await rm(journal, { recursive: true });
    await fsyncDirectory(lock.directory);
  } catch (cause) {
    throw new TransactionRecoveryError(journal, { cause }, transactionId);
  }
}

async function commit(
  lock: TrackerLock,
  changes: Map<string, Buffer | undefined>,
  onPhase?: TransactionOptions["onPhase"],
  beforeIo?: TransactionIoFault,
): Promise<void> {
  if (changes.size === 0) return;
  const journal = join(lock.directory, "transaction");
  try {
    await mkdir(journal, { mode: 0o700 });
  } catch (cause) {
    throw new TransactionRecoveryError(journal, { cause });
  }
  const files: Manifest["files"] = {};
  let transactionId: string | undefined;
  let commitDecisionDurable = false;
  try {
    if ((await stat(lock.directory)).dev !== (await stat(lock.trackerPath)).dev)
      throw new Error("Transaction journal and tracker are not on the same filesystem");
    await fsyncDirectory(lock.directory);
    for (const [filePath, next] of [...changes].sort(([a], [b]) => a.localeCompare(b))) {
      const old = await readTarget(lock.trackerPath, filePath);
      files[filePath] = {
        old: old === undefined ? { exists: false } : encode(old),
        next: next === undefined ? { exists: false } : encode(next),
      };
    }
    const manifest: Manifest = {
      version: 1,
      id: randomUUID(),
      trackerPath: lock.trackerPath,
      files,
    };
    transactionId = manifest.id;
    await durableWrite(
      join(journal, "manifest.json"),
      Buffer.from(`${JSON.stringify(manifest)}\n`),
      lock.directory,
      beforeIo,
    );
    await fsyncDirectory(journal);
    await onPhase?.({ phase: "manifest-durable" });
    // durableWrite syncs the marker file and journal directory before any target is modified.
    await durableWrite(
      join(journal, "COMMIT"),
      Buffer.from(`${manifest.id}\n`),
      lock.directory,
      beforeIo,
    );
    commitDecisionDurable = true;
    await onPhase?.({ phase: "commit-durable" });
    for (const [filePath, pair] of Object.entries(files)) {
      await applyFile(lock.trackerPath, journal, filePath, pair.next, beforeIo);
      await onPhase?.({ phase: "target-replaced", path: filePath });
    }
    for (const [filePath, pair] of Object.entries(files))
      if (!(await verifyFile(lock.trackerPath, filePath, pair.next)))
        throw new Error(`Commit verification failed for ${filePath}`);
    await onPhase?.({ phase: "targets-verified" });
    await rm(journal, { recursive: true });
    await fsyncDirectory(lock.directory);
  } catch (cause) {
    // If marker publication itself errored, an observable marker is still a one-way
    // decision: never return an ordinary retryable failure or roll its targets back.
    if (!commitDecisionDurable && transactionId) {
      try {
        await lstat(join(journal, "COMMIT"));
        commitDecisionDurable = true;
      } catch (markerError) {
        if ((markerError as NodeJS.ErrnoException).code !== "ENOENT") commitDecisionDurable = true;
      }
    }
    if (commitDecisionDurable && transactionId) {
      try {
        await recoverTransaction(lock, beforeIo);
        return;
      } catch (recoveryCause) {
        throw new CommitOutcomeUnknownError(
          transactionId,
          journal,
          new AggregateError(
            [cause, recoveryCause],
            "Commit failed and immediate roll-forward recovery did not complete",
          ),
        );
      }
    }
    throw new TransactionRecoveryError(journal, { cause }, transactionId);
  }
}

/** Serialize, recover, prepare a write set, and commit it as one local transaction. */
export async function runTransaction<T>(
  trackerPath: string,
  operation: string,
  prepare: (context: TransactionContext) => Promise<T> | T,
  options: Omit<TransactionOptions, "operation"> = {},
): Promise<T> {
  return withTrackerLock(trackerPath, { ...options, operation }, async (lock) => {
    await recoverTransaction(lock);
    const changes = new Map<string, Buffer | undefined>();
    const context: TransactionContext = {
      trackerPath: lock.trackerPath,
      async read(filePath) {
        const normalized = normalizedRelative(lock.trackerPath, filePath);
        if (changes.has(normalized)) return changes.get(normalized);
        return (await readTarget(lock.trackerPath, normalized))?.subarray();
      },
      write(filePath, contents) {
        changes.set(normalizedRelative(lock.trackerPath, filePath), bytes(contents));
      },
      delete(filePath) {
        changes.set(normalizedRelative(lock.trackerPath, filePath), undefined);
      },
    };
    const result = await prepare(context);
    await commit(lock, changes, options.onPhase, options.beforeIo);
    return result;
  });
}

/** Acquire, recover, then execute a serialized read (or external coordinated action). */
export async function withRecoveredTracker<T>(
  trackerPath: string,
  operation: string,
  fn: (lock: TrackerLock) => Promise<T>,
  options: Omit<TransactionOptions, "operation"> = {},
): Promise<T> {
  return withTrackerLock(trackerPath, { ...options, operation }, async (lock) => {
    await recoverTransaction(lock);
    return fn(lock);
  });
}
