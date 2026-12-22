import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as api from "../../src";
import { AgentrackError, Tracker } from "../../src";

describe("C5 public API boundary audit", () => {
  test("operational array reads return AgentrackError for malformed authoritative data", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-c5-array-"));
    try {
      const tracker = new Tracker(root);
      const initialized = await tracker.init();
      expect(initialized).not.toBeInstanceOf(AgentrackError);
      await writeFile(join(root, ".agentrack", "index.json"), "not-json\n");

      const result = await tracker.list();
      expect(result).toBeInstanceOf(AgentrackError);
      if (result instanceof AgentrackError) expect(result.result.length).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("unexpected initialization I/O failures are translated at the public boundary", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-c5-init-"));
    try {
      const blockingFile = join(root, "not-a-directory");
      await writeFile(blockingFile, "x");
      const result = await new Tracker(blockingFile).init();
      expect(result).toBeInstanceOf(AgentrackError);
      if (result instanceof AgentrackError) {
        expect(result.result.length).toBeGreaterThan(0);
        expect(result.exitCode).toBeGreaterThan(0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("barrel exposes operational service groups and omits the removed next method", () => {
    for (const name of [
      "AgentrackError", "Tracker", "dryRunMigration", "applyMigration",
      "initFreshWorktree", "initJoinWorktree", "initWorktree", "pullWorktree", "pushWorktree",
      "resolveTrackerDir", "SyncStatusStore", "withPublicErrors", "withPublicErrorsAsync",
    ]) expect(name in api).toBe(true);
    expect("next" in Tracker.prototype).toBe(false);
  });
});
