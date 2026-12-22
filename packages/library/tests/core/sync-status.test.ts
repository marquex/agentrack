import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyncStatusStore, recordSyncStatusLocked } from "../../src/core/sync-status.js";
import { AgentrackError } from "../../src/core/errors.js";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "agentrack-sync-status-"));
  roots.push(root);
  const worktree = join(root, "tracker-worktree");
  await mkdir(worktree);
  return { root, worktree };
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("SyncStatusStore", () => {
  test("starts unknown and keeps pull/push outcomes and last success distinct", async () => {
    const { worktree } = await fixture();
    const store = new SyncStatusStore(worktree, "_agentrack");
    expect(await store.read()).toEqual({ remote: "unknown", pull: {}, push: {}, freshness: "unknown" });

    const pulled = await store.recordPull({ outcome: "success", remote: "configured", localCommit: "abcd1234", remoteCommit: "ef012345" });
    expect(pulled.pull.lastSuccess?.outcome).toBe("success");
    expect(pulled.pull.lastSuccess?.recordedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(pulled.freshness).toBe("unknown");

    const failed = await store.recordPull({ outcome: "failure" });
    expect(failed.pull.lastAttempt?.outcome).toBe("failure");
    expect(failed.pull.lastSuccess).toEqual(pulled.pull.lastSuccess);
    expect(failed.remote).toBe("configured");

    const pushed = await store.recordPush({ outcome: "success", remote: "configured", remoteCommit: "1234abcd" });
    expect(pushed.push.lastSuccess?.remoteCommit).toBe("1234abcd");
    expect((await store.read()).push.lastSuccess).toEqual(pushed.push.lastSuccess);
  });

  test("records no-remote separately and isolates branch observations", async () => {
    const { worktree } = await fixture();
    const mainBranch = new SyncStatusStore(worktree, "_agentrack");
    const otherBranch = new SyncStatusStore(worktree, "_agentrack-test");
    const state = await mainBranch.recordPush({ outcome: "failure", remote: "not-configured" });
    expect(state.remote).toBe("not-configured");
    expect((await otherBranch.read()).remote).toBe("unknown");
    expect((await otherBranch.read()).push.lastAttempt).toBeUndefined();
  });

  test("serializes concurrent observations via the common tracker lock", async () => {
    const { worktree } = await fixture();
    const store = new SyncStatusStore(worktree, "_agentrack");
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.recordPush({
      outcome: i === 11 ? "failure" : "success", remote: "configured", localCommit: `abcd${String(i).padStart(4, "0")}`,
    })));
    const result = await store.read();
    expect(["success", "failure"]).toContain(result.push.lastAttempt?.outcome);
    expect(result.push.lastSuccess?.outcome).toBe("success");
  });

  test("fails closed and preserves malformed observation bytes", async () => {
    const { worktree } = await fixture();
    const store = new SyncStatusStore(worktree, "_agentrack");
    const canonical = await realpath(worktree);
    const lockDirectory = join((await import("../../src/core/transaction.js")).localTransactionDirectory(canonical), "sync-status");
    await mkdir(lockDirectory, { recursive: true });
    const crypto = await import("node:crypto");
    const path = join(lockDirectory, `${crypto.createHash("sha256").update("_agentrack").digest("hex")}.json`);
    const invalidRecords = [
      '{"version":1,"remote":"unknown","freshness":"unknown","pull":{"lastAttempt":{"outcome":"success","recordedAt":"yesterday"}},"push":{}}',
      '{"version":1,"remote":"unknown","freshness":"unknown","pull":{"lastAttempt":{"outcome":"failure","recordedAt":"2025-01-02T00:00:00.000Z"},"lastSuccess":{"outcome":"failure","recordedAt":"2025-01-01T00:00:00.000Z"}},"push":{}}',
      '{"version":1,"remote":"unknown","freshness":"unknown","pull":{"lastAttempt":{"outcome":"failure","recordedAt":"2025-01-01T00:00:00.000Z"},"lastSuccess":{"outcome":"success","recordedAt":"2025-01-02T00:00:00.000Z"}},"push":{}}',
    ];
    for (const bad of invalidRecords) {
      await Bun.write(path, bad);
      const result = await store.read();
      expect(result).toBeInstanceOf(AgentrackError);
      if (!(result instanceof AgentrackError)) throw new Error("Expected returned AgentrackError");
      expect(result.result).toBe("INTERNAL_ERROR");
      expect(result.message).toBe("An unexpected error occurred.");
      expect(await readFile(path, "utf8")).toBe(bad);
    }
  });

  test("keeps out-of-order observations from replacing newer evidence", async () => {
    const { worktree } = await fixture();
    const store = new SyncStatusStore(worktree, "_agentrack");
    await store.recordPull({ outcome: "failure", remote: "not-configured", observedAt: "2025-01-02T00:00:00.000Z" });
    const state = await store.recordPull({ outcome: "success", remote: "configured", observedAt: "2025-01-01T00:00:00.000Z", remoteCommit: "abcd1234" });
    expect(state.pull.lastAttempt?.outcome).toBe("failure");
    expect(state.pull.lastAttempt?.recordedAt).toBe("2025-01-02T00:00:00.000Z");
    expect(state.pull.lastSuccess?.recordedAt).toBe("2025-01-01T00:00:00.000Z");
    expect(state.remote).toBe("not-configured");
  });

  test("records sync evidence synchronously under an already-held lock without nesting", async () => {
    const { worktree } = await fixture();
    const canonical = await realpath(worktree);
    const store = new SyncStatusStore(worktree, "_agentrack");
    const lock = { trackerPath: canonical } as const;
    recordSyncStatusLocked(lock, "_agentrack", "push", {
      outcome: "success", remote: "configured", localCommit: "abcd1234", observedAt: "2025-01-01T00:00:00.000Z",
    });
    recordSyncStatusLocked(lock, "_agentrack", "push", {
      outcome: "failure", remote: "configured", localCommit: "ef012345", observedAt: "2025-01-02T00:00:00.000Z",
    });
    const status = await store.read();
    expect(status.push.lastAttempt?.outcome).toBe("failure");
    expect(status.push.lastSuccess?.localCommit).toBe("abcd1234");
    expect(status.freshness).toBe("unknown");
  });

  test("uses serialized write order to retain a later attempt with the same timestamp", async () => {
    const { worktree } = await fixture();
    const store = new SyncStatusStore(worktree, "_agentrack");
    const observedAt = "2025-01-03T00:00:00.000Z";
    await store.recordPush({ outcome: "failure", observedAt, localCommit: "abcd1234" });
    const later = await store.recordPush({ outcome: "success", observedAt, localCommit: "ef012345" });
    expect(later.push.lastAttempt?.outcome).toBe("success");
    expect(later.push.lastAttempt?.localCommit).toBe("ef012345");
    expect(later.push.lastSuccess?.localCommit).toBe("ef012345");
  });

  test("rejects unsafe commit evidence without persisting it", async () => {
    const { worktree } = await fixture();
    const store = new SyncStatusStore(worktree, "_agentrack");
    const result = await store.recordPush({ outcome: "success", remoteCommit: "https://user:secret@example.com" });
    expect(result).toBeInstanceOf(AgentrackError);
    if (!(result instanceof AgentrackError)) throw new Error("Expected returned AgentrackError");
    expect(result.result).toBe("INTERNAL_ERROR");
    expect(result.message).toBe("An unexpected error occurred.");
    const status = await store.read();
    expect(status).not.toBeInstanceOf(AgentrackError);
    if (status instanceof AgentrackError) throw status;
    expect(status.push.lastAttempt).toBeUndefined();
  });
});
