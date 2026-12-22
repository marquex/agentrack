import { apiClient } from "./client";

export interface RoadmapRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface MilestoneRecord {
  id: string;
  title: string;
  description: string;
  roadmapId: string;
  targetCompletionDate: string | null;
  triggerIssueId: string | null;
  assignee: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  status: "idea" | "goal" | "completed";
}

export interface RemainingWorkIssue {
  id: string;
  title: string;
  level: number;
  status: string;
  statusCategory: "pending" | "ready" | "closed";
}
export interface RemainingWorkDependency {
  blockedId: string;
  blockerId: string;
  resolution: "active" | "resolved";
}
export interface RemainingWorkGraph {
  reason?: "NO_TRIGGER";
  triggerIssueId?: string;
  issues: RemainingWorkIssue[];
  closedIssues: RemainingWorkIssue[];
  nonClosedIssues: RemainingWorkIssue[];
  edges: RemainingWorkDependency[];
}
export interface RemainingWorkResult {
  milestone: MilestoneRecord;
  graph: RemainingWorkGraph;
}
export interface MilestoneInput {
  title: string;
  roadmapId: string;
  description?: string;
  targetCompletionDate?: string | null;
  triggerIssueId?: string | null;
  assignee?: string | null;
}
export type MilestoneUpdate = Partial<Omit<MilestoneInput, "roadmapId">> & { roadmapId?: string };

export const roadmapsApi = {
  list: () => apiClient<RoadmapRecord[]>("/roadmaps"),
  view: (id: string) => apiClient<RoadmapRecord>(`/roadmaps/${encodeURIComponent(id)}`),
  create: (title: string) => apiClient<RoadmapRecord>("/roadmaps", { method: "POST", body: JSON.stringify({ title }) }),
  update: (id: string, title: string) => apiClient<RoadmapRecord>(`/roadmaps/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  delete: (id: string) => apiClient<{ result: string }>(`/roadmaps/${encodeURIComponent(id)}`, { method: "DELETE" }),
  listMilestones: (roadmapId?: string) => apiClient<MilestoneRecord[]>(`/milestones${roadmapId ? `?roadmapId=${encodeURIComponent(roadmapId)}` : ""}`),
  viewMilestone: (id: string) => apiClient<MilestoneRecord>(`/milestones/${encodeURIComponent(id)}`),
  createMilestone: (data: MilestoneInput) => apiClient<MilestoneRecord>("/milestones", { method: "POST", body: JSON.stringify(data) }),
  updateMilestone: (id: string, data: MilestoneUpdate) => apiClient<MilestoneRecord>(`/milestones/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteMilestone: (id: string) => apiClient<{ result: string }>(`/milestones/${encodeURIComponent(id)}`, { method: "DELETE" }),
  remainingWork: (id: string) => apiClient<RemainingWorkResult>(`/milestones/${encodeURIComponent(id)}/remaining-work`),
};
