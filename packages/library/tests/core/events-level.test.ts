import { describe, expect, test } from "bun:test";
import { computeState } from "../../src/core/events";
import type { ConfigFile, Event, IssueStatus, LevelAssignedEvent } from "../../src/types";

describe("level and configurable status foundational types", () => {
  test("configuration supports optional named levels and custom statuses", () => {
    const config: ConfigFile = {
      auth: { mode: "open", defaultUser: "anonymous" },
      nestingLevels: ["initiative", "task"],
      levelStatuses: [
        { pending: ["idea"], ready: ["planned"], closed: ["complete"] },
        { pending: ["draft"], ready: ["in_progress"], closed: ["archived"] },
      ],
    };
    const customStatus: IssueStatus = "in_progress";

    expect(config.nestingLevels).toEqual(["initiative", "task"]);
    expect(config.levelStatuses?.[1].ready).toContain(customStatus);
  });

  test("legacy event histories remain readable without a level", () => {
    const events: Event[] = [
      { type: "creation", timestamp: "2025-01-01T00:00:00Z", author: "alice" },
      {
        type: "update",
        timestamp: "2025-01-01T00:01:00Z",
        author: "alice",
        content: { status: "in_progress" },
      },
    ];

    const issue = computeState(events, "issue-1");
    expect(issue.status).toBe("in_progress");
    expect(issue.level).toBeUndefined();
    expect(issue.createdAt).toBe("2025-01-01T00:00:00Z");
    expect(issue.updatedAt).toBe("2025-01-01T00:01:00Z");
  });

  test("rejects malformed or negative level-assigned metadata", () => {
    for (const level of [-1, 1.5, Number.NaN]) {
      const events: Event[] = [
        {
          type: "level-assigned",
          timestamp: "2025-01-01T00:00:00Z",
          author: "system",
          content: { level },
        },
      ];
      expect(() => computeState(events, "issue-1")).toThrow(
        "level must be a non-negative integer",
      );
    }

    const malformedEvent = {
      type: "level-assigned",
      timestamp: "2025-01-01T00:00:00Z",
      author: "system",
      content: { level: "one" },
    } as unknown as Event;
    expect(() => computeState([malformedEvent], "issue-1")).toThrow(
      "level must be a non-negative integer",
    );
  });

  test("replays the explicit level-assigned migration event", () => {
    const assignment: LevelAssignedEvent = {
      type: "level-assigned",
      timestamp: "2025-01-01T00:02:00Z",
      author: "system",
      content: { level: 2 },
    };
    const events: Event[] = [
      { type: "creation", timestamp: "2025-01-01T00:00:00Z", author: "alice" },
      {
        type: "update",
        timestamp: "2025-01-01T00:01:00Z",
        author: "alice",
        content: { title: "Task" },
      },
      assignment,
    ];

    const issue = computeState(events, "issue-1");
    expect(issue.level).toBe(2);
    expect(issue.createdAt).toBe("2025-01-01T00:00:00Z");
    expect(issue.createdBy).toBe("alice");
    expect(issue.updatedAt).toBe(assignment.timestamp);
  });
});
