import { writeStderr } from "../output";

/**
 * Retained for compatibility with internal imports; `next` is no longer a
 * registered CLI command or supported Tracker operation.
 */
export async function nextAction(_userName: string): Promise<void> {
  writeStderr({
    result: "UNSUPPORTED_COMMAND",
    message: "`agt next` is no longer supported. Use `agt list` with filters such as --assignee and --status-category.",
  });
  process.exit(1);
}
