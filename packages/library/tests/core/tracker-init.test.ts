import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync, realpathSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initializePlainTracker } from "../../src/core/tracker-init";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agt-init-"));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const validFiles: Record<string, string> = {
  "config.json": '{"auth":{"mode":"open","defaultUser":"anonymous"}}\n',
  "index.json": '{"open":[],"closed":[],"childrenOf":{}}\n',
  "dependencies.json": '{"blockedBy":{},"blocks":{}}\n',
  "users.json": '{"users":[]}\n',
  "mentions.json": '{}\n',
};
function makeValidTracker(path: string) {
  mkdirSync(path);
  mkdirSync(join(path, "issues"));
  for (const [name, content] of Object.entries(validFiles)) writeFileSync(join(path, name), content);
}

describe("initializePlainTracker", () => {
  test("publishes a complete tracker atomically, creating missing parents", async () => {
    const root = fixture();
    const path = join(root, "nested", "tracker");
    const result = await initializePlainTracker(path);
    expect(result).toEqual({ result: "created", path: join(realpathSync(dirname(path)), "tracker") });
    expect((await initializePlainTracker(path)).result).toBe("already-initialized");
    for (const [name, content] of Object.entries(validFiles)) {
      expect(readFileSync(join(path, name), "utf8")).toBe(`${JSON.stringify(JSON.parse(content), null, 2)}\n`);
    }
    expect(existsSync(join(path, "issues"))).toBe(true);
  });

  test("does not replace a pre-existing empty directory", async () => {
    const root = fixture();
    const path = join(root, "tracker");
    mkdirSync(path);
    const result = await initializePlainTracker(path);
    expect(result.result).toBe("incomplete");
    expect(existsSync(path)).toBe(true);
    expect(readdirSync(path)).toEqual([]);
  });

  test("does not follow or replace a tracker-path symlink or regular file", async () => {
    const root = fixture();
    const outside = join(root, "outside");
    const link = join(root, "tracker-link");
    mkdirSync(outside);
    writeFileSync(join(outside, "owned"), "preserve me");
    symlinkSync(outside, link, "dir");
    const linkResult = await initializePlainTracker(link);
    expect(linkResult.result).toBe("incomplete");
    expect(readFileSync(join(outside, "owned"), "utf8")).toBe("preserve me");
    expect(existsSync(join(outside, "config.json"))).toBe(false);

    const file = join(root, "regular-file");
    writeFileSync(file, "untouched");
    expect((await initializePlainTracker(file)).result).toBe("incomplete");
    expect(readFileSync(file, "utf8")).toBe("untouched");
  });

  test("detects incomplete data and preserves every existing byte", async () => {
    const root = fixture();
    const path = join(root, ".agentrack");
    mkdirSync(path);
    writeFileSync(join(path, "config.json"), "user-owned\n");
    const result = await initializePlainTracker(path);
    expect(result.result).toBe("incomplete");
    expect(result.result === "incomplete" && result.invalid).toContain("config.json");
    expect(readFileSync(join(path, "config.json"), "utf8")).toBe("user-owned\n");
    expect(existsSync(join(path, "index.json"))).toBe(false);
  });

  test("recognizes structurally valid edited files without overwriting", async () => {
    const root = fixture();
    const path = join(root, "tracker");
    makeValidTracker(path);
    writeFileSync(join(path, "config.json"), '{"auth":{"mode":"custom","defaultUser":"alice"},"extra":1}\n');
    expect((await initializePlainTracker(path)).result).toBe("already-initialized");
    expect(readFileSync(join(path, "config.json"), "utf8")).toContain('"extra":1');
  });

  test("rejects parseable JSON with an invalid tracker shape", async () => {
    const root = fixture();
    const path = join(root, "tracker");
    makeValidTracker(path);
    writeFileSync(join(path, "index.json"), '{"open":"not-an-array","closed":[],"childrenOf":{}}');
    const result = await initializePlainTracker(path);
    expect(result.result).toBe("incomplete");
    expect(result.result === "incomplete" && result.invalid).toContain("index.json");
  });

  test("canonicalizes symlinked real parents", async () => {
    const root = fixture();
    const real = join(root, "real");
    const alias = join(root, "alias");
    mkdirSync(real);
    symlinkSync(real, alias, "dir");
    const path = join(alias, "tracker");
    expect(await initializePlainTracker(path)).toEqual({ result: "created", path: join(realpathSync(real), "tracker") });
    expect(existsSync(join(alias, "tracker", "config.json"))).toBe(true);
  });

  test("coordinates independent OS processes and publishes exactly one tracker", async () => {
    const root = fixture();
    const path = join(root, "tracker");
    const modulePath = join(import.meta.dir, "../../src/core/tracker-init.ts");
    const source = `import { initializePlainTracker } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(await initializePlainTracker(${JSON.stringify(path)})));`;
    const run = () => new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", source], { stdio: ["ignore", "pipe", "pipe"] });
      let out = ""; let err = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve(out.trim()) : reject(new Error(err)));
    });
    const output = await Promise.all([run(), run()]);
    expect(output.map((value) => JSON.parse(value).result).sort()).toEqual(["already-initialized", "created"]);
    expect((await initializePlainTracker(path)).result).toBe("already-initialized");
  });
});
