import { Hono } from "hono";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const blockages = new Hono();
blockages.get("/:id/blockages", async (c) => resultResponse(c, await tracker.blockagesList(c.req.param("id"))));
function validIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((id) => typeof id === "string" && id.length > 0);
}
blockages.post("/:id/blockages", async (c) => {
  const body = await c.req.json();
  if (!validIds(body.blockerIds)) return c.json({ error: true, code: "VALIDATION_ERROR", message: "blockerIds must be a non-empty array of ids" }, 400);
  return resultResponse(c, await tracker.blockagesAdd(c.req.param("id"), { blockerIds: body.blockerIds, author: body.author }));
});
blockages.patch("/:id/blockages/resolve", async (c) => {
  const body = await c.req.json();
  if (!validIds(body.blockerIds)) return c.json({ error: true, code: "VALIDATION_ERROR", message: "blockerIds must be a non-empty array of ids" }, 400);
  return resultResponse(c, await tracker.blockagesResolve(c.req.param("id"), { blockerIds: body.blockerIds, author: body.author }));
});
blockages.delete("/:id/blockages", async (c) => {
  const body = await c.req.json();
  if (!validIds(body.blockerIds)) return c.json({ error: true, code: "VALIDATION_ERROR", message: "blockerIds must be a non-empty array of ids" }, 400);
  return resultResponse(c, await tracker.blockagesDelete(c.req.param("id"), { blockerIds: body.blockerIds, author: body.author }));
});
export default blockages;
