import { describe, expect, test } from "bun:test";
import {
  preflightMigration,
  type MigrationPreflightInput,
} from "../../src/core/migration-preflight";

const issue = (id: string, parentId: string | null = null, status = "idea") => ({
  id,
  parentId,
  status,
});
const dependency = (blockerId: string, blockedId: string, status = "active") => ({
  blockerId,
  blockedId,
  status,
});

describe("pure migration preflight", () => {
  test("derives arbitrary multi-depth levels deterministically and preserves inputs", () => {
    const input: MigrationPreflightInput = {
      issues: [
        issue("task", "phase", "in-progress"),
        issue("root"),
        issue("phase", "epic"),
        issue("epic", "root"),
      ],
      dependencies: [],
    };
    const before = structuredClone(input);
    expect(preflightMigration(input)).toEqual({
      levels: [
        { issueId: "task", level: 3 },
        { issueId: "root", level: 0 },
        { issueId: "phase", level: 2 },
        { issueId: "epic", level: 1 },
      ],
      diagnostics: [],
      valid: true,
    });
    expect(input).toEqual(before);
    expect(preflightMigration(input)).toEqual(preflightMigration(input));
  });

  test("reports all invalid graph data without dropping issue records", () => {
    const result = preflightMigration({
      issues: [
        issue("dup"),
        issue("dup"),
        issue("orphan", "missing"),
        issue("cycle-a", "cycle-b"),
        issue("cycle-b", "cycle-a"),
        issue("bad-parent", "  "),
        issue("bad-status", null, "in_progress"),
      ],
      dependencies: [
        dependency("dep-a", "dep-b"),
        dependency("dep-b", "dep-a"),
        dependency("missing", "dup"),
        dependency("dup", "dup", "unknown"),
        dependency(" ", "dup"),
      ],
    });
    expect(result.levels).toHaveLength(7);
    expect(result.levels.filter((entry) => entry.issueId === "dup")).toHaveLength(2);
    expect(result.levels.find((entry) => entry.issueId === "orphan")?.level).toBeNull();
    expect(
      result.levels
        .filter((entry) => entry.issueId.startsWith("cycle-"))
        .every((entry) => entry.level === null),
    ).toBe(true);
    for (const code of [
      "DUPLICATE_ISSUE_ID",
      "MISSING_PARENT",
      "PARENT_CYCLE",
      "MALFORMED_PARENT_REFERENCE",
      "INVALID_STATUS",
      "MISSING_DEPENDENCY_ISSUE",
      "INVALID_DEPENDENCY_STATUS",
      "MALFORMED_DEPENDENCY_REFERENCE",
      "ACTIVE_DEPENDENCY_CYCLE",
    ])
      expect(result.diagnostics.some((diagnostic) => diagnostic.code === code)).toBe(true);
    expect(result.valid).toBe(false);
  });

  test("preserves existing status spelling rather than substituting underscore variants", () => {
    const exact = preflightMigration({
      issues: [issue("hyphen", null, "in-progress")],
      dependencies: [],
    });
    const underscore = preflightMigration({
      issues: [issue("underscore", null, "in_progress")],
      dependencies: [],
    });
    expect(exact.diagnostics).toEqual([]);
    expect(underscore.diagnostics.map((item) => item.code)).toEqual(["INVALID_STATUS"]);
  });

  test("validates malformed and incompatible configuration", () => {
    const malformed = preflightMigration({
      issues: [issue("root")],
      dependencies: [],
      configuration: { nestingLevels: ["root"], levelStatuses: [] },
    });
    expect(malformed.diagnostics.some((item) => item.code === "INVALID_CONFIGURATION")).toBe(true);
    expect(() =>
      preflightMigration({
        issues: [issue("root")],
        dependencies: [],
        configuration: { nestingLevels: "not-an-array" } as never,
      }),
    ).not.toThrow();
    const tooDeep = preflightMigration({
      issues: [issue("root"), issue("child", "root")],
      dependencies: [],
      configuration: { nestingLevels: ["root"] },
    });
    expect(tooDeep.diagnostics.some((item) => item.code === "INVALID_CONFIGURATION")).toBe(true);
  });

  test("retains shared dependency edges without treating a diamond as a cycle", () => {
    const input = {
      issues: [issue("root"), issue("left"), issue("right"), issue("shared")],
      dependencies: [
        dependency("root", "left"),
        dependency("root", "right"),
        dependency("left", "shared"),
        dependency("right", "shared"),
      ],
    };
    const before = structuredClone(input);
    const result = preflightMigration(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.valid).toBe(true);
    expect(input.dependencies).toHaveLength(4);
    expect(input).toEqual(before);
  });

  test("reports malformed event references rather than silently ignoring event data", () => {
    const result = preflightMigration({
      issues: [
        { ...issue("child", "root"), events: [{ type: "update", parentId: "  " }] },
        issue("root"),
      ],
      dependencies: [],
    });
    expect(result.diagnostics.some((item) => item.code === "MALFORMED_EVENT_REFERENCE")).toBe(true);
  });
});
