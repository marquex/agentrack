/**
 * E2E: the former `next` command is intentionally not registered.
 */
import { describe, expect, test } from "bun:test";
import { runAgt } from "./setup";

describe("E2E: removed next command", () => {
  test("help omits next and directs users toward filtered list", async () => {
    const result = await runAgt(["--help"], process.cwd());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("next");
    expect(result.stdout).toContain("list");
    const listHelp = await runAgt(["list", "--help"], process.cwd());
    expect(listHelp.stdout).toContain("--assignee");
    expect(listHelp.stdout).toContain("--status-category");

    const unknown = await runAgt(["next", "alice"], process.cwd());
    expect(unknown.exitCode).not.toBe(0);
    expect(unknown.stdout).toBe("");
  });
});
