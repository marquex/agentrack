import { dirname } from "node:path";
import { AgentrackError } from "../../core/errors";
import { resolveWorktreeOptions } from "../../core/branch-config";
import { resolveTrackerDir } from "../../core/resolution";
import { SyncStatusStore } from "../../core/sync-status";
import { writeStderr, writeStdout } from "../output";

/** Local-only status inspection; never invokes Git or contacts a remote. */
export async function syncStatusAction(): Promise<void> {
  try {
    const cwd = process.cwd();
    const trackerPath = resolveTrackerDir(cwd);
    if (trackerPath instanceof AgentrackError) throw trackerPath;
    if (!trackerPath) throw new Error("Agentrack not initialized. Run `agt init` first.");
    const options = resolveWorktreeOptions(dirname(trackerPath));
    if (options instanceof AgentrackError) throw options;
    const { branch } = options;
    const status = await new SyncStatusStore(trackerPath, branch).read();
    writeStdout({ result: "OK", ...status });
    process.exit(0);
  } catch (error) {
    if (error instanceof AgentrackError) {
      writeStderr({ result: error.result, message: error.message });
      process.exit(error.exitCode);
    }
    writeStderr({ result: "SYNC_STATUS_UNAVAILABLE", message: (error as Error).message });
    process.exit(1);
  }
}
