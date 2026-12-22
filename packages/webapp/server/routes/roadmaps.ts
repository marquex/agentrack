import { Hono, type Context } from "hono";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const roadmaps = new Hono();
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function invalid(c: Context, message: string) {
  return c.json({ error: true, code: "INVALID_PARAMS", message }, 400);
}
function titleBody(body: unknown): body is { title: string; token?: string } {
  return isRecord(body) && Object.keys(body).every((key) => key === "title" || key === "token") &&
    typeof body.title === "string" && !!body.title.trim() &&
    (body.token === undefined || typeof body.token === "string");
}

roadmaps.get("/", async (c) => {
  const token = c.req.query("token");
  return resultResponse(c, await tracker.roadmapsList(token));
});
roadmaps.post("/", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  if (!titleBody(body)) return invalid(c, "A non-empty title and optional text token are required.");
  return resultResponse(c, await tracker.roadmapsCreate({ title: body.title.trim(), ...(body.token ? { token: body.token } : {}) }), 201);
});
roadmaps.get("/:id", async (c) => resultResponse(c, await tracker.roadmapsView(c.req.param("id"), c.req.query("token"))));
roadmaps.patch("/:id", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  if (!titleBody(body)) return invalid(c, "A non-empty title and optional text token are required.");
  return resultResponse(c, await tracker.roadmapsUpdate(c.req.param("id"), { title: body.title.trim(), ...(body.token ? { token: body.token } : {}) }));
});
roadmaps.delete("/:id", async (c) => {
  return resultResponse(c, await tracker.roadmapsDelete(c.req.param("id"), c.req.query("token")));
});

export default roadmaps;
