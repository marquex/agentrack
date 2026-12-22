/** Playwright E2E fixture helpers. All writes are confined to one owned temp root. */
import { Tracker } from "agentrack";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

const OWNERSHIP_MARKER = ".agentrack-e2e-owned";
const TEMP_PREFIX = "agentrack-webapp-e2e-";
const TRACKER_DIRNAME = ".agentrack";

/** Resolve a unique run directory outside the repository. */
export function createE2EDataDir(runId = randomUUID()): string {
  const dir = join(tmpdir(), `${TEMP_PREFIX}${runId}`);
  process.env.E2E_RUN_ID = runId;
  process.env.E2E_DATA_DIR = dir;
  return dir;
}

/** Shared by Playwright config, global setup, and API helpers. */
export function getE2EDataDir(): string {
  const dir = process.env.E2E_DATA_DIR;
  if (!dir || !isAbsolute(dir)) throw new Error("E2E_DATA_DIR must be an absolute run-specific temp directory");
  return resolve(dir);
}

function trackerDir(dir = getE2EDataDir()): string {
  return join(dir, TRACKER_DIRNAME);
}

function assertTempRoot(dir: string): void {
  const resolved = resolve(dir);
  const tempRoot = resolve(tmpdir()) + sep;
  if (!resolved.startsWith(tempRoot) || !resolved.slice(tempRoot.length).startsWith(TEMP_PREFIX)) {
    throw new Error(`Refusing E2E fixture operation outside owned temp root: ${resolved}`);
  }
}

function assertOwnedFixture(dir = getE2EDataDir()): void {
  assertTempRoot(dir);
  const rootStat = lstatSync(dir);
  const marker = join(dir, OWNERSHIP_MARKER);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !existsSync(marker)) {
    throw new Error(`Refusing E2E fixture operation without a real ownership-marked root: ${dir}`);
  }
  const markerStat = lstatSync(marker);
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) {
    throw new Error(`Refusing E2E fixture operation with an invalid ownership marker: ${marker}`);
  }
}

const EMPTY_INDEX = { open: [], closed: [], childrenOf: {} };
const EMPTY_DEPENDENCIES = { blockedBy: {}, blocks: {} };
const EMPTY_USERS = { users: [] };
const EMPTY_CONFIG = { auth: { mode: "open", defaultUser: "anonymous" } };

/** Create a plain v1 tracker under <temp-root>/.agentrack, without Git or network. */
export function initializeE2EFixture(): void {
  const root = getE2EDataDir();
  assertTempRoot(root);
  mkdirSync(root, { recursive: false });
  writeFileSync(join(root, OWNERSHIP_MARKER), `${randomUUID()}\n`, { flag: "wx" });
  mkdirSync(trackerDir(root), { recursive: false });
  mkdirSync(join(trackerDir(root), "issues"), { recursive: false });
  writeFileSync(join(trackerDir(root), ".agentrack-format.json"), '{\n  "formatVersion": 1\n}\n', { flag: "wx" });
  writeFileSync(join(trackerDir(root), "index.json"), JSON.stringify(EMPTY_INDEX, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(trackerDir(root), "dependencies.json"), JSON.stringify(EMPTY_DEPENDENCIES, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(trackerDir(root), "users.json"), JSON.stringify(EMPTY_USERS, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(trackerDir(root), "config.json"), JSON.stringify(EMPTY_CONFIG, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(trackerDir(root), "mentions.json"), "{}\n", { flag: "wx" });
}

/** Verify resolution and create/list behavior through the real library API. */
export async function verifyE2EFixtureFunctionality(): Promise<void> {
  assertSafeTrackerTree();
  const tracker = new Tracker(getE2EDataDir());
  const issue = await tracker.create({ title: "E2E fixture isolation smoke test" });
  const listed = await tracker.list();
  if (!listed.some((item) => item.id === issue.id)) {
    throw new Error("E2E fixture smoke test: Tracker.create issue was not returned by Tracker.list().");
  }
}

function assertSafeTrackerTree(): void {
  const root = getE2EDataDir();
  assertOwnedFixture(root);
  const data = trackerDir(root);
  const trackerStat = lstatSync(data);
  if (!trackerStat.isDirectory() || trackerStat.isSymbolicLink()) {
    throw new Error(`Refusing operation on missing or symlinked E2E tracker directory: ${data}`);
  }
  const issues = join(data, "issues");
  const issuesStat = lstatSync(issues);
  if (!issuesStat.isDirectory() || issuesStat.isSymbolicLink()) {
    throw new Error(`Refusing operation on missing or symlinked E2E issues directory: ${issues}`);
  }
}

/** Reset only data inside this run's marked, non-symlink tracker fixture. */
export function resetWorktreeData(): void {
  assertSafeTrackerTree();
  const data = trackerDir();
  const issuesDir = join(data, "issues");
  for (const entry of readdirSync(issuesDir, { withFileTypes: true })) {
    const path = join(issuesDir, entry.name);
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Unexpected entry in E2E issues dir: ${path}`);
    unlinkSync(path);
  }
  const files: Record<string, unknown> = {
    ".agentrack-format.json": { formatVersion: 1 },
    "index.json": EMPTY_INDEX,
    "dependencies.json": EMPTY_DEPENDENCIES,
    "users.json": EMPTY_USERS,
    "config.json": EMPTY_CONFIG,
    "mentions.json": {},
  };
  for (const [name, value] of Object.entries(files)) {
    const path = join(data, name);
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`Refusing to overwrite symlink: ${path}`);
    writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
  }
}

/** Remove this run's fixture only; refuse path traversal or unmarked directories. */
export function cleanupE2EFixture(): void {
  const dir = getE2EDataDir();
  assertOwnedFixture(dir);
  assertSafeTrackerTree();
  rmSync(dir, { recursive: true, force: false });
}

export const E2E_SEED_TAG = "e2e-seed";
export const E2E_BACKEND_URL = process.env.E2E_BACKEND_URL ?? "http://localhost:5001";

/** Best-effort cleanup of tagged issues within the run's isolated backend. */
export async function cleanupE2ESeeds(): Promise<void> {
  try {
    const res = await fetch(`${E2E_BACKEND_URL}/api/issues?tags=${encodeURIComponent(E2E_SEED_TAG)}`);
    if (!res.ok) return;
    const seeds = (await res.json()) as Array<{ id: string }>;
    for (const seed of seeds) {
      try { await fetch(`${E2E_BACKEND_URL}/api/issues/${seed.id}`, { method: "DELETE" }); } catch { /* best effort */ }
    }
  } catch { /* backend may be down */ }
}
