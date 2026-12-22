import { Hono } from "hono";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const comments = new Hono();
comments.get("/:id/comments", async (c) => resultResponse(c, await tracker.commentsList(c.req.param("id"))));
comments.post("/:id/comments", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json();
  if (!body.content || typeof body.content !== "string" || body.content.trim() === "") {
    return c.json({ error: true, code: "VALIDATION_ERROR", message: "Content is required" }, 400);
  }
  return resultResponse(c, await tracker.commentsAdd(id, { content: body.content.trim(), author: body.author }), 201);
});
comments.patch("/:id/comments/:commentId", async (c) => {
  const id = c.req.param("id");
  const commentId = c.req.param("commentId");
  const body = await c.req.json();
  if (!body.content || typeof body.content !== "string" || body.content.trim() === "") {
    return c.json({ error: true, code: "VALIDATION_ERROR", message: "Content is required" }, 400);
  }
  return resultResponse(c, await tracker.commentsUpdate(id, commentId, { content: body.content.trim(), author: body.author }));
});
comments.delete("/:id/comments/:commentId", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  return resultResponse(c, await tracker.commentsDelete(c.req.param("id"), c.req.param("commentId"), { author: body.author }));
});
export default comments;
