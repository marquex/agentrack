import { AgentrackError, ErrorCodes } from "./errors";
import type { TransactionContext } from "./transaction";
import { validateAuthoritativeSnapshot } from "./migration";

/**
 * Reject an operation when any authoritative tracker record is malformed or inconsistent.
 * Call from an operation that already holds the tracker transaction lock. This is read-only;
 * callers must not start a nested transaction or attempt repair after validation fails.
 */
const FILESYSTEM_ERROR_CODES = new Set([
  "EACCES",
  "EBUSY",
  "EINTR",
  "EIO",
  "ELOOP",
  "EMFILE",
  "ENFILE",
  "ENOMEM",
  "ENOSPC",
  "ENOTDIR",
  "ENOENT",
  "EPERM",
  "ESTALE",
]);

function filesystemErrorCode(cause: unknown): string | undefined {
  if (cause === null || typeof cause !== "object" || !("code" in cause)) return undefined;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9]+$/.test(code) ? code : undefined;
}

export async function assertAuthoritativeRecordsValid(context: TransactionContext): Promise<void> {
  try {
    await validateAuthoritativeSnapshot(context);
  } catch (cause) {
    const errorCode = filesystemErrorCode(cause);
    if (errorCode !== undefined) {
      const safeCode = FILESYSTEM_ERROR_CODES.has(errorCode) ? ` (${errorCode})` : "";
      throw new AgentrackError(
        "IO_ERROR",
        `Cannot validate tracker records because a filesystem operation failed${safeCode}. Check tracker permissions and system resources, then retry.`,
        1,
      );
    }

    const detail = cause instanceof Error ? cause.message : String(cause);
    const diagnostic = detail.startsWith("Migration refused: ")
      ? detail.slice("Migration refused: ".length)
      : detail;
    throw new AgentrackError(
      ErrorCodes.INVALID_STATE.result,
      `Cannot mutate tracker: authoritative records are invalid (${diagnostic}). Restore or repair the tracker data before retrying.`,
      ErrorCodes.INVALID_STATE.exitCode,
    );
  }
}
