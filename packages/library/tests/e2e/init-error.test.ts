import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";

const BIN_PATH = join(import.meta.dir, "..", "..", "src", "bin.ts");
const testDirs: string[] = [];

function disposableDir(): string {
  const path = mkdtempSync(join(tmpdir(), "agentrack-init-e2e-"));
  testDirs.push(path);
  return path;
}

afterEach(() => {
  for (const path of testDirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

async function runInit(cwd: string): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = spawn({
    cmd: ["bun", "run", BIN_PATH, "init"],
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { stdout, stderr, exitCode: await proc.exited };
}

describe("plain init CLI errors", () => {
  test("repeated init fails on stderr and preserves existing tracker data", async () => {
    const cwd = disposableDir();
    const first = await runInit(cwd);
    expect(first.exitCode).toBe(0);
    expect(first.stderr).toBe("");
    expect(JSON.parse(first.stdout).result).toBe("OK");

    const configPath = join(cwd, ".agentrack", "config.json");
    const originalConfig = readFileSync(configPath, "utf8");
    const second = await runInit(cwd);

    expect(second.exitCode).toBe(15);
    expect(second.stdout).toBe("");
    expect(JSON.parse(second.stderr)).toMatchObject({ result: "INVALID_STATE" });
    expect(readFileSync(configPath, "utf8")).toBe(originalConfig);
  });

  test("inoperable tracker destination fails on stderr without replacing it", async () => {
    const cwd = disposableDir();
    const destination = join(cwd, ".agentrack");
    const sentinel = "preserve this non-directory destination\n";
    writeFileSync(destination, sentinel);

    const result = await runInit(cwd);

    expect(result.exitCode).toBe(15);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({ result: "INVALID_STATE" });
    expect(existsSync(destination)).toBe(true);
    expect(readFileSync(destination, "utf8")).toBe(sentinel);
  });
});
