/**
 * Minimal public error boundary helpers.
 *
 * These helpers only translate exceptions into the library's existing
 * `T | AgentrackError` result convention. They do not perform, trigger, or
 * infer synchronization; callers must preserve their operation's sync policy.
 */
import { AgentrackError } from "./errors";

/** Stable, deliberately non-diagnostic details for unexpected exceptions. */
export const UNEXPECTED_PUBLIC_ERROR = Object.freeze({
  result: "INTERNAL_ERROR",
  message: "An unexpected error occurred.",
  exitCode: 1,
});

/**
 * Convert a synchronous operation's thrown exception to a returned error.
 * Existing AgentrackError instances are returned unchanged. Other thrown
 * values are intentionally not inspected, since their messages may contain
 * paths, credentials, or other sensitive operational details.
 */
export function withPublicErrors<T>(operation: () => T): T | AgentrackError {
  try {
    return operation();
  } catch (error) {
    return toPublicError(error);
  }
}

/**
 * Convert a synchronous throw or asynchronous rejection to a returned error.
 * Existing AgentrackError instances are returned unchanged. No synchronization
 * is attempted or implied by this helper.
 */
export async function withPublicErrorsAsync<T>(
  operation: () => T | PromiseLike<T>,
): Promise<T | AgentrackError> {
  try {
    return await operation();
  } catch (error) {
    return toPublicError(error);
  }
}

function toPublicError(error: unknown): AgentrackError {
  if (error instanceof AgentrackError) return error;

  return new AgentrackError(
    UNEXPECTED_PUBLIC_ERROR.result,
    UNEXPECTED_PUBLIC_ERROR.message,
    UNEXPECTED_PUBLIC_ERROR.exitCode,
  );
}
