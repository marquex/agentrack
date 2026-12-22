import { Hono } from "hono";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const milestones = new Hono();
const fields = ["title", "roadmapId", "description", "targetCompletionDate", "triggerIssueId", "assignee", "token"] as const;
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validate(body: unknown, create: boolean): string | undefined {
  if (!record(body)) return "Request body must be an object.";
  if (Object.keys(body).some((key) => !fields.includes(key as typeof fields[number]))) return "Request contains an unsupported field.";
  if (create && (typeof body.title !== "string" || !body.title.trim())) return "Title is required and must be non-empty text.";
  if (create && (typeof body.roadmapId !== "string" || !body.roadmapId.trim())) return "roadmapId is required and must be non-empty text.";
  if (body.title !== undefined && (typeof body.title !== "string" || !body.title.trim())) return "Title must be non-empty text.";
  if (body.roadmapId !== undefined && (typeof body.roadmapId !== "string" || !body.roadmapId.trim())) return "roadmapId must be non-empty text.";
  if (body.description !== undefined && typeof body.description !== "string") return "description must be text.";
  if (body.targetCompletionDate !== undefined && body.targetCompletionDate !== null && typeof body.targetCompletionDate !== "string") return "targetCompletionDate must be text or null.";
  if (body.triggerIssueId !== undefined && body.triggerIssueId !== null && typeof body.triggerIssueId !== "string") return "triggerIssueId must be text or null.";
  if (body.assignee !== undefined && body.assignee !== null && typeof body.assignee !== "string") return "assignee must be text or null.";
  if (body.token !== undefined && typeof body.token !== "string") return "token must be text.";
  if (!create && !Object.keys(body).length) return "At least one field must be provided.";
  return undefined;
}
function badRequest(c: { json: (body: object, status?: 400) => Response }, message: string) {
  return c.json({ error: true, code: "INVALID_PARAMS", message }, 400);
}

milestones.get("/", async (c) => {
  const roadmapId = c.req.query("roadmapId");
  const token = c.req.query("token");
  return resultResponse(c, await tracker.milestonesList({ ...(roadmapId ? { roadmapId } : {}), ...(token ? { token } : {}) }));
});
milestones.post("/", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  const error = validate(body, true);
  if (error) return badRequest(c, error);
  return resultResponse(c, await tracker.milestonesCreate(body as Parameters<typeof tracker.milestonesCreate>[0]), 201);
});
milestones.get("/:id", async (c) => resultResponse(c, await tracker.milestonesView(c.req.param("id"), c.req.query("token"))));
milestones.get("/:id/remaining-work", async (c) => resultResponse(c, await tracker.milestonesRemainingWork(c.req.param("id"), c.req.query("token"))));
milestones.patch("/:id", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  const error = validate(body, false);
  if (error) return badRequest(c, error);
  return resultResponse(c, await tracker.milestonesUpdate(c.req.param("id"), body as Parameters<typeof tracker.milestonesUpdate>[1]));
});
milestones.delete("/:id", async (c) => {
  return resultResponse(c, await tracker.milestonesDelete(c.req.param("id"), c.req.query("token")));
});

export default milestones;
