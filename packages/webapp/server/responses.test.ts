import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Hono } from "hono";
import { AgentrackError, DEFAULT_BRANCH, SyncStatusStore, Tracker } from "agentrack";
import { trackerHealthStatus } from "./routes/health.js";
import { createTrackerInitRoute } from "./routes/tracker-init.js";
import { errorHandler } from "./middleware/error-handler.js";
import { validateConfigPatch } from "./routes/config.js";
import issues from "./routes/issues.js";
import { resultResponse } from "./utils/responses.js";
import { createSyncRoutes } from "./routes/sync.js";

describe("web server library result boundary", () => {
  test("explicit tracker init is local-only and refuses to overwrite an existing tracker", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-init-route-"));
    const tracker = new Tracker(root);
    const app = new Hono();
    app.route("/api/tracker", createTrackerInitRoute(tracker));
    try {
      const created = await app.request("/api/tracker/init", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "/tmp/ignored-tracker-path" }),
      });
      expect(created.status).toBe(201);
      const createdBody = await created.json();
      expect(createdBody).toMatchObject({
        result: "OK",
        path: join(root, ".agentrack"),
        mode: "local-only",
        published: false,
      });
      expect(createdBody.message).toContain("does not create or publish a Git worktree");
      expect(await trackerHealthStatus(root)).toEqual({ tracker: "initialized" });

      const before = await tracker.configurationView();
      const repeated = await app.request("/api/tracker/init", { method: "POST" });
      expect(repeated.status).toBe(409);
      expect(await repeated.json()).toMatchObject({ error: true, code: "INVALID_STATE" });
      expect(await tracker.configurationView()).toEqual(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("health detects plain trackers and rejects missing or invalid tracker data", async () => {
    const root = await mkdtemp(join(tmpdir(), "agentrack-health-"));
    const plainRoot = join(root, "plain");
    const emptyRoot = join(root, "empty");
    const missingRoot = join(root, "missing");
    const strictRoot = join(root, "strict");
    try {
      await mkdir(plainRoot);
      await mkdir(emptyRoot);
      await mkdir(join(emptyRoot, ".agentrack"));
      await mkdir(strictRoot);
      const created = await new Tracker(plainRoot).init();
      expect(created).not.toBeInstanceOf(AgentrackError);
      expect(await trackerHealthStatus(plainRoot)).toEqual({ tracker: "initialized" });
      expect(await trackerHealthStatus(missingRoot)).toEqual({ tracker: "not_initialized" });

      const brokenHealth = await trackerHealthStatus(emptyRoot);
      expect(brokenHealth).toEqual({
        tracker: "unavailable",
        diagnostic: "Tracker state could not be verified. No initialization was attempted.",
      });

      const strictTracker = new Tracker(strictRoot);
      const strictCreated = await strictTracker.init();
      expect(strictCreated).not.toBeInstanceOf(AgentrackError);
      const configPath = join(strictRoot, ".agentrack", "config.json");
      const config = JSON.parse(await readFile(configPath, "utf8"));
      config.auth.mode = "strict";
      await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
      const strictHealth = await trackerHealthStatus(strictRoot);
      expect(strictHealth.tracker).toBe("unavailable");
      expect(strictHealth.diagnostic).not.toContain(strictRoot);
      expect(strictHealth.diagnostic).not.toContain("TOKEN_REQUIRED");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test("sync status reports malformed or unreadable local evidence as an error without network", async () => {
    for (const damage of ["malformed", "unreadable"] as const) {
      const root = await mkdtemp(join(tmpdir(), `agentrack-sync-${damage}-`));
      try {
        const initialized = await new Tracker(root).init();
        expect(initialized).not.toBeInstanceOf(AgentrackError);
        const store = new SyncStatusStore(root, DEFAULT_BRANCH);
        const recorded = await store.recordPull({ outcome: "success" });
        expect(recorded).not.toBeInstanceOf(AgentrackError);

        const canonicalRoot = await realpath(root);
        const localDir = join(
          join(canonicalRoot, ".."),
          `.agentrack-local-${createHash("sha256").update(canonicalRoot).digest("hex").slice(0, 24)}`,
        );
        const statusPath = join(localDir, "sync-status", `${createHash("sha256").update(DEFAULT_BRANCH).digest("hex")}.json`);
        if (damage === "malformed") {
          await writeFile(statusPath, "{ malformed status");
        } else {
          await rm(statusPath);
          await mkdir(statusPath);
        }

        const app = new Hono();
        app.route("/api/sync", createSyncRoutes(root));
        const originalFetch = globalThis.fetch;
        let fetchCalls = 0;
        globalThis.fetch = (async () => {
          fetchCalls++;
          throw new Error("network must not be used by sync status");
        }) as typeof fetch;
        try {
          const response = await app.request("/api/sync/status");
          expect(response.status).toBe(500);
          expect(await response.json()).toMatchObject({ error: true, code: "INTERNAL_ERROR" });
          expect(fetchCalls).toBe(0);
        } finally {
          globalThis.fetch = originalFetch;
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  test("accepts only supported configuration fields", () => {
    expect(validateConfigPatch({ nestingLevels: ["Initiative", "Task"] })).toEqual({ nestingLevels: ["Initiative", "Task"] });
    expect(validateConfigPatch({ levelStatuses: [{ pending: ["todo"], ready: ["doing"], closed: ["done"] }] })).toEqual({
      levelStatuses: [{ pending: ["todo"], ready: ["doing"], closed: ["done"] }],
    });
    expect(validateConfigPatch({ auth: { mode: "open" } })).toBe("Only nestingLevels and levelStatuses may be changed.");
    expect(validateConfigPatch({ levelStatuses: [{ pending: ["todo"], ready: [], closed: [], extra: [] }] })).toBe(
      "levelStatuses must be an array of status-category objects containing string arrays.",
    );
  });
  test("translates returned public errors with stable code, message, and HTTP status", async () => {
    const app = new Hono();
    app.get("/", (c) => resultResponse(c, new AgentrackError("NOT_FOUND", "Issue was not found", 5)));
    const response = await app.request("/");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: true, code: "NOT_FOUND", message: "Issue was not found" });
  });

  test("maps failure-shaped operation results instead of returning success", async () => {
    const app = new Hono();
    app.post("/register", (c) => resultResponse(c, {
      result: "USER_ALREADY_EXISTS",
      message: "User already exists",
    }, 201));
    app.post("/regenerate", (c) => resultResponse(c, {
      result: "INVALID_TOKEN",
      message: "You can only regenerate your own token.",
    }));

    const duplicate = await app.request("/register", { method: "POST" });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: true, code: "USER_ALREADY_EXISTS", message: "User already exists" });
    const denied = await app.request("/regenerate", { method: "POST" });
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ error: true, code: "INVALID_TOKEN", message: "You can only regenerate your own token." });
  });

  test("does not expose the removed next-issue endpoint", async () => {
    const response = await issues.request("/next/alice");
    expect(response.status).toBe(404);
  });

  test("preserves an explicit success response for void mutations", async () => {
    const app = new Hono();
    app.get("/", (c) => resultResponse(c, undefined));
    const response = await app.request("/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "OK" });
  });

  test("keeps successful result payloads unchanged", async () => {
    const app = new Hono();
    app.get("/", (c) => resultResponse(c, { result: "OK", id: "agt-1" }));
    const response = await app.request("/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "OK", id: "agt-1" });
  });

  test("does not leak unexpected thrown data", async () => {
    const app = new Hono();
    app.onError(errorHandler);
    app.get("/", () => { throw new Error("private session URI /secret/token"); });
    const response = await app.request("/");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: true, code: "INTERNAL_ERROR", message: "An unexpected error occurred." });
  });
});
