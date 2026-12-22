import { apiClient } from "./client";
export interface TrackerHealthResponse {
  status: "ok";
  tracker: "initialized" | "not_initialized" | "unavailable";
}

export function getTrackerHealth(): Promise<TrackerHealthResponse> {
  return apiClient<TrackerHealthResponse>("/health");
}

export function initializeTracker(): Promise<unknown> {
  return apiClient<unknown>("/tracker/init", { method: "POST" });
}
