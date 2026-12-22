import { createHash, randomUUID } from "node:crypto";
import { TransactionRecoveryError } from "./errors.js";
import { constants } from "node:fs";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
export interface SyncRecoveryLock {
  readonly trackerPath: string;
  readonly directory: string;
}

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
function fsyncDirectory(path: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY);
    fsyncSync(fd);
  } catch (error) {
    if (!new Set(["EINVAL", "ENOTSUP", "EISDIR"]).has((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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
  )
    throw new Error(`Missing or malformed integrity data for ${label}`);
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
function assertNoSymlinkParents(root: string, target: string): void {
  let current = root;
  for (const part of relative(root, target).split(sep)) {
    current = join(current, part);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink())
        throw new Error(`Refusing symlink in transaction path: ${current}`);
      if (current !== target && !info.isDirectory())
        throw new Error(`Non-directory parent in transaction path: ${current}`);
      if (current === target && !info.isFile())
        throw new Error(`Transaction target is not a regular file: ${current}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
function readTarget(root: string, relativePath: string): Buffer | undefined {
  const target = safeTarget(root, relativePath);
  assertNoSymlinkParents(root, target);
  try {
    return readFileSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
function ensureDurableParents(root: string, parent: string): void {
  const rel = relative(root, parent);
  let current = root;
  if (!rel) return;
  for (const component of rel.split(sep)) {
    const next = join(current, component);
    try {
      mkdirSync(next, { mode: 0o700 });
      fsyncDirectory(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const info = lstatSync(next);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error(`Unsafe transaction directory: ${next}`);
    current = next;
  }
}
function applyFile(root: string, journal: string, relativePath: string, file: VersionedFile): void {
  const target = safeTarget(root, relativePath);
  assertNoSymlinkParents(root, target);
  const data = decode(file, relativePath);
  if (data === undefined) {
    try {
      unlinkSync(target);
      fsyncDirectory(dirname(target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return;
  }
  ensureDurableParents(root, dirname(target));
  const staged = join(journal, `stage-${randomUUID()}`);
  const fd = openSync(staged, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fsyncDirectory(journal);
  renameSync(staged, target);
  fsyncDirectory(dirname(target));
}
function verifyFile(root: string, relativePath: string, expected: VersionedFile): boolean {
  const current = readTarget(root, relativePath);
  return expected.exists
    ? current !== undefined && digest(current) === expected.sha256
    : current === undefined;
}
function parseManifest(journal: string): Manifest {
  const manifest = JSON.parse(readFileSync(join(journal, "manifest.json"), "utf8")) as Manifest;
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
  )
    throw new Error("Unsupported or malformed transaction manifest");
  for (const [path, pair] of Object.entries(manifest.files)) {
    if (
      !pair ||
      typeof pair !== "object" ||
      !Object.hasOwn(pair, "old") ||
      !Object.hasOwn(pair, "next") ||
      Object.keys(pair).some((key) => key !== "old" && key !== "next")
    )
      throw new Error(`Malformed manifest entry for ${path}`);
  }
  return manifest;
}

/** Synchronous equivalent of recoverTransaction; caller must hold the canonical tracker lock. */
export function recoverTransactionSync(lock: SyncRecoveryLock): void {
  const journal = join(lock.directory, "transaction");
  try {
    lstatSync(journal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let transactionId: string | undefined;
  try {
    const localStat = lstatSync(lock.directory);
    if (!localStat.isDirectory() || localStat.isSymbolicLink())
      throw new Error("Lock/journal location is not a regular directory");
    const realLocal = realpathSync(lock.directory);
    const fromTracker = relative(lock.trackerPath, realLocal);
    if (
      realLocal !== resolve(lock.directory) ||
      fromTracker === "" ||
      (fromTracker !== ".." && !fromTracker.startsWith(`..${sep}`) && !isAbsolute(fromTracker))
    )
      throw new Error("Lock/journal location does not resolve outside the tracked worktree");
    const journalStat = lstatSync(journal);
    if (!journalStat.isDirectory() || journalStat.isSymbolicLink())
      throw new Error("Journal is not a regular directory");
    if (statSync(lock.directory).dev !== statSync(lock.trackerPath).dev)
      throw new Error("Transaction journal and tracker are not on the same filesystem");
    try {
      const manifestStat = lstatSync(join(journal, "manifest.json"));
      if (!manifestStat.isFile() || manifestStat.isSymbolicLink())
        throw new Error("Manifest is not a regular file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        try {
          lstatSync(join(journal, "COMMIT"));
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
    const manifest = parseManifest(journal);
    transactionId = manifest.id;
    if (manifest.trackerPath !== lock.trackerPath)
      throw new Error("Journal tracker identity does not match locked tracker");
    let committed = false;
    try {
      const decisionPath = join(journal, "COMMIT");
      const decisionStat = lstatSync(decisionPath);
      if (!decisionStat.isFile() || decisionStat.isSymbolicLink())
        throw new Error("Commit decision is not a regular file");
      if (readFileSync(decisionPath, "utf8") !== `${manifest.id}\n`)
        throw new Error("Commit decision does not match transaction manifest");
      committed = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const normalizedPaths = new Set<string>();
    const plan: Array<{ path: string; expected: VersionedFile; needsApply: boolean }> = [];
    for (const [filePath, pair] of Object.entries(manifest.files)) {
      const normalized = normalizedRelative(lock.trackerPath, filePath);
      if (normalized !== filePath || normalizedPaths.has(normalized))
        throw new Error(`Duplicate or non-canonical journal target: ${filePath}`);
      normalizedPaths.add(normalized);
      const oldData = decode(pair.old, `${filePath} old snapshot`);
      const nextData = decode(pair.next, `${filePath} new snapshot`);
      const expected = committed ? pair.next : pair.old;
      const expectedData = committed ? nextData : oldData;
      const current = readTarget(lock.trackerPath, filePath);
      const matches =
        expectedData === undefined
          ? current === undefined
          : current !== undefined && digest(current) === digest(expectedData);
      plan.push({ path: filePath, expected, needsApply: !matches });
    }
    for (const item of plan)
      if (item.needsApply) applyFile(lock.trackerPath, journal, item.path, item.expected);
    for (const item of plan)
      if (!verifyFile(lock.trackerPath, item.path, item.expected))
        throw new Error(`Recovery verification failed for ${item.path}`);
    rmSync(journal, { recursive: true });
    fsyncDirectory(lock.directory);
  } catch (cause) {
    throw new TransactionRecoveryError(journal, { cause }, transactionId);
  }
}
