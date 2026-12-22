import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncLockDirectory, withSyncLock } from "../../src/core/sync-lock";
import { TransactionRecoveryError } from "../../src/core/errors";

const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentrack-sync-recovery-")));
  roots.push(root);
  const tracker = join(root, "tracker");
  mkdirSync(tracker);
  const directory = syncLockDirectory(realpathSync(tracker));
  mkdirSync(directory);
  return { root, tracker, directory, journal: join(directory, "transaction") };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const snapshot = (data: string) => ({
  exists: true,
  sha256: hash(data),
  base64: Buffer.from(data).toString("base64"),
});
function install(
  f: ReturnType<typeof fixture>,
  files: Record<string, { old: unknown; next: unknown }>,
  committed: boolean,
) {
  mkdirSync(f.journal);
  const id = randomUUID();
  writeFileSync(
    join(f.journal, "manifest.json"),
    JSON.stringify({ version: 1, id, trackerPath: realpathSync(f.tracker), files }),
  );
  if (committed) writeFileSync(join(f.journal, "COMMIT"), `${id}\n`);
}

describe("synchronous transaction recovery", () => {
  test("rolls committed snapshots forward and uncommitted snapshots back", () => {
    for (const committed of [false, true]) {
      const f = fixture();
      install(f, { record: { old: snapshot("old"), next: snapshot("new") } }, committed);
      writeFileSync(join(f.tracker, "record"), "partial");
      withSyncLock(f.tracker, "push", () => {});
      expect(readFileSync(join(f.tracker, "record"), "utf8")).toBe(committed ? "new" : "old");
      expect(() => readFileSync(f.journal)).toThrow();
    }
  });

  test("recovers an empty-file snapshot and stages only inside the journal", () => {
    const f = fixture();
    install(f, { empty: { old: { exists: false }, next: snapshot("") } }, true);
    withSyncLock(f.tracker, "push", () => {});
    expect(readFileSync(join(f.tracker, "empty")).byteLength).toBe(0);
    expect(Array.from(new Bun.Glob("**/*tmp-*").scanSync({ cwd: f.tracker }))).toEqual([]);
  });

  test("prevalidates all snapshots before restoring any target", () => {
    const f = fixture();
    install(
      f,
      {
        a: { old: snapshot("old-a"), next: snapshot("new-a") },
        z: { old: snapshot("old-z"), next: { ...snapshot("new-z"), sha256: "0".repeat(64) } },
      },
      true,
    );
    writeFileSync(join(f.tracker, "a"), "partial-a");
    writeFileSync(join(f.tracker, "z"), "partial-z");
    expect(() => withSyncLock(f.tracker, "push", () => {})).toThrow(TransactionRecoveryError);
    expect(readFileSync(join(f.tracker, "a"), "utf8")).toBe("partial-a");
    expect(readFileSync(join(f.tracker, "z"), "utf8")).toBe("partial-z");
    expect(readFileSync(join(f.journal, "manifest.json"), "utf8")).toContain('"version":1');
  });

  test("rejects unsafe destination symlink before changing any target", () => {
    const f = fixture();
    writeFileSync(join(f.root, "outside"), "safe");
    symlinkSync(f.root, join(f.tracker, "link"));
    install(
      f,
      {
        a: { old: snapshot("old"), next: snapshot("new") },
        "link/outside": { old: snapshot("safe"), next: snapshot("bad") },
      },
      true,
    );
    writeFileSync(join(f.tracker, "a"), "partial");
    expect(() => withSyncLock(f.tracker, "push", () => {})).toThrow();
    expect(readFileSync(join(f.tracker, "a"), "utf8")).toBe("partial");
    expect(readFileSync(join(f.root, "outside"), "utf8")).toBe("safe");
  });

  test("preserves an empty journal without a manifest or commit marker and changes no targets", () => {
    const f = fixture();
    writeFileSync(join(f.tracker, "record"), "before");
    mkdirSync(f.journal);
    expect(() =>
      withSyncLock(f.tracker, "push", () => {
        throw new Error("sync callback must not run");
      }),
    ).toThrow(TransactionRecoveryError);
    expect(readFileSync(join(f.tracker, "record"), "utf8")).toBe("before");
    expect(lstatSync(f.journal).isDirectory()).toBe(true);
    expect(() => readFileSync(join(f.journal, "manifest.json"))).toThrow();
    expect(() => readFileSync(join(f.journal, "COMMIT"))).toThrow();
  });

  test("preserves a commit marker without a manifest", () => {
    const f = fixture();
    mkdirSync(f.journal);
    writeFileSync(join(f.journal, "COMMIT"), "uncertain\n");
    expect(() => withSyncLock(f.tracker, "push", () => {})).toThrow(TransactionRecoveryError);
    expect(readFileSync(join(f.journal, "COMMIT"), "utf8")).toBe("uncertain\n");
  });
});
