import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Tracker } from "../../src/core/tracker.js";
import { runTransaction } from "../../src/core/transaction.js";

const [mode, root, issueId, coordination] = process.argv.slice(2);
if (!mode || !root || !issueId || !coordination) throw new Error("Missing worker arguments");

const trackerPath = join(root, ".agentrack");
const marker = (name: string) => join(coordination, name);

if (mode === "writer") {
  const indexPath = "index.json";
  const index = JSON.parse(await readFile(join(trackerPath, indexPath), "utf8")) as {
    open: Array<Record<string, unknown> & { id: string }>;
    closed: Array<Record<string, unknown> & { id: string }>;
  };
  const entry = [...index.open, ...index.closed].find((candidate) => candidate.id === issueId);
  if (!entry || typeof entry.path !== "string") throw new Error("Seed issue not found in index");
  const eventPath = entry.path;
  const events = JSON.parse(await readFile(join(trackerPath, eventPath), "utf8")) as Array<Record<string, unknown>>;
  const title = "committed title";
  events.push({ type: "update", timestamp: new Date().toISOString(), author: "anonymous", content: { title } });
  entry.title = title;

  await runTransaction(trackerPath, "cross-process-reader-isolation", (tx) => {
    tx.write(indexPath, `${JSON.stringify(index, null, 2)}\n`);
    tx.write(eventPath, `${JSON.stringify(events, null, 2)}\n`);
  }, {
    onPhase: async (phase) => {
      if (phase.phase !== "target-replaced") return;
      await writeFile(marker("writer-paused"), phase.path, "utf8");
      while (true) {
        try {
          await readFile(marker("release-writer"));
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
    },
  });
} else if (mode === "reader") {
  await writeFile(marker("reader-started"), "started", "utf8");
  const result = await new Tracker(root).view(issueId);
  await writeFile(marker("reader-result"), JSON.stringify(result), "utf8");
} else {
  throw new Error(`Unknown worker mode: ${mode}`);
}
