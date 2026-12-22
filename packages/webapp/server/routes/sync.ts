import { Hono, type Context } from "hono";
import { pullWorktree, pushWorktree, resolveWorktreeOptions, SyncStatusStore } from "agentrack";
import { errorResponse, isAgentrackError, resultResponse } from "../utils/responses.js";
import { cwd } from "../utils/tracker.js";

/** Preserve persistence diagnostics that accompany sync operation outcomes. */
export function syncResultResponse<T>(c: Context, result: T) {
  if (isAgentrackError(result)) {
    const observationError = "observationError" in result && typeof result.observationError === "string"
      ? result.observationError
      : undefined;
    return errorResponse(c, result, observationError ? { observationError } : {});
  }
  return resultResponse(c, result);
}

/** Build sync routes around the configured cwd; status reads remain local-only. */
export function createSyncRoutes(syncCwd = cwd) {
  const sync = new Hono();
  sync.get("/status", async (c) => {
    const options = resolveWorktreeOptions(syncCwd);
    if (isAgentrackError(options)) return resultResponse(c, options);
    // SyncStatusStore.read returns either local evidence or AgentrackError. Do
    // not serialize a returned error as an HTTP 200 status document.
    return resultResponse(c, await new SyncStatusStore(syncCwd, options.branch).read());
  });
  sync.post("/push", async (c) => syncResultResponse(c, await pushWorktree(syncCwd)));
  sync.post("/pull", async (c) => syncResultResponse(c, await pullWorktree(syncCwd)));
  return sync;
}

export default createSyncRoutes();
