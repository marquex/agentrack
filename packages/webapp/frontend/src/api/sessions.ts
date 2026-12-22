import { apiClient } from "./client";

/** Public Tracker session-reference record shape returned by the API. */
export interface SessionReference {
  id: string;
  provider: string;
  externalSessionId: string;
  uri?: string;
  description?: string;
  author: string;
  createdAt: string;
}

export interface SessionReferenceInput {
  provider: string;
  externalSessionId: string;
  uri?: string;
  description?: string;
}

export const sessionsApi = {
  list(issueId: string): Promise<SessionReference[]> {
    return apiClient<SessionReference[]>(`/issues/${encodeURIComponent(issueId)}/sessions`);
  },

  add(issueId: string, input: SessionReferenceInput): Promise<SessionReference> {
    return apiClient<SessionReference>(`/issues/${encodeURIComponent(issueId)}/sessions`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  remove(issueId: string, referenceId: string): Promise<{ result: string }> {
    return apiClient<{ result: string }>(
      `/issues/${encodeURIComponent(issueId)}/sessions/${encodeURIComponent(referenceId)}`,
      { method: "DELETE" }
    );
  },
};
