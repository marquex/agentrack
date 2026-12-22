import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TrackerLock } from "../../src/core/transaction.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const snapshot = (value: string) => ({
  exists: true,
  sha256: digest(value),
  base64: Buffer.from(value).toString("base64"),
});

/** Materialize an on-disk crash image without adding production fault-injection hooks. */
export async function installCrashImage(
  lock: TrackerLock,
  options: { committed: boolean; appliedTargets: number; includeManifest?: boolean },
): Promise<void> {
  const journal = join(lock.directory, "transaction");
  await mkdir(journal);
  const id = randomUUID();
  if (options.includeManifest !== false) {
    await writeFile(
      join(journal, "manifest.json"),
      `${JSON.stringify({
        version: 1,
        id,
        trackerPath: lock.trackerPath,
        files: {
          "records/a": { old: snapshot("old-a\n"), next: snapshot("next-a\n") },
          "records/b": { old: snapshot("old-b\n"), next: snapshot("next-b\n") },
        },
      })}\n`,
    );
  }
  if (options.committed) await writeFile(join(journal, "COMMIT"), `${id}\n`);
  const values = options.committed
    ? ["next-a\n", "next-b\n"]
    : ["old-a\n", "old-b\n"];
  for (let index = 0; index < options.appliedTargets; index++) {
    const path = join(lock.trackerPath, "records", index === 0 ? "a" : "b");
    await mkdir(join(lock.trackerPath, "records"), { recursive: true });
    await writeFile(path, values[index]!);
  }
}
