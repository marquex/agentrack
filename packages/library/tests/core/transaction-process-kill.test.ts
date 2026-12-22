import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireTrackerLock,
  CommitOutcomeUnknownError,
  localTransactionDirectory,
  recoverTransaction,
  runTransaction,
  withRecoveredTracker,
} from "../../src/core/transaction.js";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "agentrack-process-kill-"));
  roots.push(root);
  const tracker = join(root, "tracker");
  await mkdir(tracker);
  return { root, tracker };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const transactionUrl = new URL("../../src/core/transaction.ts", import.meta.url).href;
const childScript = (body: string) => `
  import { ${body.includes("acquireTrackerLock") ? "acquireTrackerLock" : "runTransaction"} } from ${JSON.stringify(transactionUrl)};
  const tracker = process.argv[1];
  ${body}
`;

async function startChild(script: string, tracker: string) {
  const child = Bun.spawn([process.execPath, "-e", script, tracker], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = child.stdout.getReader();
  let buffered = "";
  return {
    child,
    async waitForLine(prefix: string) {
      while (!buffered.includes(prefix)) {
        const { value, done } = await reader.read();
        if (done)
          throw new Error(
            `child exited before ${prefix}; stderr: ${await new Response(child.stderr).text()}`,
          );
        buffered += new TextDecoder().decode(value);
      }
      const line = buffered.slice(0, buffered.indexOf("\n"));
      buffered = buffered.slice(line.length + 1);
      return line;
    },
  };
}

async function kill(child: ReturnType<typeof Bun.spawn>) {
  child.kill("SIGKILL");
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");
}

describe("transaction recovery after actual process death", () => {
  test("killing a child during prepare leaves no write and does not auto-remove its stale lock", async () => {
    const { tracker } = await fixture();
    await writeFile(join(tracker, "a"), "old-a\n");
    const source = childScript(`
      await runTransaction(tracker, "held-before-decision", async (tx) => {
        tx.write("a", "new-a\\n");
        console.log("PREPARED");
        setInterval(() => {}, 1_000);
        await new Promise(() => {});
      });
    `);
    const running = await startChild(source, tracker);
    await running.waitForLine("PREPARED");
    await kill(running.child);

    const lockDirectory = join(localTransactionDirectory(await realpath(tracker)), "lock");
    const ownerBefore = await readFile(join(lockDirectory, "owner.json"), "utf8");
    const lock = await acquireTrackerLock(tracker, { timeoutMs: 5, retryMs: 1 }).catch(
      (error) => error,
    );
    expect(lock).toMatchObject({ name: "TrackerLockError" });
    expect(await readFile(join(lockDirectory, "owner.json"), "utf8")).toBe(ownerBefore);
    expect(await readFile(join(tracker, "a"), "utf8")).toBe("old-a\n");
  });

  test.each([
    {
      label: "after manifest durability",
      checkpoint: `phase === "manifest-durable"`,
      committed: false,
    },
    { label: "after commit durability", checkpoint: `phase === "commit-durable"`, committed: true },
    ...["created.txt", "existing.txt", "removed.txt"].map((path) => ({
      label: `after replacing ${path}`,
      checkpoint: `phase === "target-replaced" && event.path === ${JSON.stringify(path)}`,
      committed: true,
    })),
    {
      label: "after target verification",
      checkpoint: `phase === "targets-verified"`,
      committed: true,
    },
  ])("recovers an actual kill $label idempotently", async ({ checkpoint, committed }) => {
    const { tracker } = await fixture();
    await writeFile(join(tracker, "existing.txt"), "old\n");
    await writeFile(join(tracker, "removed.txt"), "to-delete\n");
    const source = `
      import { runTransaction } from ${JSON.stringify(transactionUrl)};
      const tracker = process.argv[1];
      await runTransaction(tracker, "phase-kill-fixture", (tx) => {
        tx.write("created.txt", "created\\n");
        tx.write("existing.txt", "new\\n");
        tx.delete("removed.txt");
      }, { onPhase: (event) => {
        const phase = event.phase;
        if (${checkpoint}) process.kill(process.pid, "SIGKILL");
      }});
      console.log("UNEXPECTED-COMPLETION");
    `;
    const running = await startChild(source, tracker);
    await running.child.exited;
    expect(running.child.signalCode).toBe("SIGKILL");

    const canonical = await realpath(tracker);
    const localDirectory = localTransactionDirectory(canonical);
    const lockDirectory = join(localDirectory, "lock");
    const journal = join(localDirectory, "transaction");
    const ownerBefore = await readFile(join(lockDirectory, "owner.json"), "utf8");
    expect(await readFile(join(journal, "manifest.json"), "utf8")).toContain("created.txt");
    await expect(acquireTrackerLock(tracker, { timeoutMs: 5, retryMs: 1 })).rejects.toThrow(
      /manually removing a stale lock/,
    );
    expect(await readFile(join(lockDirectory, "owner.json"), "utf8")).toBe(ownerBefore);

    // Explicitly remove only the proven-dead owner's lock, as the error instructs.
    await rm(lockDirectory, { recursive: true });
    const lock = await acquireTrackerLock(tracker, { timeoutMs: 100, retryMs: 1 });
    try {
      await recoverTransaction(lock);
      await recoverTransaction(lock);
      if (committed) {
        expect(await readFile(join(tracker, "created.txt"), "utf8")).toBe("created\n");
        expect(await readFile(join(tracker, "existing.txt"), "utf8")).toBe("new\n");
        await expect(readFile(join(tracker, "removed.txt"))).rejects.toThrow();
      } else {
        await expect(readFile(join(tracker, "created.txt"))).rejects.toThrow();
        expect(await readFile(join(tracker, "existing.txt"), "utf8")).toBe("old\n");
        expect(await readFile(join(tracker, "removed.txt"), "utf8")).toBe("to-delete\n");
      }
      await expect(readFile(journal)).rejects.toThrow();
    } finally {
      await lock.release();
    }
    await withRecoveredTracker(tracker, "cooperating-reader-after-recovery", async () => {
      if (committed) {
        expect(await readFile(join(tracker, "created.txt"), "utf8")).toBe("created\n");
        expect(await readFile(join(tracker, "existing.txt"), "utf8")).toBe("new\n");
        await expect(readFile(join(tracker, "removed.txt"))).rejects.toThrow();
      } else {
        await expect(readFile(join(tracker, "created.txt"))).rejects.toThrow();
        expect(await readFile(join(tracker, "existing.txt"), "utf8")).toBe("old\n");
        expect(await readFile(join(tracker, "removed.txt"), "utf8")).toBe("to-delete\n");
      }
    });
  });

  test.each([
    {
      name: "disk-full staged write",
      operation: "write",
      code: "ENOSPC",
      match: (path: string) => path.includes("stage-"),
      committed: true,
    },
    {
      name: "staged file fsync",
      operation: "fsync",
      code: "EIO",
      match: (path: string) => path.includes("stage-"),
      committed: true,
    },
    {
      name: "target rename",
      operation: "rename",
      code: "EIO",
      match: (path: string) => path.endsWith("/nested/file.txt"),
      committed: true,
    },
    {
      name: "target directory permission",
      operation: "mkdir",
      code: "EACCES",
      match: (path: string) => path.endsWith("/nested"),
      committed: true,
    },
    {
      name: "manifest temporary-file collision",
      operation: "open",
      code: "EEXIST",
      match: (path: string) => path.includes("manifest.json.tmp-"),
      committed: false,
    },
  ] as const)(
    "resolves a deterministic $name failure according to the durable decision",
    async ({ operation, code, match, committed }) => {
      const { tracker } = await fixture();
      await writeFile(join(tracker, "file.txt"), "old\n");
      let acknowledged = false;
      let injectedPath: string | undefined;
      let injected = false;
      const failure = Object.assign(new Error(`injected ${code}`), { code });
      let thrown: unknown;
      try {
        await runTransaction(
          tracker,
          `failure-${code}`,
          (tx) => {
            tx.write("nested/file.txt", "new\n");
          },
          {
            beforeIo(op, path) {
              if (injected || op !== operation || !match(path)) return;
              injected = true;
              injectedPath = path;
              if (code === "EEXIST") writeFileSync(path, "pre-existing collision");
              throw failure;
            },
          },
        );
        acknowledged = true;
      } catch (error) {
        thrown = error;
      }
      expect(injected).toBe(true);
      expect(acknowledged).toBe(committed);
      if (committed) expect(thrown).toBeUndefined();
      else expect(thrown).toMatchObject({ name: "TransactionRecoveryError" });

      const localDirectory = localTransactionDirectory(await realpath(tracker));
      const journal = join(localDirectory, "transaction");
      if (committed) {
        await expect(readFile(join(journal, "manifest.json"))).rejects.toThrow();
        expect(await readFile(join(tracker, "nested/file.txt"), "utf8")).toBe("new\n");
        expect(await readFile(join(tracker, "file.txt"), "utf8")).toBe("old\n");
      } else {
        expect(injectedPath).toBeDefined();
        expect(await readFile(injectedPath!, "utf8")).toBe("pre-existing collision");
        await expect(readFile(join(journal, "manifest.json"))).rejects.toThrow();
        expect(await readFile(join(tracker, "file.txt"), "utf8")).toBe("old\n");
      }

      const lock = await acquireTrackerLock(tracker, { timeoutMs: 100, retryMs: 1 });
      try {
        if (committed) {
          await recoverTransaction(lock);
          await recoverTransaction(lock);
          expect(await readFile(join(tracker, "nested/file.txt"), "utf8")).toBe("new\n");
        } else {
          await expect(recoverTransaction(lock)).rejects.toMatchObject({
            result: "TRANSACTION_RECOVERY_REQUIRED",
          });
          await expect(recoverTransaction(lock)).rejects.toMatchObject({
            result: "TRANSACTION_RECOVERY_REQUIRED",
          });
          expect(await readFile(injectedPath!, "utf8")).toBe("pre-existing collision");
          expect(await readFile(join(tracker, "file.txt"), "utf8")).toBe("old\n");
        }
      } finally {
        await lock.release();
      }
    },
  );

  test.each([
    { label: "durable COMMIT", phase: "commit-durable" },
    { label: "first target replacement", phase: "target-replaced", path: "a.txt" },
    { label: "second target replacement", phase: "target-replaced", path: "b.txt" },
    { label: "post-apply verification", phase: "targets-verified" },
  ])(
    "reports success after immediately recovering a callback failure at $label",
    async ({ phase, path }) => {
      const { tracker } = await fixture();
      let injected = false;
      await expect(
        runTransaction(
          tracker,
          "post-decision-callback-failure",
          (tx) => {
            tx.write("a.txt", "new-a\n");
            tx.write("b.txt", "new-b\n");
          },
          {
            onPhase(event) {
              if (
                !injected &&
                event.phase === phase &&
                (path === undefined || ("path" in event && event.path === path))
              ) {
                injected = true;
                throw new Error("injected callback failure");
              }
            },
          },
        ),
      ).resolves.toBeUndefined();
      expect(injected).toBe(true);
      await withRecoveredTracker(tracker, "post-decision-reader", async () => {
        expect(await readFile(join(tracker, "a.txt"), "utf8")).toBe("new-a\n");
        expect(await readFile(join(tracker, "b.txt"), "utf8")).toBe("new-b\n");
      });
    },
  );

  test("returns COMMIT_OUTCOME_UNKNOWN when roll-forward cannot complete, then cooperating recovery sees only the committed set", async () => {
    const { tracker } = await fixture();
    await writeFile(join(tracker, "a.txt"), "old-a\n");
    await writeFile(join(tracker, "z.txt"), "old-z\n");
    const injected = Object.assign(new Error("injected persistent rename failure"), {
      code: "EIO",
    });
    let error: unknown;
    try {
      await runTransaction(
        tracker,
        "persistent-post-decision-failure",
        (tx) => {
          tx.write("a.txt", "new-a\n");
          tx.write("z.txt", "new-z\n");
        },
        {
          beforeIo(operation, path) {
            if (operation === "rename" && path.endsWith("/z.txt")) throw injected;
          },
        },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CommitOutcomeUnknownError);
    expect(error).toMatchObject({
      result: "COMMIT_OUTCOME_UNKNOWN",
      retryGuidance: expect.stringContaining("Do not retry"),
    });
    expect((error as CommitOutcomeUnknownError).message).toContain("Do not retry this operation");
    const journal = join(localTransactionDirectory(await realpath(tracker)), "transaction");
    const manifest = JSON.parse(await readFile(join(journal, "manifest.json"), "utf8")) as {
      id: string;
    };
    expect((error as CommitOutcomeUnknownError).transactionId).toBe(manifest.id);
    // The failed caller can see the write was partially applied on disk, but the
    // cooperating reader cannot: lock-protected recovery completes before its read.
    expect(await readFile(join(tracker, "a.txt"), "utf8")).toBe("new-a\n");
    expect(await readFile(join(tracker, "z.txt"), "utf8")).toBe("old-z\n");
    await withRecoveredTracker(tracker, "retry-recovery-reader", async () => {
      expect(await readFile(join(tracker, "a.txt"), "utf8")).toBe("new-a\n");
      expect(await readFile(join(tracker, "z.txt"), "utf8")).toBe("new-z\n");
    });
  });

  test("a child-killed-after-acknowledgement write survives fresh-process recovery intact", async () => {
    const { tracker } = await fixture();
    const source = childScript(`
      await runTransaction(tracker, "acknowledged-child-write", (tx) => {
        tx.write("a", "new-a\\n");
        tx.write("b", "new-b\\n");
      });
      console.log("ACKNOWLEDGED");
      setInterval(() => {}, 1_000);
      await new Promise(() => {});
    `);
    const running = await startChild(source, tracker);
    await running.waitForLine("ACKNOWLEDGED");
    await kill(running.child);

    // A cooperating reader acquires the normal lock and performs restart recovery.
    const lock = await acquireTrackerLock(tracker, { timeoutMs: 100, retryMs: 1 });
    try {
      await recoverTransaction(lock);
      await recoverTransaction(lock);
      expect(await readFile(join(tracker, "a"), "utf8")).toBe("new-a\n");
      expect(await readFile(join(tracker, "b"), "utf8")).toBe("new-b\n");
    } finally {
      await lock.release();
    }
    await withRecoveredTracker(tracker, "post-recovery-reader", async () => {
      expect(await readFile(join(tracker, "a"), "utf8")).toBe("new-a\n");
      expect(await readFile(join(tracker, "b"), "utf8")).toBe("new-b\n");
    });
  });
});
