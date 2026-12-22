import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  createEphemeralDir,
  parseJson,
  rmEphemeralDir,
  runAgt,
  uniqueBranch,
} from "./setup";

export interface TwoCloneFixture {
  root: string;
  remote: string;
  cloneA: string;
  cloneB: string;
  branch: string;
  trackerDir(clone: string): string;
  dispose(): void;
}

/** A disposable local bare remote shared by two independently initialized clones. */
export async function createTwoCloneFixture(): Promise<TwoCloneFixture> {
  const root = createEphemeralDir("agt-sync-characterization-");
  const remote = join(root, "remote.git");
  const cloneA = join(root, "clone-a");
  const cloneB = join(root, "clone-b");
  const branch = uniqueBranch("sync-characterization");
  execFileSync("git", ["init", cloneA], { cwd: root, stdio: "pipe" });
  git(cloneA, ["config", "user.name", "agt-e2e"]);
  git(cloneA, ["config", "user.email", "agt-e2e@localhost"]);
  git(cloneA, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(cloneA, ["commit", "--allow-empty", "-m", "bootstrap"]);
  execFileSync("git", ["init", "--bare", remote], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: cloneA, stdio: "pipe" });

  const initialized = await runAgt(["init", "--branch", branch], cloneA);
  if (!initialized.stdout.trim()) {
    rmEphemeralDir(root);
    throw new Error(`clone A init produced no JSON (exit ${initialized.exitCode}): ${initialized.stderr}`);
  }
  const initResult = parseJson(initialized.stdout);
  if (initialized.exitCode !== 0 || initResult.result !== "OK") {
    rmEphemeralDir(root);
    throw new Error(`clone A init failed: ${initialized.stderr || initialized.stdout}`);
  }
  const published = await runAgt(["push"], cloneA);
  if (published.exitCode !== 0) {
    rmEphemeralDir(root);
    throw new Error(`initial tracker push failed: ${published.stderr || published.stdout}`);
  }

  execFileSync("git", ["clone", cloneA, cloneB], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "agt-e2e"], { cwd: cloneB, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "agt-e2e@localhost"], { cwd: cloneB, stdio: "pipe" });
  const joined = await runAgt(["init", "--branch", branch], cloneB);
  if (!joined.stdout.trim()) {
    rmEphemeralDir(root);
    throw new Error(`clone B init produced no JSON (exit ${joined.exitCode}): ${joined.stderr}`);
  }
  const joinResult = parseJson(joined.stdout);
  if (joined.exitCode !== 0 || joinResult.result !== "OK") {
    rmEphemeralDir(root);
    throw new Error(`clone B init failed: ${joined.stderr || joined.stdout}`);
  }

  return {
    root,
    remote,
    cloneA,
    cloneB,
    branch,
    trackerDir: (clone) => join(clone, `.${branch.replace(/^_/, "")}`),
    dispose: () => rmEphemeralDir(root),
  };
}

export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
}
