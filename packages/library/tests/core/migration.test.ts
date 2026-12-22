import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  applyMigration,
  dryRunMigration,
  type MigrationFailureDiagnostic,
} from "../../src/core/migration";
import { AgentrackError } from "../../src/core/errors";
import { acquireTrackerLock, localTransactionDirectory } from "../../src/core/transaction";

const creation = (title: string, parentId: string | null = null) => [
  { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "alice" },
  {
    type: "update",
    timestamp: "2025-01-01T00:00:01.000Z",
    author: "bob",
    content: {
      title,
      parentId,
      status: "in-progress",
      assignee: null,
      tags: ["kept"],
      priority: 2,
    },
  },
  {
    type: "comment",
    timestamp: "2025-01-01T00:00:02.000Z",
    author: "alice",
    content: { id: "comment1", content: "keep this exact event" },
  },
];

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "agentrack-migration-"));
  const tracker = join(base, ".agentrack");
  await mkdir(join(tracker, "issues"), { recursive: true });
  const rootEvents = creation("root");
  const childEvents = creation("child", "root");
  await writeFile(
    join(tracker, "config.json"),
    JSON.stringify({ auth: { mode: "open", defaultUser: "anonymous" } }),
  );
  await writeFile(join(tracker, "issues/root.json"), JSON.stringify(rootEvents, null, 2));
  await writeFile(join(tracker, "issues/child.json"), JSON.stringify(childEvents, null, 2));
  const entry = (id: string, title: string, parentId: string | null) => ({
    id,
    title,
    path: `issues/${id}.json`,
    status: "in-progress",
    assignee: null,
    parentId,
    tags: ["kept"],
    priority: 2 as const,
  });
  await writeFile(
    join(tracker, "index.json"),
    JSON.stringify({
      open: [entry("child", "child", "root"), entry("root", "root", null)],
      closed: [],
      childrenOf: { root: ["child"] },
    }),
  );
  const edge = { blockerId: "root", blockedId: "child", status: "resolved" };
  await writeFile(
    join(tracker, "dependencies.json"),
    JSON.stringify({ blockedBy: { child: [edge] }, blocks: { root: [edge] } }),
  );
  await writeFile(
    join(tracker, "users.json"),
    JSON.stringify({
      users: [{ name: "alice", token: "tk_example", registeredAt: "2025-01-01T00:00:00.000Z" }],
    }),
  );
  await writeFile(
    join(tracker, "mentions.json"),
    JSON.stringify({ retained: { issueId: "root", commentId: "comment1" } }),
  );
  await mkdir(join(tracker, "custom"));
  await writeFile(join(tracker, "custom/opaque.json"), '{"unknown":"retain exactly"}\n');
  return { base, tracker, rootEvents, childEvents };
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}
async function snapshotTree(root: string, rel = ""): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    if (!rel && entry.name === ".git") continue;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      for (const [path, bytes] of await snapshotTree(root, child)) result.set(path, bytes);
    } else {
      result.set(child, await readFile(join(root, child)));
    }
  }
  return result;
}
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function installInterruptedCommittedMigration(tracker: string): Promise<void> {
  const lock = await acquireTrackerLock(tracker, { operation: "test-interrupted-migration-commit" });
  const journal = join(localTransactionDirectory(lock.trackerPath), "transaction");
  const encode = (bytes: Buffer) => ({
    exists: true,
    sha256: digest(bytes),
    base64: bytes.toString("base64"),
  });
  const absent = { exists: false } as const;
  const files: Record<
    string,
    { old: ReturnType<typeof encode> | typeof absent; next: ReturnType<typeof encode> | typeof absent }
  > = {};
  const targets = [
    ["issues/root.json", creation("root")],
    ["issues/child.json", creation("child", "root")],
  ] as const;
  try {
    await mkdir(journal);
    for (const [path, events] of targets) {
      const old = await readFile(join(tracker, path));
      const next = Buffer.from(
        JSON.stringify([
          ...events,
          {
            type: "level-assigned",
            timestamp: "2025-01-02T00:00:00.000Z",
            author: "system",
            content: { level: path.includes("child") ? 1 : 0 },
          },
        ], null, 2),
      );
      files[path] = { old: encode(old), next: encode(next) };
    }
    const nextMarker = Buffer.from('{"formatVersion":1}\n');
    files[".agentrack-format.json"] = { old: absent, next: encode(nextMarker) };
    const id = randomUUID();
    await writeFile(
      join(journal, "manifest.json"),
      JSON.stringify({ version: 1, id, trackerPath: lock.trackerPath, files }),
    );
    await writeFile(join(journal, "COMMIT"), `${id}\n`);
    // Leave the original targets in place: restart must roll the durable decision forward.
  } finally {
    await lock.release();
  }
}

async function installInterruptedUncommittedWrite(tracker: string): Promise<void> {
  const lock = await acquireTrackerLock(tracker, { operation: "test-interrupted-migration" });
  const journal = join(localTransactionDirectory(lock.trackerPath), "transaction");
  const original = await readFile(join(tracker, "config.json"));
  const replacement = Buffer.from('{"auth":{"mode":"strict","defaultUser":"recovered"}}\\n');
  const encode = (bytes: Buffer) => ({
    exists: true,
    sha256: digest(bytes),
    base64: bytes.toString("base64"),
  });
  const id = randomUUID();
  try {
    await mkdir(journal);
    await writeFile(
      join(journal, "manifest.json"),
      JSON.stringify({
        version: 1,
        id,
        trackerPath: lock.trackerPath,
        files: { "config.json": { old: encode(original), next: encode(replacement) } },
      }),
    );
    await writeFile(join(tracker, "config.json"), "partial write\\n");
  } finally {
    await lock.release();
  }
}

describe("standalone migration service", () => {
  test("dry run validates and derives levels without modifying tracker data", async () => {
    const { base, tracker } = await fixture();
    try {
      const before = new Map<string, string>();
      for (const name of [
        "config.json",
        "index.json",
        "dependencies.json",
        "users.json",
        "issues/root.json",
        "issues/child.json",
      ])
        before.set(name, await readFile(join(tracker, name), "utf8"));
      const result = await dryRunMigration(tracker);
      expect(result).toMatchObject({
        valid: true,
        sourceVersion: 0,
        levels: [
          { issueId: "child", level: 1 },
          { issueId: "root", level: 0 },
        ],
        diagnostics: [],
      });
      expect(await readdir(tracker)).not.toContain(".agentrack-format.json");
      for (const [name, contents] of before)
        expect(await readFile(join(tracker, name), "utf8")).toBe(contents);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("apply preserves the complete snapshot and verifies every backup manifest entry", async () => {
    const { base, tracker, rootEvents, childEvents } = await fixture();
    try {
      await writeFile(
        join(tracker, ".agentrack-format.json"),
        JSON.stringify({ formatVersion: 0 }),
      );
      const before = await snapshotTree(tracker);
      const result = await applyMigration(tracker);
      expect(result).toMatchObject({ valid: true, applied: true, sourceVersion: 0 });
      expect(result.backupPath).toBeDefined();
      expect(relative(tracker, result.backupPath!)).toMatch(/^\.\./);
      const backupManifest = await readJson(join(result.backupPath!, "backup-manifest.json"));
      expect(backupManifest.version).toBe(1);
      expect(backupManifest.files).toBeDefined();
      const backupHashes = backupManifest.files as Record<string, string>;
      expect(Object.keys(backupHashes).sort()).toEqual([...before.keys()].sort());
      for (const [path, original] of before) {
        const backupBytes = await readFile(join(result.backupPath!, path));
        expect(backupBytes.equals(original)).toBe(true);
        expect(backupHashes[path]).toBe(digest(original));
      }
      expect(await readJson(join(result.backupPath!, "issues/root.json"))).toEqual(rootEvents);
      expect(await readJson(join(result.backupPath!, "issues/child.json"))).toEqual(childEvents);
      const marker = await readJson(join(tracker, ".agentrack-format.json"));
      expect(marker).toEqual({ formatVersion: 1 });
      const migratedRoot = await readJson(join(tracker, "issues/root.json"));
      const migratedChild = await readJson(join(tracker, "issues/child.json"));
      expect(migratedRoot.slice(0, rootEvents.length)).toEqual(rootEvents);
      expect(migratedChild.slice(0, childEvents.length)).toEqual(childEvents);
      expect(migratedRoot.at(-1)).toMatchObject({
        type: "level-assigned",
        author: "system",
        content: { level: 0 },
      });
      expect(migratedChild.at(-1)).toMatchObject({
        type: "level-assigned",
        author: "system",
        content: { level: 1 },
      });
      const second = await applyMigration(tracker);
      expect(second).toMatchObject({ valid: true, sourceVersion: 1, applied: false });
      expect(second.backupPath).toBeUndefined();
      const after = await snapshotTree(tracker);
      expect(after.size).toBe(before.size);
      for (const [path, contents] of before) {
        if (
          path === "issues/root.json" ||
          path === "issues/child.json" ||
          path === "index.json" ||
          path === ".agentrack-format.json"
        )
          continue;
        expect(after.get(path)?.equals(contents)).toBe(true);
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("aborts malformed relationship mirrors without changing tracker files", async () => {
    const { base, tracker } = await fixture();
    try {
      await writeFile(
        join(tracker, "dependencies.json"),
        JSON.stringify({
          blockedBy: {},
          blocks: { root: [{ blockerId: "root", blockedId: "child", status: "active" }] },
        }),
      );
      const before = await snapshotTree(tracker);
      const dryRunError = await dryRunMigration(tracker);
      const applyError = await applyMigration(tracker);
      expect(dryRunError).toBeInstanceOf(AgentrackError);
      expect(dryRunError).toMatchObject({ result: "INVALID_STATE", exitCode: 15 });
      expect(applyError).toMatchObject({ result: "INVALID_STATE", exitCode: 15 });
      expect((dryRunError as AgentrackError).message).toContain("dependencies.json");
      expect((dryRunError as AgentrackError).message).toContain("root");
      expect((dryRunError as AgentrackError).message).toContain("child");
      expect((dryRunError as AgentrackError).message).not.toContain("tk_example");
      const diagnostics = (
        dryRunError as AgentrackError & { diagnostics: MigrationFailureDiagnostic[] }
      ).diagnostics;
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "MALFORMED_DEPENDENCY_REFERENCE",
          path: "dependencies.json",
          issueId: "root",
          referenceId: "child",
        }),
      ]);
      expect(
        (applyError as AgentrackError & { diagnostics: MigrationFailureDiagnostic[] }).diagnostics,
      ).toEqual(diagnostics);
      const after = await snapshotTree(tracker);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [path, contents] of before) expect(after.get(path)?.equals(contents)).toBe(true);
      expect(await readdir(tracker)).not.toContain(".agentrack-format.json");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("returns INVALID_STATE for malformed JSON with file context and no raw payload", async () => {
    const { base, tracker } = await fixture();
    try {
      const secretLikePayload = '{"token":"private-token","broken":';
      await writeFile(join(tracker, "dependencies.json"), secretLikePayload);
      const result = await dryRunMigration(tracker);
      expect(result).toBeInstanceOf(AgentrackError);
      expect(result).toMatchObject({ result: "INVALID_STATE", exitCode: 15 });
      expect((result as AgentrackError).message).toContain("dependencies.json");
      expect((result as AgentrackError).message).not.toContain("private-token");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("returns sanitized IO_ERROR for filesystem failures without exposing a path", async () => {
    const base = await mkdtemp(join(tmpdir(), "agentrack-migration-io-"));
    const missingTracker = join(base, "private-missing-path");
    try {
      const result = await dryRunMigration(missingTracker);
      expect(result).toBeInstanceOf(AgentrackError);
      expect(result).toMatchObject({ result: "IO_ERROR", exitCode: 1 });
      expect((result as AgentrackError).message).not.toContain(missingTracker);
      expect((result as AgentrackError).message).toContain("could not read or write tracker data");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("reports active dependency cycles even when relationship maps mirror correctly", async () => {
    const { base, tracker } = await fixture();
    try {
      const self = { blockerId: "root", blockedId: "root", status: "active" };
      await writeFile(
        join(tracker, "dependencies.json"),
        JSON.stringify({ blockedBy: { root: [self] }, blocks: { root: [self] } }),
      );
      const result = await dryRunMigration(tracker);
      expect(result).toMatchObject({ result: "INVALID_STATE", exitCode: 15 });
      expect((result as AgentrackError).message).toContain("ACTIVE_DEPENDENCY_CYCLE");
      expect((result as AgentrackError).message).toContain("dependencies.json");
      expect((result as AgentrackError).message).toContain("root");
      expect(await readdir(tracker)).not.toContain(".agentrack-format.json");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("aborts invalid parent graph and leaves data unchanged", async () => {
    const { base, tracker } = await fixture();
    try {
      const events = creation("root", "missing");
      await writeFile(join(tracker, "issues/root.json"), JSON.stringify(events));
      const index = await readJson(join(tracker, "index.json"));
      const indexEntries = index.open as Array<Record<string, unknown>>;
      const rootEntry = indexEntries.find((entry) => entry.id === "root");
      expect(rootEntry).toBeDefined();
      rootEntry!.parentId = "missing";
      index.childrenOf = { missing: ["root"], root: ["child"] };
      await writeFile(join(tracker, "index.json"), JSON.stringify(index));
      const result = await applyMigration(tracker);
      expect(result).toMatchObject({ result: "INVALID_STATE", exitCode: 15 });
      expect((result as AgentrackError).message).toContain("MISSING_PARENT");
      expect((result as AgentrackError).message).toContain("issues/root.json");
      expect(await readdir(tracker)).not.toContain(".agentrack-format.json");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("rejects malformed format version 0 and version 1 records", async () => {
    const { base, tracker } = await fixture();
    try {
      await writeFile(
        join(tracker, ".agentrack-format.json"),
        JSON.stringify({ formatVersion: 0, extra: true }),
      );
      expect(await dryRunMigration(tracker)).toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
      });
      await writeFile(
        join(tracker, ".agentrack-format.json"),
        JSON.stringify({ formatVersion: 0 }),
      );
      const applied = await applyMigration(tracker);
      expect(applied.applied).toBe(true);
      const root = await readJson(join(tracker, "issues/root.json"));
      await writeFile(join(tracker, "issues/root.json"), JSON.stringify(root.slice(0, -1)));
      const before = await snapshotTree(tracker);
      expect(await dryRunMigration(tracker)).toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
      });
      const after = await snapshotTree(tracker);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [path, contents] of before) expect(after.get(path)?.equals(contents)).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("rolls a committed migration journal forward after restart before validation", async () => {
    const { base, tracker } = await fixture();
    try {
      await installInterruptedCommittedMigration(tracker);
      const result = await dryRunMigration(tracker);
      expect(result).toMatchObject({ valid: true, sourceVersion: 1 });
      expect(await readJson(join(tracker, ".agentrack-format.json"))).toEqual({ formatVersion: 1 });
      for (const [id, level] of [["root", 0], ["child", 1]] as const) {
        const events = await readJson(join(tracker, `issues/${id}.json`));
        expect(events.at(-1)).toMatchObject({ type: "level-assigned", content: { level } });
      }
      const journal = join(localTransactionDirectory(await realpath(tracker)), "transaction");
      await expect(readFile(join(journal, "manifest.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("refuses an unsafe backup symlink without changing tracker or outside files", async () => {
    const { base, tracker } = await fixture();
    const external = join(base, "external-backup-target");
    try {
      await mkdir(external);
      const local = localTransactionDirectory(await realpath(tracker));
      await mkdir(local, { recursive: true });
      await symlink(external, join(local, "backup"));
      const before = await snapshotTree(tracker);
      const result = await applyMigration(tracker);
      expect(result).toMatchObject({ result: "INVALID_STATE", exitCode: 15 });
      const after = await snapshotTree(tracker);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [path, contents] of before) expect(after.get(path)?.equals(contents)).toBe(true);
      expect(await readdir(external)).toEqual([]);
      expect(await readdir(tracker)).not.toContain(".agentrack-format.json");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("recovers an interrupted uncommitted journal after restart before migration snapshot", async () => {
    const { base, tracker } = await fixture();
    try {
      const originalConfig = await readFile(join(tracker, "config.json"));
      await installInterruptedUncommittedWrite(tracker);
      expect(await readFile(join(tracker, "config.json"), "utf8")).toBe("partial write\\n");
      const result = await dryRunMigration(tracker);
      expect(result.valid).toBe(true);
      expect(await readFile(join(tracker, "config.json"))).toEqual(originalConfig);
      expect(await readdir(tracker)).not.toContain(".agentrack-format.json");
      const transactionJournal = join(
        localTransactionDirectory(await realpath(tracker)),
        "transaction",
      );
      await expect(readFile(join(transactionJournal, "manifest.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("explicit migration reclassifies legacy index buckets using level-specific categories", async () => {
    const { base, tracker } = await fixture();
    try {
      await writeFile(
        join(tracker, "config.json"),
        JSON.stringify({
          auth: { mode: "open", defaultUser: "anonymous" },
          nestingLevels: ["initiative", "task"],
          levelStatuses: [
            { pending: ["idea"], ready: ["in-progress"], closed: ["closed"] },
            { pending: ["draft"], ready: ["todo"], closed: ["in-progress"] },
          ],
        }),
      );
      const result = await applyMigration(tracker);
      expect(result.applied).toBe(true);
      const index = await readJson(join(tracker, "index.json"));
      expect((index.open as Array<Record<string, unknown>>).map((entry) => entry.id)).toEqual([
        "root",
      ]);
      expect((index.closed as Array<Record<string, unknown>>).map((entry) => entry.id)).toEqual([
        "child",
      ]);
      expect((await readJson(join(tracker, "issues/root.json"))).length).toBe(4);
      expect((await readJson(join(tracker, "issues/child.json"))).length).toBe(4);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("rejects a non-string update reason without changing tracker files", async () => {
    const { base, tracker } = await fixture();
    try {
      const events = await readJson(join(tracker, "issues/root.json"));
      const malformed = events as unknown as Array<Record<string, unknown>>;
      const update = malformed.find((event) => event.type === "update")!;
      (update.content as Record<string, unknown>).reason = 42;
      await writeFile(join(tracker, "issues/root.json"), JSON.stringify(malformed));
      const before = await snapshotTree(tracker);
      expect(await dryRunMigration(tracker)).toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
      });
      const after = await snapshotTree(tracker);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [path, contents] of before) expect(after.get(path)?.equals(contents)).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("rejects malformed configuration and unsupported marker versions", async () => {
    const { base, tracker } = await fixture();
    try {
      await writeFile(
        join(tracker, "config.json"),
        JSON.stringify({ auth: { mode: "open", defaultUser: "anonymous" }, nestingLevels: [] }),
      );
      expect(await dryRunMigration(tracker)).toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
      });
      await writeFile(
        join(tracker, "config.json"),
        JSON.stringify({ auth: { mode: "open", defaultUser: "anonymous" } }),
      );
      await writeFile(
        join(tracker, ".agentrack-format.json"),
        JSON.stringify({ formatVersion: 99 }),
      );
      expect(await dryRunMigration(tracker)).toMatchObject({
        result: "INVALID_STATE",
        exitCode: 15,
      });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
