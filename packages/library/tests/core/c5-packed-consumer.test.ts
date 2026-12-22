import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const libraryRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

describe("packed public declarations", () => {
  test("a disposable TypeScript consumer compiles against the generated npm package", async () => {
    const temp = await mkdtemp(join(tmpdir(), "agentrack-packed-consumer-"));
    try {
      execFileSync("bun", ["run", "build"], { cwd: libraryRoot, stdio: "pipe" });
      const packOutput = execFileSync("npm", ["pack", "--silent", "--pack-destination", temp], {
        cwd: libraryRoot,
        encoding: "utf8",
      }).trim();
      const tarball = join(temp, packOutput);
      const packageDir = join(temp, "consumer", "node_modules", "agentrack");
      await mkdir(packageDir, { recursive: true });
      execFileSync("tar", ["-xzf", tarball, "--strip-components=1", "-C", packageDir]);

      const consumerDir = join(temp, "consumer");
      await writeFile(join(consumerDir, "consumer.ts"), `
import {
  AgentrackError, SyncStatusStore, Tracker, applyMigration, normalizeBranchName,
  type CreateParams, type ListResult, type RoadmapRecord, type SyncStatus,
} from "agentrack";

const tracker = new Tracker(".");
const params: CreateParams = { title: "consumer", status: "idea" };
const list: Promise<ListResult> = tracker.list();
const error = new AgentrackError("INVALID_PARAMS", "invalid", 10);
const branch = normalizeBranchName("consumer");
const statusStore = new SyncStatusStore(".", "_agentrack");
const migration = applyMigration(".");
let roadmap: RoadmapRecord | undefined;
let status: SyncStatus | undefined;
void [params, list, error, branch, statusStore, migration, roadmap, status];
// Public operational results narrow to the error class instead of being mistaken for success.
async function check(): Promise<void> {
  const result = await tracker.view("agt-example" as never);
  if (result instanceof AgentrackError) console.error(result.result, result.message, result.exitCode);
  else console.log(result.title);
}
void check;
`);
      await writeFile(join(consumerDir, "tsconfig.json"), JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          skipLibCheck: false,
          noEmit: true,
        },
        files: ["consumer.ts"],
      }, null, 2));
      const tsc = join(libraryRoot, "node_modules", ".bin", "tsc");
      execFileSync(tsc, ["--project", join(consumerDir, "tsconfig.json")], { cwd: consumerDir, stdio: "pipe" });
      const declarations = await readFile(join(packageDir, "dist", "index.d.ts"), "utf8");
      expect(declarations).toContain("declare class Tracker");
      expect(declarations).toContain("type ListResult");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 120_000);
});
