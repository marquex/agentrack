import { describe, expect, test } from "bun:test";
import { isNonClosedStatus, statusCategory, statusesAt } from "../src/lib/issue-workflow";
import type { ConfigFile } from "../src/types";

const config: ConfigFile = {
  auth: { mode: "open", defaultUser: "local" },
  nestingLevels: ["Project", "Task"],
  levelStatuses: [
    { pending: ["queued"], ready: ["active"], closed: ["finished"] },
    { pending: ["active"], ready: ["queued"], closed: ["finished"] },
  ],
};

describe("configured issue workflow filters", () => {
  test("default Open includes pending and ready, and excludes closed", () => {
    expect(isNonClosedStatus(config, 0, "queued")).toBe(true);
    expect(isNonClosedStatus(config, 0, "active")).toBe(true);
    expect(isNonClosedStatus(config, 0, "finished")).toBe(false);
  });

  test("the same status name is classified using each issue's level", () => {
    expect(statusCategory(config, 0, "active")).toBe("ready");
    expect(statusCategory(config, 1, "active")).toBe("pending");
    expect(statusCategory(config, 0, "queued")).toBe("pending");
    expect(statusCategory(config, 1, "queued")).toBe("ready");
  });

  test("defaults apply only to a fetched config with no level statuses", () => {
    expect(statusesAt(undefined, 0)).toBeNull();
    expect(isNonClosedStatus(undefined, 0, "idea")).toBe(false);
    expect(isNonClosedStatus({ auth: config.auth }, 0, "idea")).toBe(true);
    expect(isNonClosedStatus({ auth: config.auth }, 0, "in-progress")).toBe(true);
  });
});
