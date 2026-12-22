import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";

const BIN_PATH = join(import.meta.dir, "..", "..", "src", "bin.ts");

describe("CLI config and migration commands", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = join(
      tmpdir(),
      `agentrack-cli-config-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    mkdirSync(cwd, { recursive: true });
  });

  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  async function run(
    ...args: string[]
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const processHandle = spawn({
      cmd: ["bun", "run", BIN_PATH, ...args],
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const stdout = await new Response(processHandle.stdout).text();
    const stderr = await new Response(processHandle.stderr).text();
    return { stdout, stderr, exitCode: await processHandle.exited };
  }

  test("config commands use JSON and return structured validation errors", async () => {
    expect((await run("init")).exitCode).toBe(0);
    const before = JSON.parse((await run("config", "view")).stdout);

    const bad = await run("config", "update", "--json", "[]");
    expect(bad.exitCode).toBe(10);
    expect(JSON.parse(bad.stderr).result).toBe("INVALID_PARAMS");
    expect(JSON.parse((await run("config", "view")).stdout)).toEqual(before);

    const valid = await run(
      "config",
      "update",
      "--json",
      JSON.stringify({ levelStatuses: [{ pending: ["idea"], ready: [], closed: ["closed"] }] }),
    );
    expect(valid.exitCode).toBe(0);
    expect(JSON.parse(valid.stdout)).toEqual({ result: "OK" });
  });

  test("migration command is dry-run unless --apply is explicit", async () => {
    expect((await run("init")).exitCode).toBe(0);
    const result = await run("migrate");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      operation: "dry-run",
      valid: true,
      sourceVersion: 1,
    });
  });

  test("sync-status is local-only JSON and reports uninitialized state as an error", async () => {
    const missing = await run("sync-status");
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stdout).toBe("");
    expect(JSON.parse(missing.stderr).result).toBe("SYNC_STATUS_UNAVAILABLE");

    expect((await run("init")).exitCode).toBe(0);
    const status = await run("sync-status");
    expect(status.exitCode).toBe(0);
    expect(status.stderr).toBe("");
    expect(JSON.parse(status.stdout)).toMatchObject({
      result: "OK",
      remote: "unknown",
      freshness: "unknown",
    });
  });
});
