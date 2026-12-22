/** Pure milestone-domain computations. This module deliberately performs no I/O. */

export type MilestoneIssueStatusCategory = "pending" | "ready" | "closed";
export type MilestoneComputedStatus = "idea" | "goal" | "completed";

export interface MilestoneStatusInput {
  /** Null/undefined means the milestone is not yet attached to an issue. */
  triggerIssueId?: string | null;
  /** Null/undefined means no target date has been chosen. */
  targetCompletionDate?: string | null;
  /** Current category of the trigger's status; omitted when there is no trigger. */
  triggerStatusCategory?: MilestoneIssueStatusCategory;
}

/**
 * Status is a view, not persisted state. Every closed-category status (including
 * user-defined statuses such as "discarded") completes a fully specified milestone.
 */
export function computeMilestoneStatus(input: MilestoneStatusInput): MilestoneComputedStatus {
  if (!input.triggerIssueId || !input.targetCompletionDate) return "idea";
  return input.triggerStatusCategory === "closed" ? "completed" : "goal";
}

export interface RemainingWorkIssue {
  id: string;
  title: string;
  level: number;
  status: string;
  statusCategory: MilestoneIssueStatusCategory;
}

export interface RemainingWorkDependency {
  /** The issue whose work is blocked. */
  blockedId: string;
  /** The issue that blocks it. */
  blockerId: string;
  resolution: "active" | "resolved";
}

export interface RemainingWorkInput {
  triggerIssueId?: string | null;
  issues: readonly RemainingWorkIssue[];
  dependencies: readonly RemainingWorkDependency[];
}

export type RemainingWorkGraphError =
  | { code: "MISSING_TRIGGER_ISSUE"; issueId: string }
  | { code: "MISSING_ISSUE_REFERENCE"; issueId: string; edge: RemainingWorkDependency }
  | { code: "CYCLE"; issueIds: readonly string[] };

export interface RemainingWorkGraph {
  reason?: "NO_TRIGGER";
  triggerIssueId?: string;
  /** Unique discovered issues, including the trigger, in traversal order. */
  issues: readonly RemainingWorkIssue[];
  closedIssues: readonly RemainingWorkIssue[];
  nonClosedIssues: readonly RemainingWorkIssue[];
  /** Edges from discovered blocked issues, including resolved edges. */
  edges: readonly RemainingWorkDependency[];
}

export type RemainingWorkResult =
  | { ok: true; graph: RemainingWorkGraph }
  | { ok: false; errors: readonly RemainingWorkGraphError[] };

/**
 * Returns the trigger and its transitive active blockers. Resolved edges directly
 * connected to discovered issues are retained for display but are not traversed.
 * Duplicate edges and issues are deduplicated. Malformed references and active
 * cycles are returned as typed errors rather than silently ignored.
 */
export function getMilestoneRemainingWork(input: RemainingWorkInput): RemainingWorkResult {
  if (!input.triggerIssueId) {
    return {
      ok: true,
      graph: { reason: "NO_TRIGGER", issues: [], closedIssues: [], nonClosedIssues: [], edges: [] },
    };
  }

  const issueById = new Map<string, RemainingWorkIssue>();
  for (const issue of input.issues) issueById.set(issue.id, issue);
  if (!issueById.has(input.triggerIssueId)) {
    return {
      ok: false,
      errors: [{ code: "MISSING_TRIGGER_ISSUE", issueId: input.triggerIssueId }],
    };
  }

  const uniqueEdges = new Map<string, RemainingWorkDependency>();
  for (const edge of input.dependencies) {
    uniqueEdges.set(`${edge.blockedId}\0${edge.blockerId}\0${edge.resolution}`, edge);
  }

  const discovered = new Map<string, RemainingWorkIssue>();
  const edges = new Map<string, RemainingWorkDependency>();
  const errors: RemainingWorkGraphError[] = [];
  const queue = [input.triggerIssueId];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    const current = issueById.get(currentId)!;
    discovered.set(current.id, current);

    for (const edge of uniqueEdges.values()) {
      if (edge.blockedId !== currentId) continue;
      edges.set(`${edge.blockedId}\0${edge.blockerId}\0${edge.resolution}`, edge);
      if (!issueById.has(edge.blockerId)) {
        errors.push({ code: "MISSING_ISSUE_REFERENCE", issueId: edge.blockerId, edge });
        continue;
      }
      if (edge.resolution === "active") queue.push(edge.blockerId);
    }
  }

  // DFS only the traversed active graph. A back-edge is a cycle; use the current
  // path for an actionable cycle report and deduplicate equivalent cycle reports.
  const activeByBlocked = new Map<string, string[]>();
  for (const edge of edges.values()) {
    if (edge.resolution !== "active" || !discovered.has(edge.blockerId)) continue;
    const blockers = activeByBlocked.get(edge.blockedId) ?? [];
    blockers.push(edge.blockerId);
    activeByBlocked.set(edge.blockedId, blockers);
  }
  const done = new Set<string>();
  const path: string[] = [];
  const reportedCycles = new Set<string>();
  const visit = (id: string): void => {
    const pathIndex = path.indexOf(id);
    if (pathIndex >= 0) {
      const cycle = [...path.slice(pathIndex), id];
      const signature = [...new Set(cycle.slice(0, -1))].sort().join("\0");
      if (!reportedCycles.has(signature)) {
        reportedCycles.add(signature);
        errors.push({ code: "CYCLE", issueIds: cycle });
      }
      return;
    }
    if (done.has(id)) return;
    path.push(id);
    for (const blockerId of activeByBlocked.get(id) ?? []) visit(blockerId);
    path.pop();
    done.add(id);
  };
  visit(input.triggerIssueId);

  if (errors.length > 0) return { ok: false, errors };
  const resultIssues = [...discovered.values()];
  return {
    ok: true,
    graph: {
      triggerIssueId: input.triggerIssueId,
      issues: resultIssues,
      closedIssues: resultIssues.filter((issue) => issue.statusCategory === "closed"),
      nonClosedIssues: resultIssues.filter((issue) => issue.statusCategory !== "closed"),
      edges: [...edges.values()],
    },
  };
}
