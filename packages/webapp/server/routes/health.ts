import { Hono } from "hono";
import { resolveTrackerDir, Tracker } from "agentrack";
import { isAgentrackError } from "../utils/responses.js";
import { cwd } from "../utils/tracker.js";
import type { HealthResponse } from "../types.js";

const health = new Hono();
const unavailableDiagnostic = "Tracker state could not be verified. No initialization was attempted.";
type TrackerHealth = Pick<HealthResponse, "tracker" | "diagnostic">;

/**
 * Recognize both plain `.agentrack/` directories and worktree-backed data.
 * Path discovery alone is insufficient: use read-only Tracker APIs to confirm
 * the configuration and issue index are usable, without inspecting files here.
 */
export async function trackerHealthStatus(trackerCwd: string): Promise<TrackerHealth> {
  try {
    const trackerDir = resolveTrackerDir(trackerCwd);
    if (trackerDir === null) return { tracker: "not_initialized" };
    if (isAgentrackError(trackerDir)) return unavailable();

    const tracker = new Tracker(trackerCwd);
    const [configuration, issues] = await Promise.all([
      tracker.configurationView(),
      tracker.list(),
    ]);
    if (isAgentrackError(configuration) || isAgentrackError(issues)) return unavailable();
    return { tracker: "initialized" };
  } catch {
    return unavailable();
  }
}

function unavailable(): TrackerHealth {
  return { tracker: "unavailable", diagnostic: unavailableDiagnostic };
}

health.get("/", async (c) => c.json<HealthResponse>({
  status: "ok",
  ...await trackerHealthStatus(cwd),
}));

export default health;
