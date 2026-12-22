import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { AgentrackError } from "agentrack";
import type { ApiErrorResponse } from "../types.js";

const statusByCode: Record<string, ContentfulStatusCode> = {
  NOT_FOUND: 404,
  ISSUE_MISSING: 404,
  COMMENT_NOT_FOUND: 404,
  USER_NOT_FOUND: 404,
  MENTION_NOT_FOUND: 404,
  NOT_INITIALIZED: 500,
  DEFAULT_USER_MISSING: 409,
  ALREADY_INITIALIZED: 409,
  INVALID_PARAMS: 400,
  INVALID_BRANCH_NAME: 400,
  RESERVED_EVENT_TYPE: 400,
  VALIDATION_ERROR: 400,
  INVALID_STATE: 409,
  BLOCKAGE_CYCLE: 409,
  HIERARCHY_CONSTRAINT: 409,
  USER_ALREADY_EXISTS: 409,
  TOKEN_REQUIRED: 403,
  INVALID_TOKEN: 401,
  MENTION_ACCESS_DENIED: 403,
  MIGRATION_REQUIRED: 409,
  BRANCH_CONFLICT: 409,
  NOT_A_GIT_REPO: 400,
  PUSH_FAILED: 502,
  PULL_FAILED: 502,
  INTERNAL_ERROR: 500,
};

export function isAgentrackError(value: unknown): value is AgentrackError {
  return value instanceof AgentrackError || (
    value !== null && typeof value === "object" &&
    "result" in value && typeof value.result === "string" &&
    "message" in value && typeof value.message === "string" &&
    "exitCode" in value && typeof value.exitCode === "number"
  );
}

function isFailureResult(value: unknown): value is { result: string; message?: unknown } {
  return value !== null && typeof value === "object" &&
    "result" in value && typeof value.result === "string" && value.result !== "OK";
}

export function errorResponse(
  c: Context,
  error: Pick<AgentrackError, "result" | "message">,
  details: Record<string, unknown> = {},
) {
  const status = statusByCode[error.result] ?? 500;
  return c.json<ApiErrorResponse & Record<string, unknown>>(
    { error: true, code: error.result, message: error.message, ...details },
    status,
  );
}

/** Return a library result as JSON, translating direct and legacy error unions. */
export function resultResponse<T>(c: Context, result: T | AgentrackError, successStatus: ContentfulStatusCode = 200) {
  if (isAgentrackError(result)) return errorResponse(c, result);
  // A few established APIs return failure-shaped result objects rather than
  // AgentrackError instances. Only the canonical OK result is a success.
  if (isFailureResult(result)) {
    const message = "message" in result && typeof result.message === "string"
      ? result.message
      : "The operation failed.";
    return errorResponse(c, { result: result.result, message });
  }
  // Void-returning mutations are successful only if the library returned; keep
  // the existing explicit success envelope rather than an ambiguous empty body.
  return c.json(result === undefined ? { result: "OK" } : result, successStatus);
}
