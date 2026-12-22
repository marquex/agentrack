import { Hono } from "hono";
import { tracker } from "../utils/tracker.js";
import { isAgentrackError, resultResponse } from "../utils/responses.js";

const issues = new Hono();

issues.get("/", async (c) => {
  const status = c.req.query("status");
  const assignee = c.req.query("assignee");
  const tags = c.req.query("tags");
  const parentId = c.req.query("parentId");
  const search = c.req.query("search");
  const params: Record<string, unknown> = {};
  if (status) params.status = status;
  if (assignee) params.assignee = assignee;
  if (tags) params.tags = tags.split(",");
  if (parentId !== undefined) params.parentId = parentId === "null" ? null : parentId;

  const result = await tracker.list(params as Parameters<typeof tracker.list>[0]);
  if (isAgentrackError(result)) return resultResponse(c, result);
  let entries = result as import("agentrack").IndexEntry[];
  if (search) {
    const lowerSearch = search.toLowerCase();
    entries = entries.filter((entry) => entry.title.toLowerCase().includes(lowerSearch));
  }
  return c.json(entries);
});

issues.post("/", async (c) => {
  const body = await c.req.json();
  if (!body.title || typeof body.title !== "string" || body.title.trim() === "") {
    return c.json({ error: true, code: "VALIDATION_ERROR", message: "Title is required" }, 400);
  }
  const result = await tracker.create({
    title: body.title.trim(), description: body.description ?? "", assignee: body.assignee ?? null,
    tags: body.tags ?? [], status: body.status, priority: body.priority,
    parentId: body.parentId ?? null, author: body.author,
  });
  return resultResponse(c, result, 201);
});

issues.get("/:id", async (c) => resultResponse(c, await tracker.view(c.req.param("id"))));
issues.get("/:id/history", async (c) => resultResponse(c, await tracker.history(c.req.param("id"))));

issues.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json();
  const updateFields: Record<string, unknown> = {};
  for (const field of ["title", "description", "status", "assignee", "tags", "priority", "parentId", "author"] as const) {
    if (body[field] !== undefined) updateFields[field] = body[field];
  }
  if (Object.keys(updateFields).length === 0) {
    return c.json({ error: true, code: "VALIDATION_ERROR", message: "At least one field must be provided" }, 400);
  }
  const result = await tracker.update(id, updateFields as Parameters<typeof tracker.update>[1]);
  return resultResponse(c, result);
});

issues.delete("/:id", async (c) => resultResponse(c, await tracker.issueDelete(c.req.param("id"))));

export default issues;
