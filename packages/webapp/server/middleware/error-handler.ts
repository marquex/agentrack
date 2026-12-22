import type { Context } from "hono";
import type { ApiErrorResponse } from "../types.js";
import { errorResponse, isAgentrackError } from "../utils/responses.js";

/** Global boundary for unexpected throws; direct library errors use resultResponse. */
export function errorHandler(error: Error, c: Context) {
  if (isAgentrackError(error)) {
    console.error(`[Agentrack error] ${error.result}`);
    return errorResponse(c, error);
  }
  // Avoid logging or returning arbitrary thrown messages: they can include
  // paths or user-provided session references. The route response is stable.
  console.error("[Error] Unexpected server error");
  return c.json<ApiErrorResponse>(
    { error: true, code: "INTERNAL_ERROR", message: "An unexpected error occurred." },
    500,
  );
}
