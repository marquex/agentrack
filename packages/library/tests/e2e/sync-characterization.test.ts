import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  parseJson,
  runAgt,
} from "./setup";
import { createTwoCloneFixture, git } from "./sync-characterization-fixtures";

describe("E2E: explicit Git sync characterization", () => {
  test("push in one clone and pull in another transfers tracker data", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      const created = await runAgt(["create", "from clone A"], fixture.cloneA);
      expect(created.exitCode).toBe(0);
      const id = parseJson(created.stdout).id;
      const pushed = await runAgt(["push"], fixture.cloneA);
      expect(pushed.exitCode).toBe(0);
      expect(parseJson(pushed.stdout).synced).toBe(true);

      const pulled = await runAgt(["pull"], fixture.cloneB);
      expect(pulled.exitCode).toBe(0);
      expect(parseJson(pulled.stdout).updated).toBe(true);
      expect(readFileSync(`${fixture.trackerDir(fixture.cloneB)}/issues/${id}.json`, "utf8")).toContain("from clone A");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("independent edits can conflict in Git's shared index file; no semantic merge is promised", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      expect((await runAgt(["create", "independent A"], fixture.cloneA)).exitCode).toBe(0);
      expect((await runAgt(["create", "independent B"], fixture.cloneB)).exitCode).toBe(0);
      expect((await runAgt(["push"], fixture.cloneA)).exitCode).toBe(0);

      const pulled = await runAgt(["pull"], fixture.cloneB);
      // Git decides whether text-level reconciliation is possible. This fixture's
      // independently rewritten index.json currently conflicts; the CLI surfaces it.
      expect(pulled.exitCode).not.toBe(0);
      expect(parseJson(pulled.stderr).result).toBe("PULL_FAILED");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("without a remote, push reports synced but pull fails", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      git(fixture.cloneA, ["remote", "remove", "origin"]);
      expect((await runAgt(["create", "local only"], fixture.cloneA)).exitCode).toBe(0);
      const pushed = await runAgt(["push"], fixture.cloneA);
      expect(pushed.exitCode).toBe(0);
      expect(parseJson(pushed.stdout).synced).toBe(true);

      const pulled = await runAgt(["pull"], fixture.cloneA);
      expect(pulled.exitCode).not.toBe(0);
      expect(parseJson(pulled.stderr).result).toBe("PULL_FAILED");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("failed push leaves the local commit while reporting PUSH_FAILED", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      expect((await runAgt(["create", "locally committed"], fixture.cloneA)).exitCode).toBe(0);
      git(fixture.cloneA, ["remote", "set-url", "origin", `${fixture.root}/missing-remote.git`]);
      const pushed = await runAgt(["push"], fixture.cloneA);
      expect(pushed.exitCode).not.toBe(0);
      expect(parseJson(pushed.stderr).result).toBe("PUSH_FAILED");
      expect(git(fixture.trackerDir(fixture.cloneA), ["status", "--porcelain"]).trim()).toBe("");
      expect(git(fixture.trackerDir(fixture.cloneA), ["rev-list", "--count", "@{upstream}..HEAD"]).trim()).toBe("1");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("pull with a dirty conflicting issue file fails without discarding the local edit", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      const created = await runAgt(["create", "shared baseline"], fixture.cloneA);
      expect(created.exitCode).toBe(0);
      const id = parseJson(created.stdout).id;
      expect((await runAgt(["push"], fixture.cloneA)).exitCode).toBe(0);
      expect((await runAgt(["pull"], fixture.cloneB)).exitCode).toBe(0);

      const issuePathA = `${fixture.trackerDir(fixture.cloneA)}/issues/${id}.json`;
      const issuePathB = `${fixture.trackerDir(fixture.cloneB)}/issues/${id}.json`;
      const localEdit = readFileSync(issuePathB, "utf8").replace("shared baseline", "dirty local edit");
      await Bun.write(issuePathB, localEdit);
      const remoteEdit = await runAgt(["update", id, "--title", "remote edit"], fixture.cloneA);
      expect(remoteEdit.exitCode).toBe(0);
      expect((await runAgt(["push"], fixture.cloneA)).exitCode).toBe(0);

      const pull = await runAgt(["pull"], fixture.cloneB);
      expect(pull.exitCode).not.toBe(0);
      expect(parseJson(pull.stderr).result).toBe("PULL_FAILED");
      expect(readFileSync(issuePathB, "utf8")).toContain("dirty local edit");
      expect(readFileSync(issuePathA, "utf8")).toContain("remote edit");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("independent clones can create a jointly invalid cycle; Git conflict is not semantic validation", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      const first = await runAgt(["create", "cycle node one"], fixture.cloneA);
      const second = await runAgt(["create", "cycle node two"], fixture.cloneA);
      expect(first.exitCode).toBe(0);
      expect(second.exitCode).toBe(0);
      const one = parseJson(first.stdout).id;
      const two = parseJson(second.stdout).id;
      expect((await runAgt(["push"], fixture.cloneA)).exitCode).toBe(0);
      expect((await runAgt(["pull"], fixture.cloneB)).exitCode).toBe(0);

      const edgeA = await runAgt(["blockages", "add", one, "--by", two], fixture.cloneA);
      const edgeB = await runAgt(["blockages", "add", two, "--by", one], fixture.cloneB);
      expect(edgeA.exitCode).toBe(0);
      expect(edgeB.exitCode).toBe(0);
      expect((await runAgt(["push"], fixture.cloneA)).exitCode).toBe(0);

      const pull = await runAgt(["pull"], fixture.cloneB);
      expect(pull.exitCode).not.toBe(0);
      expect(parseJson(pull.stderr).result).toBe("PULL_FAILED");
      // Each local transaction was valid; pull reports a Git-level conflict and
      // does not claim that cross-clone graph semantics were evaluated.
      expect(git(fixture.trackerDir(fixture.cloneB), ["status", "--porcelain"]).trim()).not.toBe("");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("external Git commit in the tracker worktree is published by explicit push", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      const tracker = fixture.trackerDir(fixture.cloneA);
      await Bun.write(`${tracker}/external-note.txt`, "written outside the library\n");
      git(tracker, ["add", "external-note.txt"]);
      git(tracker, ["commit", "-m", "external Git change"]);

      const pushed = await runAgt(["push"], fixture.cloneA);
      expect(pushed.exitCode).toBe(0);
      expect(parseJson(pushed.stdout).published).toBe(true);
      const commit = git(fixture.trackerDir(fixture.cloneA), ["rev-parse", "HEAD"]).trim();
      expect(git(fixture.remote, ["cat-file", "-e", `${commit}^{commit}`]).trim()).toBe("");
      expect(git(fixture.trackerDir(fixture.cloneA), ["show", `${commit}:external-note.txt`]).trim()).toBe("written outside the library");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });

  test("failed pull from an unavailable local remote reports PULL_FAILED", async () => {
    const fixture = await createTwoCloneFixture();
    try {
      git(fixture.cloneB, ["remote", "set-url", "origin", `${fixture.root}/missing-remote.git`]);
      const pulled = await runAgt(["pull"], fixture.cloneB);
      expect(pulled.exitCode).not.toBe(0);
      expect(parseJson(pulled.stderr).result).toBe("PULL_FAILED");
    } finally {
      fixture.dispose();
    }
  }, { timeout: 120000 });
});
