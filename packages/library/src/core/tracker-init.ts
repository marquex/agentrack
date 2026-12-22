import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { localTransactionDirectory, type LockOwner } from "./transaction-lock";

export type PlainTrackerInitResult =
  | { result: "created"; path: string }
  | { result: "already-initialized"; path: string }
  | { result: "incomplete"; path: string; missing: string[]; invalid: string[] };

export interface PlainTrackerInitOptions {
  /** Lock wait bound; stale locks are never removed automatically. */
  timeoutMs?: number;
  retryMs?: number;
}

const requiredFiles = ["config.json", "index.json", "dependencies.json", "users.json", "mentions.json"];

/**
 * Inspect or initialize a plain tracker directory, without Git/worktree behavior.
 * `path` is the tracker directory itself. A cooperating initializer holds the
 * canonical prospective tracker lock while staging and publishing. The final
 * POSIX rename is atomic, but an external non-cooperating process can race the
 * existence check and rename; POSIX may replace an empty destination directory.
 * This limitation is deliberate and is not an absolute no-overwrite guarantee.
 */
export async function initializePlainTracker(
  path: string,
  options: PlainTrackerInitOptions = {},
): Promise<PlainTrackerInitResult> {
  const requested = resolve(path);
  await mkdir(dirname(requested), { recursive: true });
  const parent = await realpath(dirname(requested));
  const target = join(parent, basename(requested));
  const canonical = target;
  const location = localTransactionDirectory(canonical);
  await ensureLocalDirectory(location, canonical);

  const lockPath = join(location, "lock");
  const token = randomUUID();
  const startedAt = processStartIdentity();
  const owner: LockOwner = {
    operation: "initialize",
    trackerPath: canonical,
    hostname: hostname(),
    pid: process.pid,
    ...(startedAt === undefined ? {} : { processStartedAt: startedAt }),
    acquiredAt: new Date().toISOString(),
    token,
  };
  const lock = await acquireInitLock(lockPath, location, owner, options);
  try {
    const existing = await inspectExisting(target);
    if (existing) return existing;

    const stage = join(parent, `.${basename(target)}.init-${randomUUID()}`);
    await mkdir(stage, { mode: 0o700 });
    await mkdir(join(stage, "issues"), { mode: 0o700 });
    const contents: Record<string, unknown> = {
      "config.json": { auth: { mode: "open", defaultUser: "anonymous" } },
      ".agentrack-format.json": { formatVersion: 1 },
      "index.json": { open: [], closed: [], childrenOf: {} },
      "dependencies.json": { blockedBy: {}, blocks: {} },
      "users.json": { users: [] },
      "mentions.json": {},
    };
    for (const [name, value] of Object.entries(contents)) {
      const handle = await open(join(stage, name), "wx", 0o600);
      try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync(); }
      finally { await handle.close(); }
    }
    await syncDir(join(stage, "issues"));
    await syncDir(stage);
    await syncDir(parent);
    await rename(stage, target);
    await syncDir(parent);
    const published = await inspectExisting(target);
    if (published?.result !== "already-initialized") {
      throw new Error(`Tracker initialization published an invalid directory at ${target}; preserve it for recovery.`);
    }
    return { result: "created", path: target };
  } finally {
    // Never delete staging/recovery artifacts during generic cleanup. If a later
    // implementation stages before failing, preserve evidence for inspection.
    await lock.release();
  }
}

async function inspectExisting(path: string): Promise<PlainTrackerInitResult | undefined> {
  let info;
  try { info = await lstat(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    return { result: "incomplete", path, missing: [], invalid: ["tracker path is not a real directory"] };
  }
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const name of requiredFiles) {
    try {
      const data = await readFile(join(path, name), "utf8");
      if (!validJsonShape(name, JSON.parse(data))) invalid.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") missing.push(name);
      else invalid.push(name);
    }
  }
  try {
    const issues = await lstat(join(path, "issues"));
    if (!issues.isDirectory() || issues.isSymbolicLink()) invalid.push("issues/");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") missing.push("issues/");
    else invalid.push("issues/");
  }
  return missing.length || invalid.length
    ? { result: "incomplete", path, missing, invalid }
    : { result: "already-initialized", path };
}

function validJsonShape(name: string, value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  switch (name) {
    case "config.json": {
      const auth = record["auth"];
      return !!auth && typeof auth === "object" && !Array.isArray(auth) &&
        typeof (auth as Record<string, unknown>)["mode"] === "string" &&
        typeof (auth as Record<string, unknown>)["defaultUser"] === "string";
    }
    case "index.json":
      return Array.isArray(record["open"]) && Array.isArray(record["closed"]) && !!record["childrenOf"] && typeof record["childrenOf"] === "object" && !Array.isArray(record["childrenOf"]);
    case "dependencies.json":
      return !!record["blockedBy"] && typeof record["blockedBy"] === "object" && !Array.isArray(record["blockedBy"]) && !!record["blocks"] && typeof record["blocks"] === "object" && !Array.isArray(record["blocks"]);
    case "users.json": return Array.isArray(record["users"]);
    case ".agentrack-format.json": return record["formatVersion"] === 1;
    case "mentions.json": return true;
    default: return false;
  }
}

async function ensureLocalDirectory(location: string, canonical: string): Promise<void> {
  try { await mkdir(location, { mode: 0o700 }); await syncDir(dirname(location)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(location);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Tracker lock/journal path must be a real directory, not a symlink");
  const real = await realpath(location);
  const rel = relative(canonical, real);
  if (real !== resolve(location) || rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep))) {
    throw new Error("Tracker lock/journal directory must resolve outside the tracked worktree");
  }
  if ((await stat(location)).dev !== (await stat(dirname(canonical))).dev) throw new Error("Tracker lock/journal directory is not on the same filesystem as the tracker");
}

async function acquireInitLock(lockPath: string, location: string, owner: LockOwner, options: PlainTrackerInitOptions) {
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  while (true) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      await syncDir(location);
      const handle = await open(join(lockPath, "owner.json"), "wx", 0o600);
      try { await handle.writeFile(`${JSON.stringify(owner)}\n`); await handle.sync(); } finally { await handle.close(); }
      await syncDir(lockPath);
      return { async release() {
        let actual: LockOwner | undefined;
        try { actual = JSON.parse(await readFile(join(lockPath, "owner.json"), "utf8")) as LockOwner; } catch { /* retain evidence */ }
        if (actual?.token !== owner.token) throw new Error(`Initialization lock ownership changed; preserving evidence at ${lockPath}`);
        await rm(lockPath, { recursive: true });
        await syncDir(location);
      } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let existing: LockOwner | undefined;
      try { existing = JSON.parse(await readFile(join(lockPath, "owner.json"), "utf8")) as LockOwner; } catch { /* lock may be publishing */ }
      if (Date.now() >= deadline) {
        const detail = existing ? `${existing.operation} pid ${existing.pid} on ${existing.hostname}, acquired ${existing.acquiredAt}` : "owner metadata unavailable";
        throw new Error(`Timed out waiting for tracker initialization lock (${detail}). Stop cooperating processes, preserve local artifacts, and inspect/recover before manual lock removal.`);
      }
      await new Promise((r) => setTimeout(r, options.retryMs ?? 25));
    }
  }
}

function processStartIdentity(): number | undefined {
  try {
    const value = readFileSync(`/proc/${process.pid}/stat`, "utf8");
    const fields = value.slice(value.lastIndexOf(")") + 2).split(" ");
    const ticks = Number(fields[19]);
    return Number.isFinite(ticks) ? ticks : undefined;
  } catch { return undefined; }
}

async function syncDir(path: string): Promise<void> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY); await handle.sync(); }
  catch (error) {
    if (!new Set(["EINVAL", "ENOTSUP", "EISDIR"]).has((error as NodeJS.ErrnoException).code ?? "")) throw error;
  } finally { await handle?.close(); }
}
