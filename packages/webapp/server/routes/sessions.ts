import { Hono } from "hono";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const sessions = new Hono();
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function invalid(c: { json: (body: object, status?: 400) => Response }, message: string) {
  return c.json({ error: true, code: "INVALID_PARAMS", message }, 400);
}

// Session identifiers and URIs are stored as references only; this API never
// follows, resolves, or fetches an external session resource.
sessions.get("/:id/sessions", async (c) => resultResponse(c, await tracker.sessionReferencesList(c.req.param("id"))));
sessions.post("/:id/sessions", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  if (!isRecord(body)) return invalid(c, "Request body must be an object.");
  const allowed = ["provider", "externalSessionId", "uri", "description", "author"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return invalid(c, "Request contains an unsupported field.");
  if (typeof body.provider !== "string" || !body.provider.trim() || typeof body.externalSessionId !== "string" || !body.externalSessionId.trim())
    return invalid(c, "provider and externalSessionId are required non-empty text.");
  if (body.uri !== undefined && typeof body.uri !== "string") return invalid(c, "uri must be text.");
  if (body.description !== undefined && typeof body.description !== "string") return invalid(c, "description must be text.");
  if (body.author !== undefined && (typeof body.author !== "string" || !body.author.trim())) return invalid(c, "author must be non-empty text.");
  return resultResponse(c, await tracker.sessionReferencesAdd(c.req.param("id"), body as unknown as Parameters<typeof tracker.sessionReferencesAdd>[1]), 201);
});
sessions.delete("/:id/sessions/:referenceId", async (c) => {
  return resultResponse(c, await tracker.sessionReferencesRemove(c.req.param("id"), c.req.param("referenceId"), c.req.query("author")));
});

export default sessions;
