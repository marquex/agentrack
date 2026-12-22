import { AgentrackError } from "../../core/errors";
import { applyMigration, dryRunMigration, resolveTrackerDir } from "../../index";
import type { MigrationFailureDiagnostic } from "../../core/migration";
import { writeStderr, writeStdout } from "../output";

function trackerPath(): string {
  const path = resolveTrackerDir(process.cwd());
  if (path instanceof AgentrackError) throw path;
  if (!path) {
    throw new AgentrackError("NOT_INITIALIZED", "Tracker is not initialized.", 1);
  }
  return path;
}

/**
 * Validate legacy tracker data by default. Mutation is only possible with
 * --apply, and the migration service creates and verifies a local backup.
 */
export async function migrationAction(options: { apply?: boolean }): Promise<void> {
  try {
    const path = trackerPath();
    const result = options.apply ? await applyMigration(path) : await dryRunMigration(path);
    if (result instanceof AgentrackError) {
      const diagnostics = (
        result as AgentrackError & { diagnostics?: MigrationFailureDiagnostic[] }
      ).diagnostics;
      if (result.result === "INVALID_STATE" && diagnostics) {
        writeStderr({ result: "MIGRATION_INVALID", message: result.message, diagnostics });
        process.exit(15);
      }
      writeStderr({ result: result.result, message: result.message });
      process.exit(result.exitCode);
    }
    if (!result.valid) {
      writeStderr({
        result: "MIGRATION_INVALID",
        message: "Migration validation failed; tracker data was not changed.",
        ...result,
      });
      process.exit(15);
    }
    writeStdout({ operation: options.apply ? "apply" : "dry-run", ...result });
    process.exit(0);
  } catch (error) {
    if (error instanceof AgentrackError) {
      writeStderr({ result: error.result, message: error.message });
      process.exit(error.exitCode);
    }
    writeStderr({ result: "MIGRATION_FAILED", message: (error as Error).message });
    process.exit(15);
  }
}
