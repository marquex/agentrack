import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LEVEL_STATUS,
  getLevelName,
  getLevelStatuses,
  getStatusCategory,
  isValidStatus,
  matchesStatusFilter,
  validateConfigurationCompatibility,
  validateLevel,
  validateLevelConfiguration,
} from "../../src/core/level-config";

const NAMED = {
  nestingLevels: ["initiative", "task"],
  levelStatuses: [
    { pending: ["idea"], ready: ["todo", "in-progress"], closed: ["closed"] },
    { pending: ["draft"], ready: ["in_progress", "doing"], closed: ["complete"] },
  ],
};

describe("level configuration domain helpers", () => {
  test("preserves approved default status spellings and categories", () => {
    expect(DEFAULT_LEVEL_STATUS).toEqual({
      pending: ["idea"],
      ready: ["todo", "in-progress", "done"],
      closed: ["closed"],
    });
    expect(getStatusCategory(50, "in-progress", {})).toBe("ready");
    expect(getStatusCategory(50, "in_progress", {})).toBeNull();
  });

  test("uses a single configured status entry as fallback when levels are unnamed", () => {
    const config = { levelStatuses: [{ pending: ["draft"], ready: [], closed: ["archived"] }] };
    expect(validateLevelConfiguration(config)).toEqual([]);
    expect(getLevelStatuses(0, config)).toEqual(getLevelStatuses(999, config));
    expect(getStatusCategory(999, "archived", config)).toBe("closed");
    expect(validateLevel(999, config)).toBeNull();
  });

  test("fails closed for missing status entries and bounded levels without statuses", () => {
    const missingUnnamed = { levelStatuses: [] };
    expect(
      validateLevelConfiguration(missingUnnamed).some((error) =>
        error.includes("exactly one entry"),
      ),
    ).toBe(true);
    expect(() => getLevelStatuses(0, missingUnnamed)).toThrow("No status configuration exists");

    const missingNamed = {
      nestingLevels: ["one", "two"],
      levelStatuses: [{ pending: ["idea"], ready: [], closed: ["closed"] }],
    };
    expect(() => getLevelStatuses(1, missingNamed)).toThrow("No status configuration exists");
    expect(() => getLevelStatuses(1, { nestingLevels: ["one"] })).toThrow("outside the configured");
  });

  test("rejects malformed runtime configuration arrays without throwing", () => {
    const malformedLevels = { nestingLevels: "task" } as never;
    const malformedStatuses = { levelStatuses: { pending: ["idea"] } } as never;
    expect(validateLevelConfiguration(malformedLevels)).toContain(
      "nestingLevels must be an array when configured.",
    );
    expect(validateLevelConfiguration(malformedStatuses)).toContain(
      "levelStatuses must be an array when configured.",
    );
    expect(() =>
      validateLevelConfiguration({ nestingLevels: ["one"], levelStatuses: [null] } as never),
    ).not.toThrow();
    expect(
      validateLevelConfiguration({ nestingLevels: ["one"], levelStatuses: [null] } as never),
    ).toContain("levelStatuses[0] must define pending, ready, and closed arrays.");
  });

  test("validates name uniqueness, required categories and lengths", () => {
    expect(validateLevelConfiguration({ nestingLevels: [] })).toContain(
      "nestingLevels must not be empty when configured.",
    );
    expect(
      validateLevelConfiguration({ nestingLevels: ["task", "task"] }).some((e) =>
        e.includes("duplicate name"),
      ),
    ).toBe(true);
    expect(
      validateLevelConfiguration({
        levelStatuses: [{ pending: [], ready: ["x", "x"], closed: [] }],
      }),
    ).toEqual([
      "levelStatuses[0].pending must contain at least one status.",
      "levelStatuses[0].closed must contain at least one status.",
      "levelStatuses[0] contains duplicate status 'x' across categories.",
    ]);
    expect(
      validateLevelConfiguration({
        nestingLevels: ["one", "two"],
        levelStatuses: [DEFAULT_LEVEL_STATUS],
      })[0],
    ).toContain("exactly 2 entries");
    expect(
      validateLevelConfiguration({
        nestingLevels: ["one"],
        levelStatuses: [DEFAULT_LEVEL_STATUS, DEFAULT_LEVEL_STATUS],
      }),
    ).toHaveLength(1);
  });

  test("enforces bounded configured levels but allows arbitrary unconfigured depth", () => {
    expect(validateLevel(1, NAMED)).toBeNull();
    expect(validateLevel(2, NAMED)).toContain("outside the configured");
    expect(validateLevel(2, {})).toBeNull();
    expect(validateLevel(-1, {})).not.toBeNull();
    expect(validateLevel(1.5, {})).not.toBeNull();
    expect(getLevelName(1, NAMED)).toBe("task");
    expect(getLevelName(9, {})).toBe(9);
  });

  test("looks up statuses by level and separates exact-status from category filters", () => {
    expect(isValidStatus(0, "in-progress", NAMED)).toBe(true);
    expect(getStatusCategory(1, "in_progress", NAMED)).toBe("ready");
    expect(getStatusCategory(0, "in_progress", NAMED)).toBeNull();
    expect(matchesStatusFilter(0, "closed", { status: "closed" }, NAMED)).toBe(true);
    expect(matchesStatusFilter(0, "closed", { statusCategory: "closed" }, NAMED)).toBe(true);
    expect(
      matchesStatusFilter(0, "closed", { status: "ready", statusCategory: "closed" }, NAMED),
    ).toBe(false);
    expect(matchesStatusFilter(1, "in_progress", { statusCategory: "ready" }, NAMED)).toBe(true);
  });

  test("configuration compatibility catches invalid depths, removed statuses and recategorization", () => {
    const issues = [
      { level: 0, status: "idea" },
      { level: 1, status: "in_progress" },
    ];
    expect(validateConfigurationCompatibility(NAMED, issues)).toEqual([]);
    const removed = {
      nestingLevels: ["initiative", "task"],
      levelStatuses: [
        { pending: ["idea"], ready: ["todo"], closed: ["closed"] },
        { pending: ["draft"], ready: ["doing"], closed: ["complete"] },
      ],
    };
    expect(
      validateConfigurationCompatibility(removed, issues).some((error) =>
        error.includes("in_progress"),
      ),
    ).toBe(true);
    const recategorized = {
      ...NAMED,
      levelStatuses: [
        NAMED.levelStatuses[0],
        { pending: ["draft", "in_progress"], ready: ["doing"], closed: ["complete"] },
      ],
    };
    expect(
      validateConfigurationCompatibility(recategorized, issues, NAMED).some((error) =>
        error.includes("changes category"),
      ),
    ).toBe(true);
    expect(
      validateConfigurationCompatibility({ nestingLevels: ["only"] }, [
        { level: 1, status: "idea" },
      ]).some((error) => error.includes("outside the configured")),
    ).toBe(true);
  });
});
