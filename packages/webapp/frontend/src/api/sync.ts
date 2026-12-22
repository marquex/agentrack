import { apiClient } from "./client";
import type { SyncPushResult, SyncPullResult } from "@/types";

export type SyncOutcome = "success" | "failure" | "no-op" | "local-only";
export type SyncRemoteObservation = "configured" | "not-configured" | "unknown";

export interface SyncOperationEvidence {
  outcome: SyncOutcome;
  recordedAt: string;
  localCommit?: string;
  remoteCommit?: string;
}

/** Historical, locally observed evidence only; it is not a freshness guarantee. */
export interface SyncStatus {
  remote: SyncRemoteObservation;
  pull: { lastAttempt?: SyncOperationEvidence; lastSuccess?: SyncOperationEvidence };
  push: { lastAttempt?: SyncOperationEvidence; lastSuccess?: SyncOperationEvidence };
  freshness: "unknown";
}

export const syncApi = {
  status(): Promise<SyncStatus> {
    return apiClient<SyncStatus>("/sync/status");
  },

  push(): Promise<SyncPushResult> {
    return apiClient<SyncPushResult>("/sync/push", {
      method: "POST",
    });
  },

  pull(): Promise<SyncPullResult> {
    return apiClient<SyncPullResult>("/sync/pull", {
      method: "POST",
    });
  },
};
