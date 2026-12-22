import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTestDir, createTestDir, runCLI } from "./commands/cli-test-helper";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) cleanupTestDir(dir);
});
function fixture(): string {
  const dir = createTestDir("agentrack-cli-p4-privacy");
  dirs.push(dir);
  return dir;
}

describe("P4 CLI privacy regressions", () => {
  test("invalid session input and malformed stored session history do not echo private values", async () => {
    const dir = fixture();
    const initialized = await runCLI(dir, "init");
    expect(initialized.exitCode).toBe(0);
    const created = await runCLI(dir, "create", "Session owner");
    expect(created.exitCode).toBe(0);
    const issueId = (JSON.parse(created.stdout) as { id: string }).id;

    const privateSessionId = "private-external-session-credential";
    const invalidInput = await runCLI(
      dir,
      "sessions",
      "add",
      issueId,
      "--provider",
      "local-tool",
      "--external-session-id",
      privateSessionId,
      "--uri",
      "not a valid URI",
    );
    expect(invalidInput.exitCode).not.toBe(0);
    expect(invalidInput.stdout).toBe("");
    expect(invalidInput.stderr).not.toContain(privateSessionId);
    expect(invalidInput.stderr).not.toContain("not a valid URI");

    const historyPath = join(dir, ".agentrack", "issues", `${issueId}.json`);
    const history = JSON.parse(readFileSync(historyPath, "utf8"));
    history.push({
      type: "session-reference-added",
      timestamp: "2025-01-03T00:00:00.000Z",
      author: "test",
      content: { reference: { externalSessionId: privateSessionId, uri: "file:///private/session" } },
    });
    writeFileSync(historyPath, JSON.stringify(history));

    const malformedHistory = await runCLI(dir, "sessions", "list", issueId);
    expect(malformedHistory.exitCode).not.toBe(0);
    expect(malformedHistory.stdout).toBe("");
    expect(malformedHistory.stderr).toContain("INVALID_STATE");
    expect(malformedHistory.stderr).not.toContain(privateSessionId);
    expect(malformedHistory.stderr).not.toContain("file:///private/session");
  });
});
