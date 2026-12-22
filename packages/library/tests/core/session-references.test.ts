import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { computeSessionReferences, SessionReferencesService } from "../../src/core/session-references";

const roots: string[] = [];
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "agentrack-session-refs-")); roots.push(dir);
  await mkdir(join(dir, "issues"), { recursive: true });
  await writeFile(join(dir, "config.json"), JSON.stringify({ auth: { mode: "open", defaultUser: "test" }, nestingLevels: ["work"], levelStatuses: [{ pending: ["idea"], ready: ["doing"], closed: ["done"] }] }));
  await writeFile(join(dir, "users.json"), JSON.stringify({ users: [] }));
  await writeFile(join(dir, ".agentrack-format.json"), JSON.stringify({ formatVersion: 1 }));
  await writeFile(join(dir, "issues", "issue.json"), JSON.stringify([
    { type: "creation", timestamp: "2025-01-01T00:00:00.000Z", author: "seed" },
    { type: "update", timestamp: "2025-01-02T00:00:00.000Z", author: "seed", content: { title: "Issue", status: "doing" } },
    { type: "level-assigned", timestamp: "2025-01-01T00:00:01.000Z", author: "seed", content: { level: 0 } },
  ]));
  await writeFile(join(dir, "index.json"), JSON.stringify({ open: [{ id: "issue", path: "issues/issue.json", title: "Issue", status: "doing", assignee: null, parentId: null, tags: [], priority: 3 }], closed: [], childrenOf: {} }));
  await writeFile(join(dir, "dependencies.json"), JSON.stringify({ blockedBy: {}, blocks: {} }));
  return dir;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("session reference foundation", () => {
  test("adds, lists, and removes only the selected reference through issue events", async () => {
    const dir = await fixture(); const service = new SessionReferencesService();
    const originalIndex = await readFile(join(dir, "index.json"), "utf8");
    const first = await service.add(dir, "issue", { provider: "tool", externalSessionId: "sess-1", uri: "https://example.test/s/1", description: "debug session", author: "alice" });
    const second = await service.add(dir, "issue", { provider: "tool", externalSessionId: "sess-2", author: "bob" });
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject({ provider: "tool", externalSessionId: "sess-1", author: "alice", uri: "https://example.test/s/1" });
    expect((await service.list(dir, "issue")).map((item) => item.id)).toEqual([first.id, second.id]);
    await service.remove(dir, "issue", first.id, "carol");
    expect(await service.list(dir, "issue")).toEqual([second]);
    expect(await readFile(join(dir, "index.json"), "utf8")).toBe(originalIndex);
    const events = JSON.parse(await readFile(join(dir, "issues/issue.json"), "utf8"));
    expect(events.filter((event: { type: string }) => event.type === "update")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "session-reference-removed", author: "carol", content: { id: first.id } });
  });

  test("returns empty for no references and rejects nonexistent issues", async () => {
    const dir = await fixture(); const service = new SessionReferencesService();
    expect(await service.list(dir, "issue")).toEqual([]);
    await expect(service.add(dir, "missing", { provider: "p", externalSessionId: "s", author: "a" })).rejects.toMatchObject({ result: "NOT_FOUND" });
    await expect(service.list(dir, "missing")).rejects.toMatchObject({ result: "NOT_FOUND" });
  });

  test("rejects invalid input without echoing potentially sensitive values", async () => {
    const dir = await fixture(); const service = new SessionReferencesService();
    const secret = "private-session-secret";
    try { await service.add(dir, "issue", { provider: " ", externalSessionId: secret, author: "alice" }); }
    catch (error) { expect((error as Error).message).not.toContain(secret); }
    await expect(service.add(dir, "issue", { provider: "tool", externalSessionId: "s", uri: "not a URI", author: "a" })).rejects.toMatchObject({ result: "INVALID_PARAMS" });
    await expect(service.remove(dir, "issue", " ", "a")).rejects.toMatchObject({ result: "INVALID_PARAMS" });
    expect(await service.list(dir, "issue")).toEqual([]);
  });

  test("remove does not affect an external session or other references", async () => {
    const dir = await fixture(); const service = new SessionReferencesService();
    const a = await service.add(dir, "issue", { provider: "tool", externalSessionId: "external-a", author: "alice" });
    const b = await service.add(dir, "issue", { provider: "tool", externalSessionId: "external-b", author: "alice" });
    await service.remove(dir, "issue", a.id, "alice");
    expect(await service.list(dir, "issue")).toEqual([b]);
  });

  test("resolves strict and read-only authorization under the operation lock", async () => {
    const dir = await fixture(); const service = new SessionReferencesService();
    const configPath = join(dir, "config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.auth.mode = "strict";
    await writeFile(configPath, JSON.stringify(config));
    await expect(service.add(dir, "issue", { provider: "tool", externalSessionId: "hidden", author: "override" })).rejects.toMatchObject({ result: "TOKEN_REQUIRED" });
    const usersPath = join(dir, "users.json");
    await writeFile(usersPath, JSON.stringify({ users: [{ name: "token-user", token: "token-secret", registeredAt: "2025-01-01T00:00:00.000Z" }] }));
    const oldToken = process.env["AGT_USER_TOKEN"];
    process.env["AGT_USER_TOKEN"] = "token-secret";
    try {
      const reference = await service.add(dir, "issue", { provider: "tool", externalSessionId: "hidden", author: "override" });
      expect(reference.author).toBe("override");
      config.auth.mode = "read-only";
      await writeFile(configPath, JSON.stringify(config));
      delete process.env["AGT_USER_TOKEN"];
      expect(await service.list(dir, "issue")).toEqual([reference]);
      await expect(service.remove(dir, "issue", reference.id)).rejects.toMatchObject({ result: "TOKEN_REQUIRED" });
    } finally {
      if (oldToken === undefined) delete process.env["AGT_USER_TOKEN"];
      else process.env["AGT_USER_TOKEN"] = oldToken;
    }
  });

  test("strict replay rejects malformed payloads, duplicate IDs, and colliding custom events", async () => {
    const base = { type: "session-reference-added", timestamp: "2025-01-01T00:00:00.000Z", author: "alice", content: { reference: { id: "ref", provider: "tool", externalSessionId: "secret", author: "alice", createdAt: "2025-01-01T00:00:00.000Z" } } };
    expect(() => computeSessionReferences([{ ...base, content: { ...base.content, reference: { ...base.content.reference, unexpected: true } } }])).toThrow();
    expect(() => computeSessionReferences([base, base])).toThrow();
    const dir = await fixture(); const service = new SessionReferencesService();
    const issuePath = join(dir, "issues/issue.json");
    const history = JSON.parse(await readFile(issuePath, "utf8"));
    history.push({ type: "session-reference-added", timestamp: "2025-01-03T00:00:00.000Z", author: "alice", content: { forged: "not a reference" } });
    await writeFile(issuePath, JSON.stringify(history));
    await expect(service.list(dir, "issue")).rejects.toMatchObject({ result: "INVALID_STATE" });
    await expect(service.add(dir, "issue", { provider: "tool", externalSessionId: "secret" })).rejects.toMatchObject({ result: "INVALID_STATE" });
  });

  test("session-reference listing does not validate unrelated issue histories", async () => {
    const dir = await fixture(); const service = new SessionReferencesService();
    const reference = await service.add(dir, "issue", { provider: "tool", externalSessionId: "safe", author: "alice" });
    await writeFile(join(dir, "issues/other.json"), JSON.stringify([{ type: "broken" }]));
    const indexPath = join(dir, "index.json");
    const index = JSON.parse(await readFile(indexPath, "utf8"));
    index.open.push({ id: "other", path: "issues/other.json", title: "Other", status: "doing", assignee: null, parentId: null, tags: [], priority: 3 });
    await writeFile(indexPath, JSON.stringify(index));
    expect(await service.list(dir, "issue")).toEqual([reference]);
  });
});
