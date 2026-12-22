import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localTransactionDirectory, runTransaction } from "../../src/core/transaction.js";

const within = async <T>(promise: Promise<T>, label: string, ms = 10_000): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

describe("transaction snapshot isolation", () => {
  let tracker: string | undefined;

  afterEach(async () => {
    if (tracker) {
      await rm(localTransactionDirectory(tracker), { recursive: true, force: true });
      await rm(tracker, { recursive: true, force: true });
    }
    tracker = undefined;
  });

  test("a cooperating reader cannot observe a partially replaced multi-file write set", async () => {
    tracker = await mkdtemp(join(tmpdir(), "agentrack-snapshot-isolation-"));
    await runTransaction(tracker, "seed-snapshot", (tx) => {
      tx.write("left.json", '{"version":0}');
      tx.write("right.json", '{"version":0}');
    });

    let signalReplaced!: () => void;
    const firstTargetReplaced = new Promise<void>((resolve) => {
      signalReplaced = resolve;
    });
    let continueCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      continueCommit = resolve;
    });

    const writer = runTransaction(
      tracker,
      "pause-between-target-replacements",
      async (tx) => {
        tx.write("left.json", '{"version":1}');
        tx.write("right.json", '{"version":1}');
      },
      {
        onPhase: async (phase) => {
          if (phase.phase === "target-replaced") {
            signalReplaced();
            await commitGate;
          }
        },
      },
    );

    let readerSettled = false;
    let reader!: Promise<Array<string | undefined>>;
    try {
      await within(firstTargetReplaced, "first target replacement");
      reader = runTransaction(tracker, "read-snapshot", async (tx) => {
        const left = await tx.read("left.json");
        const right = await tx.read("right.json");
        return [left && Buffer.from(left).toString(), right && Buffer.from(right).toString()];
      }).then((snapshot) => {
        readerSettled = true;
        return snapshot;
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(readerSettled).toBe(false);
    } finally {
      continueCommit();
    }

    await within(writer, "writer completion");
    expect(await within(reader, "reader completion")).toEqual(['{"version":1}', '{"version":1}']);
    expect(await readFile(join(tracker, "left.json"), "utf8")).toBe('{"version":1}');
    expect(await readFile(join(tracker, "right.json"), "utf8")).toBe('{"version":1}');
  }, 15_000);
});
