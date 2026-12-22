import { describe, expect, test } from "bun:test";
import {
  computeMilestoneStatus,
  getMilestoneRemainingWork,
  type RemainingWorkDependency,
  type RemainingWorkIssue,
} from "../../src/core/milestone-domain";

const issue = (
  id: string,
  statusCategory: RemainingWorkIssue["statusCategory"] = "ready",
): RemainingWorkIssue => ({
  id,
  title: id.toUpperCase(),
  level: 1,
  status: statusCategory === "closed" ? "discarded" : "in-progress",
  statusCategory,
});
const edge = (
  blockedId: string,
  blockerId: string,
  resolution: RemainingWorkDependency["resolution"] = "active",
): RemainingWorkDependency => ({
  blockedId,
  blockerId,
  resolution,
});

describe("milestone-domain", () => {
  test("computes idea when trigger or target date is absent", () => {
    expect(
      computeMilestoneStatus({ targetCompletionDate: "2030-01-02", triggerIssueId: null }),
    ).toBe("idea");
    expect(computeMilestoneStatus({ triggerIssueId: "i1", triggerStatusCategory: "closed" })).toBe(
      "idea",
    );
  });

  test("closed-category statuses complete and reopening returns a goal", () => {
    const base = { triggerIssueId: "i1", targetCompletionDate: "2030-01-02" };
    expect(computeMilestoneStatus({ ...base, triggerStatusCategory: "closed" })).toBe("completed");
    expect(computeMilestoneStatus({ ...base, triggerStatusCategory: "ready" })).toBe("goal");
    expect(computeMilestoneStatus({ ...base, triggerStatusCategory: "pending" })).toBe("goal");
  });

  test("returns explicit empty NO_TRIGGER graph", () => {
    expect(getMilestoneRemainingWork({ issues: [], dependencies: [] })).toEqual({
      ok: true,
      graph: {
        reason: "NO_TRIGGER",
        issues: [],
        closedIssues: [],
        nonClosedIssues: [],
        edges: [],
      },
    });
  });

  test("traverses active blockers, retains resolved edges and partitions closed issues", () => {
    const result = getMilestoneRemainingWork({
      triggerIssueId: "trigger",
      issues: [issue("trigger"), issue("shared", "closed"), issue("leaf"), issue("resolved-only")],
      dependencies: [
        edge("trigger", "shared"),
        edge("trigger", "leaf"),
        edge("leaf", "shared"),
        edge("trigger", "resolved-only", "resolved"),
        edge("trigger", "shared"),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.graph.issues.map(({ id }) => id)).toEqual(["trigger", "shared", "leaf"]);
    expect(result.graph.closedIssues.map(({ id }) => id)).toEqual(["shared"]);
    expect(result.graph.nonClosedIssues.map(({ id }) => id)).toEqual(["trigger", "leaf"]);
    expect(result.graph.edges).toHaveLength(4);
    expect(result.graph.edges).toContainEqual(edge("trigger", "resolved-only", "resolved"));
  });

  test("reports missing trigger and blocker references", () => {
    expect(
      getMilestoneRemainingWork({ triggerIssueId: "missing", issues: [], dependencies: [] }),
    ).toEqual({
      ok: false,
      errors: [{ code: "MISSING_TRIGGER_ISSUE", issueId: "missing" }],
    });
    const result = getMilestoneRemainingWork({
      triggerIssueId: "trigger",
      issues: [issue("trigger")],
      dependencies: [edge("trigger", "missing")],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({
      code: "MISSING_ISSUE_REFERENCE",
      issueId: "missing",
      edge: edge("trigger", "missing"),
    });
  });

  test("reports active cycles", () => {
    const result = getMilestoneRemainingWork({
      triggerIssueId: "a",
      issues: [issue("a"), issue("b")],
      dependencies: [edge("a", "b"), edge("b", "a")],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(
      result.errors.some((error) => error.code === "CYCLE" && error.issueIds.join(",") === "a,b,a"),
    ).toBe(true);
  });
});
