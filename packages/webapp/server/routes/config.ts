import { Hono } from "hono";
import type { ConfigFile } from "agentrack";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const config = new Hono();
const statusCategories = ["pending", "ready", "closed"] as const;
const supportedFields = ["nestingLevels", "levelStatuses"] as const;
type ConfigPatch = Pick<ConfigFile, "nestingLevels" | "levelStatuses">;

export function validateConfigPatch(value: unknown): ConfigPatch | string {
  if (!isRecord(value)) return "Request body must be an object.";
  const keys = Object.keys(value);
  if (!keys.length) return "At least one supported configuration field is required.";
  if (keys.some((key) => !supportedFields.includes(key as typeof supportedFields[number]))) {
    return "Only nestingLevels and levelStatuses may be changed.";
  }
  if ("nestingLevels" in value && (!Array.isArray(value.nestingLevels) || !value.nestingLevels.every((item) => typeof item === "string"))) {
    return "nestingLevels must be an array of strings.";
  }
  if ("levelStatuses" in value && (!Array.isArray(value.levelStatuses) || !value.levelStatuses.every(isLevelStatus))) {
    return "levelStatuses must be an array of status-category objects containing string arrays.";
  }
  return value as ConfigPatch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isLevelStatus(value: unknown): boolean {
  if (!isRecord(value) || Object.keys(value).some((key) => !statusCategories.includes(key as typeof statusCategories[number]))) return false;
  return statusCategories.every((category) =>
    Array.isArray(value[category]) && (value[category] as unknown[]).every((status) => typeof status === "string"),
  );
}

config.get("/", async (c) => resultResponse(c, await tracker.configurationView()));
config.patch("/", async (c) => {
  const body: unknown = await c.req.json().catch(() => null);
  const parsed = validateConfigPatch(body);
  if (typeof parsed === "string") {
    return c.json({ error: true, code: "INVALID_PARAMS", message: parsed }, 400);
  }
  return resultResponse(c, await tracker.configurationUpdate(parsed));
});

export default config;
