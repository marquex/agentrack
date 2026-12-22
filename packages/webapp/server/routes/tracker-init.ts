import { Hono } from "hono";
import type { Tracker } from "agentrack";
import { tracker } from "../utils/tracker.js";
import { isAgentrackError, resultResponse } from "../utils/responses.js";

const successMessage = "Initialized a local tracker directory. This does not create or publish a Git worktree.";

/** Explicit local initialization only; callers cannot select an arbitrary path. */
export function createTrackerInitRoute(trackerApi: Pick<Tracker, "init"> = tracker) {
  const route = new Hono();
  route.post("/init", async (c) => {
    const result = await trackerApi.init();
    if (isAgentrackError(result)) return resultResponse(c, result);
    return c.json({
      result: "OK",
      path: result.path,
      mode: "local-only",
      published: false,
      message: successMessage,
    }, 201);
  });
  return route;
}

export default createTrackerInitRoute();
