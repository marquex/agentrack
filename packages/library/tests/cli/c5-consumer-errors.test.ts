import { afterEach, describe, expect, test } from "bun:test";
import { cleanupTestDir, createTestDir, runCLI } from "./commands/cli-test-helper";

const dirs: string[] = [];
function fixture(): string {
  const dir = createTestDir("agentrack-c5-consumer-errors");
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) cleanupTestDir(dir);
});

function errorPayload(stderr: string): { result: string; message: string } {
  const payload = JSON.parse(stderr) as { result: string; message: string };
  expect(typeof payload.message).toBe("string");
  expect(payload.message.trim().length).toBeGreaterThan(0);
  return payload;
}

describe("C5 CLI consumer errors are process failures", () => {
  test("new-model roadmap read reports the returned error instead of success JSON", async () => {
    const dir = fixture();
    expect((await runCLI(dir, "init")).exitCode).toBe(0);
    const result = await runCLI(dir, "roadmaps", "view", "00000000-0000-4000-8000-000000000000");
    expect(result.exitCode).toBe(5);
    expect(result.stdout).toBe("");
    expect(errorPayload(result.stderr)).toMatchObject({ result: "NOT_FOUND" });
    expect(errorPayload(result.stderr).message.length).toBeGreaterThan(0);
  });

  test("configuration view errors use stderr and nonzero exit when uninitialized", async () => {
    const result = await runCLI(fixture(), "config", "view");
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(errorPayload(result.stderr)).toMatchObject({ result: "NOT_INITIALIZED" });
  });

  test("configuration validation errors use stderr and nonzero exit", async () => {
    const dir = fixture();
    expect((await runCLI(dir, "init")).exitCode).toBe(0);
    const result = await runCLI(dir, "config", "update", "--json", "[]");
    expect(result.exitCode).toBe(10);
    expect(result.stdout).toBe("");
    expect(errorPayload(result.stderr)).toMatchObject({ result: "INVALID_PARAMS" });
  });

  test("relationship cycle errors are not mistaken for a successful mutation", async () => {
    const dir = fixture();
    expect((await runCLI(dir, "init")).exitCode).toBe(0);
    const first = await runCLI(dir, "create", "first");
    const second = await runCLI(dir, "create", "second");
    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    const firstId = (JSON.parse(first.stdout) as { id: string }).id;
    const secondId = (JSON.parse(second.stdout) as { id: string }).id;

    const valid = await runCLI(dir, "blockages", "add", firstId, "--by", secondId);
    expect(valid.exitCode).toBe(0);
    const cycle = await runCLI(dir, "blockages", "add", secondId, "--by", firstId);
    expect(cycle.exitCode).toBe(11);
    expect(cycle.stdout).toBe("");
    expect(errorPayload(cycle.stderr)).toMatchObject({ result: "BLOCKAGE_CYCLE" });
  });

  test("migration precondition failure uses stderr and nonzero exit", async () => {
    const result = await runCLI(fixture(), "migrate");
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(errorPayload(result.stderr)).toMatchObject({ result: "NOT_INITIALIZED" });
  });

  test("explicit sync failures are emitted as errors, not local success results", async () => {
    const dir = fixture();
    expect((await runCLI(dir, "init")).exitCode).toBe(0);
    for (const command of ["pull", "push"]) {
      const result = await runCLI(dir, command);
      expect(result.exitCode).toBe(13);
      expect(result.stdout).toBe("");
      expect(errorPayload(result.stderr)).toMatchObject({ result: "NOT_A_GIT_REPO" });
    }
  });
});
