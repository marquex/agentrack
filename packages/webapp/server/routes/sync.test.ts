import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { AgentrackError } from "agentrack";
import { syncResultResponse } from "./sync.js";

describe("sync result response", () => {
  test("preserves successful pull warnings and observation errors", async () => {
    const app = new Hono();
    app.get("/", (c) => syncResultResponse(c, {
      updated: true,
      warning: "Git pull succeeded, but the resulting local commit could not be inspected.",
      observationError: "Local sync observation could not be persisted.",
    }));
    const response = await app.request("/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      updated: true,
      warning: "Git pull succeeded, but the resulting local commit could not be inspected.",
      observationError: "Local sync observation could not be persisted.",
    });
  });

  test("keeps sync failures as errors and includes observation failure separately", async () => {
    const app = new Hono();
    const error = Object.assign(new AgentrackError("PULL_FAILED", "Remote pull failed.", 17), {
      observationError: "Local sync observation could not be persisted.",
    });
    app.post("/", (c) => syncResultResponse(c, error));
    const response = await app.request("/", { method: "POST" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: true,
      code: "PULL_FAILED",
      message: "Remote pull failed.",
      observationError: "Local sync observation could not be persisted.",
    });
  });

  test("does not claim publication when returning a local-only push result", async () => {
    const app = new Hono();
    app.post("/", (c) => syncResultResponse(c, { synced: true, published: false }));
    const response = await app.request("/", { method: "POST" });
    expect(await response.json()).toEqual({ synced: true, published: false });
  });
});
