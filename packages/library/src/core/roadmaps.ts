import { randomUUID } from "node:crypto";
import type { ConfigFile, DependenciesFile, IndexEntry, IndexFile } from "../types";
import { AgentrackError } from "./errors";
import { resolveAuthor } from "./auth";
import { assertAuthoritativeRecordsValid } from "./authoritative-validation";
import { computeState } from "./events";
import { validateRoadmapStore } from "./roadmap-store-validator";
import {
  getStatusCategory,
  validateLevel,
  validateLevelConfiguration,
  type StatusCategory,
} from "./level-config";
import {
  computeMilestoneStatus,
  getMilestoneRemainingWork,
  type RemainingWorkGraph,
} from "./milestone-domain";
import { runTransaction, type TransactionContext } from "./transaction";

/** Local roadmap and milestone storage used by the Tracker API. */
const STORE_PATH = "roadmaps/events.json";

type RoadmapEvent =
  | { type: "roadmap-created"; timestamp: string; author: string; content: { title: string } }
  | { type: "roadmap-updated"; timestamp: string; author: string; content: { title: string } };
type MilestoneEvent = {
  type: "milestone-created" | "milestone-updated";
  timestamp: string;
  author: string;
  content: Partial<MilestoneFields>;
};
interface RoadmapStore {
  version: 1;
  roadmaps: Record<string, RoadmapEvent[]>;
  milestones: Record<string, MilestoneEvent[]>;
}
interface RoadmapFields {
  title: string;
}
interface MilestoneFields {
  title: string;
  description: string;
  roadmapId: string;
  targetCompletionDate: string | null;
  triggerIssueId: string | null;
  assignee: string | null;
}
export interface RoadmapRecord extends RoadmapFields {
  id: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}
export interface MilestoneRecord extends MilestoneFields {
  id: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  status: "idea" | "goal" | "completed";
}
export interface MilestoneCreateInput {
  title: string;
  roadmapId: string;
  description?: string;
  targetCompletionDate?: string | null;
  triggerIssueId?: string | null;
  assignee?: string | null;
  token?: string;
}
export type MilestoneUpdateInput = Partial<
  Pick<
    MilestoneFields,
    "title" | "description" | "roadmapId" | "targetCompletionDate" | "triggerIssueId" | "assignee"
  >
> & { token?: string };
export interface RemainingWorkResult {
  milestone: MilestoneRecord;
  graph: RemainingWorkGraph;
}

function fail(code: string, message: string): never {
  const exitCode = code === "NOT_FOUND" ? 5 : code === "INVALID_STATE" ? 15 : 10;
  throw new AgentrackError(code, message, exitCode);
}
function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function validateDate(value: string | null): void {
  if (value === null) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail("INVALID_PARAMS", "Target completion date must be YYYY-MM-DD or null.");
  const [year, month, day] = value.split("-").map(Number);
  const leapYear = year! % 4 === 0 && (year! % 100 !== 0 || year! % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year! < 1 || month! < 1 || month! > 12 || day! < 1 || day! > daysInMonth[month! - 1]!)
    fail("INVALID_PARAMS", "Target completion date is not a valid calendar date.");
}
function timestamp(): string {
  return new Date().toISOString();
}
async function resolveContextAuthor(
  context: TransactionContext,
  requiresWrite: boolean,
  token?: string,
): Promise<string> {
  let config: ConfigFile;
  let users: { users: Array<{ name: string; token: string; registeredAt: string }> };
  try {
    const configBytes = await context.read("config.json");
    const usersBytes = await context.read("users.json");
    if (configBytes === undefined || usersBytes === undefined)
      fail("INVALID_STATE", "Tracker authentication data is missing.");
    const parsedConfig: unknown = JSON.parse(Buffer.from(configBytes).toString("utf8"));
    const parsedUsers: unknown = JSON.parse(Buffer.from(usersBytes).toString("utf8"));
    if (
      !isRecord(parsedConfig) ||
      !isRecord(parsedConfig["auth"]) ||
      !isRecord(parsedUsers) ||
      !Array.isArray(parsedUsers["users"])
    )
      fail("INVALID_STATE", "Tracker authentication data is malformed.");
    const auth = parsedConfig["auth"];
    if (
      (auth["mode"] !== "open" && auth["mode"] !== "read-only" && auth["mode"] !== "strict") ||
      typeof auth["defaultUser"] !== "string"
    )
      fail("INVALID_STATE", "Tracker authentication configuration is malformed.");
    for (const user of parsedUsers["users"]) {
      if (
        !isRecord(user) ||
        !validText(user["name"]) ||
        !validText(user["token"]) ||
        typeof user["registeredAt"] !== "string"
      )
        fail("INVALID_STATE", "Tracker user data is malformed.");
    }
    config = parsedConfig as unknown as ConfigFile;
    users = parsedUsers as unknown as typeof users;
  } catch (error) {
    if (error instanceof AgentrackError) throw error;
    return fail("INVALID_STATE", "Tracker authentication data is malformed.");
  }
  const result = resolveAuthor({
    config,
    users,
    requiresWrite,
    ...(token !== undefined ? { token } : {}),
  });
  if (result instanceof AgentrackError) throw result;
  return result.author;
}
function validateEntityId(id: unknown, kind: string): asserts id is string {
  if (!validUuid(id)) fail("INVALID_PARAMS", `${kind} ID must be a UUID.`);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}
function validIssueId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-z]{10}$/.test(value);
}
function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function validNullableText(value: unknown): value is string | null {
  return value === null || validText(value);
}
function validateMilestoneFields(
  value: Record<string, unknown>,
  complete: boolean,
  where: string,
  code = "INVALID_STATE",
): void {
  const keys = [
    "title",
    "description",
    "roadmapId",
    "targetCompletionDate",
    "triggerIssueId",
    "assignee",
  ];
  if (!exactKeys(value, keys) || (complete && keys.some((key) => !Object.hasOwn(value, key))))
    fail(code, `${where} has unexpected or missing fields.`);
  if (Object.hasOwn(value, "title") && !validText(value["title"]))
    fail(code, `${where} title must be a non-empty string.`);
  if (Object.hasOwn(value, "description") && typeof value["description"] !== "string")
    fail(code, `${where} description must be a string.`);
  if (Object.hasOwn(value, "roadmapId") && !validUuid(value["roadmapId"]))
    fail(code, `${where} roadmapId is invalid.`);
  if (Object.hasOwn(value, "targetCompletionDate")) {
    if (typeof value["targetCompletionDate"] !== "string" && value["targetCompletionDate"] !== null)
      fail(code, `${where} targetCompletionDate must be a date string or null.`);
    try {
      validateDate(value["targetCompletionDate"] as string | null);
    } catch {
      fail(code, `${where} targetCompletionDate is invalid.`);
    }
  }
  if (
    Object.hasOwn(value, "triggerIssueId") &&
    value["triggerIssueId"] !== null &&
    !validIssueId(value["triggerIssueId"])
  )
    fail(code, `${where} triggerIssueId is invalid.`);
  if (Object.hasOwn(value, "assignee") && !validNullableText(value["assignee"]))
    fail(code, `${where} assignee must be a non-empty string or null.`);
}
function validateStore(value: unknown, issueIds?: ReadonlySet<string>): RoadmapStore {
  const diagnostic = validateRoadmapStore(value, issueIds);
  if (diagnostic)
    fail(
      "INVALID_STATE",
      `Roadmap storage is malformed (${diagnostic}); repair or restore the tracker data before retrying.`,
    );
  if (!isRecord(value) || !isRecord(value["roadmaps"]) || !isRecord(value["milestones"]))
    fail(
      "INVALID_STATE",
      "Roadmap storage is malformed; repair or restore the tracker data before retrying.",
    );
  return value as unknown as RoadmapStore;
}
async function readStore(context: TransactionContext): Promise<RoadmapStore> {
  const data = await context.read(STORE_PATH);
  if (data === undefined) return { version: 1, roadmaps: {}, milestones: {} };
  try {
    const index = await readTrackerIndex(context);
    const issueIds = new Set([...index.open, ...index.closed].map((entry) => entry.id));
    return validateStore(JSON.parse(Buffer.from(data).toString("utf8")), issueIds);
  } catch (error) {
    if (error instanceof AgentrackError) throw error;
    return fail(
      "INVALID_STATE",
      "Roadmap storage is not valid JSON; repair or restore the tracker data before retrying.",
    );
  }
}
function writeStore(context: TransactionContext, store: RoadmapStore): void {
  context.write(STORE_PATH, `${JSON.stringify(store, null, 2)}\n`);
}
function replayRoadmap(id: string, events: RoadmapEvent[]): RoadmapRecord {
  const first = events.find((event) => event.type === "roadmap-created");
  if (!first) return fail("INVALID_STATE", `Roadmap ${id} has no creation event.`);
  let title = first.content.title;
  for (const event of events) if (event.type === "roadmap-updated") title = event.content.title;
  return {
    id,
    title,
    createdAt: first.timestamp,
    createdBy: first.author,
    updatedAt: events.at(-1)!.timestamp,
  };
}
function replayMilestone(id: string, events: MilestoneEvent[]): Omit<MilestoneRecord, "status"> {
  const first = events.find((event) => event.type === "milestone-created");
  if (!first) return fail("INVALID_STATE", `Milestone ${id} has no creation event.`);
  const fields: MilestoneFields = {
    title: "",
    description: "",
    roadmapId: "",
    targetCompletionDate: null,
    triggerIssueId: null,
    assignee: null,
  };
  for (const event of events) Object.assign(fields, event.content);
  if (!validText(fields.title) || !validText(fields.roadmapId))
    fail("INVALID_STATE", `Milestone ${id} has invalid required fields.`);
  validateDate(fields.targetCompletionDate);
  return {
    id,
    ...fields,
    createdAt: first.timestamp,
    createdBy: first.author,
    updatedAt: events.at(-1)!.timestamp,
  };
}
function validateIssueEventHistory(events: unknown[], id: string): void {
  const known = new Set([
    "creation",
    "level-assigned",
    "update",
    "comment",
    "comment-update",
    "comment-delete",
    "blockage-added",
    "blockage-resolved",
    "blockage-deleted",
  ]);
  if (!isRecord(events[0]) || events[0]["type"] !== "creation")
    fail("INVALID_STATE", `Issue '${id}' event history must begin with a creation event.`);
  events.forEach((event, index) => {
    if (
      !isRecord(event) ||
      !validTimestamp(event["timestamp"]) ||
      !validText(event["author"]) ||
      typeof event["type"] !== "string"
    )
      fail("INVALID_STATE", `Issue '${id}' event ${index} is malformed.`);
    const type = event["type"];
    if (type === "creation") {
      if (index !== 0 || !exactKeys(event, ["type", "timestamp", "author"]))
        fail(
          "INVALID_STATE",
          `Issue '${id}' creation event ${index} has unexpected fields or position.`,
        );
      return;
    }
    if (!isRecord(event["content"]))
      fail("INVALID_STATE", `Issue '${id}' event ${index} content must be an object.`);
    const content = event["content"] as Record<string, unknown>;
    if (known.has(type) && !exactKeys(event, ["type", "timestamp", "author", "content"]))
      fail("INVALID_STATE", `Issue '${id}' event ${index} has unexpected fields.`);
    if (
      type === "level-assigned" &&
      (!Number.isInteger(content["level"]) || (content["level"] as number) < 0)
    )
      fail("INVALID_STATE", `Issue '${id}' event ${index} has an invalid level.`);
    if (type === "update") {
      if (
        !exactKeys(content, [
          "title",
          "description",
          "status",
          "priority",
          "assignee",
          "tags",
          "parentId",
          "reason",
        ])
      )
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has unknown fields.`);
      if (content["title"] !== undefined && !validText(content["title"]))
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has an invalid title.`);
      if (content["status"] !== undefined && !validText(content["status"]))
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has an invalid status.`);
      if (content["description"] !== undefined && typeof content["description"] !== "string")
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has an invalid description.`);
      if (content["assignee"] !== undefined && !validNullableText(content["assignee"]))
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has an invalid assignee.`);
      if (
        content["parentId"] !== undefined &&
        content["parentId"] !== null &&
        !validIssueId(content["parentId"])
      )
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has an invalid parent ID.`);
      if (
        content["tags"] !== undefined &&
        (!Array.isArray(content["tags"]) ||
          !content["tags"].every((tag) => typeof tag === "string"))
      )
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has invalid tags.`);
      if (
        content["priority"] !== undefined &&
        ![1, 2, 3, 4, 5].includes(content["priority"] as number)
      )
        fail("INVALID_STATE", `Issue '${id}' update event ${index} has invalid priority.`);
    }
    if (
      ["comment", "comment-update"].includes(type) &&
      (!validIssueId(content["id"]) || typeof content["content"] !== "string")
    )
      fail("INVALID_STATE", `Issue '${id}' event ${index} has invalid comment content.`);
    if (type === "comment-delete" && !validIssueId(content["id"]))
      fail("INVALID_STATE", `Issue '${id}' event ${index} has invalid comment ID.`);
    if (
      ["blockage-added", "blockage-resolved", "blockage-deleted"].includes(type) &&
      !validIssueId(content["blockerId"])
    )
      fail("INVALID_STATE", `Issue '${id}' event ${index} has invalid blocker ID.`);
    if (type === "creation" && Object.keys(content).length !== 0)
      fail("INVALID_STATE", `Issue '${id}' creation event has unexpected content.`);
    if (!known.has(type) && (!validText(type) || !isRecord(content)))
      fail("INVALID_STATE", `Issue '${id}' event ${index} has an invalid custom event.`);
  });
}
async function readTrackerIndex(context: TransactionContext): Promise<IndexFile> {
  let raw: unknown;
  try {
    raw = JSON.parse(
      Buffer.from(
        (await context.read("index.json")) ?? fail("INVALID_STATE", "Tracker index is missing."),
      ).toString("utf8"),
    );
  } catch (error) {
    if (error instanceof AgentrackError) throw error;
    return fail("INVALID_STATE", "Tracker index is malformed JSON.");
  }
  if (
    !isRecord(raw) ||
    !Array.isArray(raw["open"]) ||
    !Array.isArray(raw["closed"]) ||
    !isRecord(raw["childrenOf"])
  )
    fail("INVALID_STATE", "Tracker index has an invalid shape.");
  const ids = new Set<string>();
  for (const [bucket, items] of [
    ["open", raw["open"]],
    ["closed", raw["closed"]],
  ] as const) {
    for (const item of items) {
      if (
        !isRecord(item) ||
        !validIssueId(item["id"]) ||
        typeof item["path"] !== "string" ||
        !item["path"] ||
        item["path"].startsWith("/") ||
        item["path"].split(/[\\/]/).includes("..") ||
        !validText(item["title"]) ||
        typeof item["status"] !== "string"
      )
        fail("INVALID_STATE", `Tracker ${bucket} index contains a malformed issue entry.`);
      if (ids.has(item["id"]))
        fail("INVALID_STATE", `Tracker index contains duplicate issue ID '${item["id"]}'.`);
      ids.add(item["id"]);
    }
  }
  return raw as unknown as IndexFile;
}
async function readDependencies(context: TransactionContext): Promise<DependenciesFile> {
  let value: unknown;
  try {
    value = JSON.parse(
      Buffer.from(
        (await context.read("dependencies.json")) ??
          fail("INVALID_STATE", "Tracker dependency file is missing."),
      ).toString("utf8"),
    );
  } catch (error) {
    if (error instanceof AgentrackError) throw error;
    return fail("INVALID_STATE", "Tracker dependency file is malformed JSON.");
  }
  if (!isRecord(value) || !isRecord(value["blockedBy"]) || !isRecord(value["blocks"]))
    fail("INVALID_STATE", "Tracker dependency file has an invalid shape.");
  for (const [direction, map] of [
    ["blockedBy", value["blockedBy"]],
    ["blocks", value["blocks"]],
  ] as const) {
    for (const [key, entries] of Object.entries(map as Record<string, unknown>)) {
      if (!validIssueId(key) || !Array.isArray(entries))
        fail("INVALID_STATE", `Tracker dependency ${direction} entry '${key}' is malformed.`);
      for (const entry of entries) {
        if (
          !isRecord(entry) ||
          !validIssueId(entry["blockedId"]) ||
          !validIssueId(entry["blockerId"]) ||
          (entry["status"] !== "active" && entry["status"] !== "resolved") ||
          (direction === "blockedBy" ? entry["blockedId"] : entry["blockerId"]) !== key
        )
          fail("INVALID_STATE", `Tracker dependency ${direction} entry for '${key}' is malformed.`);
      }
    }
  }
  return value as unknown as DependenciesFile;
}
async function getIssue(
  context: TransactionContext,
  id: string,
): Promise<{
  id: string;
  title: string;
  level: number;
  status: string;
  statusCategory: StatusCategory;
}> {
  if (!validIssueId(id)) fail("INVALID_STATE", `Issue ID '${id}' is malformed.`);
  const index = await readTrackerIndex(context);
  let config: ConfigFile;
  try {
    config = JSON.parse(
      Buffer.from(
        (await context.read("config.json")) ??
          fail("INVALID_STATE", "Tracker configuration is missing."),
      ).toString("utf8"),
    ) as ConfigFile;
  } catch (error) {
    if (error instanceof AgentrackError) throw error;
    return fail("INVALID_STATE", "Tracker configuration is malformed JSON.");
  }
  if (!isRecord(config) || !isRecord(config["auth"]))
    fail("INVALID_STATE", "Tracker configuration has an unsupported shape.");
  const levelConfig = {
    ...(config.nestingLevels !== undefined ? { nestingLevels: config.nestingLevels } : {}),
    ...(config.levelStatuses !== undefined ? { levelStatuses: config.levelStatuses } : {}),
  };
  if (validateLevelConfiguration(levelConfig).length > 0)
    fail("INVALID_STATE", "Tracker level/status configuration is invalid.");
  const entry = [...(index.open ?? []), ...(index.closed ?? [])].find(
    (item) => isRecord(item) && item["id"] === id,
  ) as IndexEntry | undefined;
  if (!entry || typeof entry.path !== "string")
    fail("NOT_FOUND", `Trigger issue '${id}' does not exist in the tracker index.`);
  const raw = await context.read(entry.path);
  if (raw === undefined)
    fail("INVALID_STATE", `Trigger issue '${id}' is indexed but its event file is missing.`);
  let events: unknown;
  try {
    events = JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    return fail("INVALID_STATE", `Trigger issue '${id}' has malformed event JSON.`);
  }
  if (!Array.isArray(events) || events.length === 0)
    fail("INVALID_STATE", `Trigger issue '${id}' event history is empty or malformed.`);
  validateIssueEventHistory(events, id);
  let issue;
  try {
    issue = computeState(events, id);
  } catch {
    return fail("INVALID_STATE", `Trigger issue '${id}' event history cannot be replayed.`);
  }
  if (issue.level === undefined)
    fail(
      "INVALID_STATE",
      `Trigger issue '${id}' has no validated level; run the level migration before using it in a milestone.`,
    );
  if (validateLevel(issue.level, levelConfig))
    fail(
      "INVALID_STATE",
      `Trigger issue '${id}' has an invalid level for the configured nesting levels.`,
    );
  const statusCategory = getStatusCategory(issue.level, issue.status, levelConfig);
  if (!statusCategory)
    fail(
      "INVALID_STATE",
      `Trigger issue '${id}' status '${issue.status}' is not configured at level ${issue.level}.`,
    );
  return { id, title: issue.title, level: issue.level, status: issue.status, statusCategory };
}
async function validateMilestoneRefs(
  context: TransactionContext,
  fields: MilestoneFields,
  store: RoadmapStore,
): Promise<void> {
  if (!store.roadmaps[fields.roadmapId])
    fail("NOT_FOUND", `Roadmap '${fields.roadmapId}' does not exist.`);
  validateDate(fields.targetCompletionDate);
  if (fields.triggerIssueId) await getIssue(context, fields.triggerIssueId);
}

/** Return milestones that reference an issue, within the caller's existing transaction. */
export async function milestonesTriggeringIssue(
  context: TransactionContext,
  issueId: string,
): Promise<string[]> {
  const store = await readStore(context);
  return Object.entries(store.milestones)
    .filter(([, events]) => replayMilestone("", events).triggerIssueId === issueId)
    .map(([id]) => id)
    .sort();
}

/** Roadmap/milestone service. All operations accept the canonical tracker directory. */
export class RoadmapsService {
  async createRoadmap(
    trackerDir: string,
    input: { title: string; token?: string },
  ): Promise<RoadmapRecord> {
    if (!isRecord(input) || !exactKeys(input, ["title", "token"]))
      fail("INVALID_PARAMS", "Roadmap input must contain only title and optional token.");
    if (!validText(input.title)) fail("INVALID_PARAMS", "Roadmap title must not be empty.");
    return runTransaction(trackerDir, "roadmap-create", async (context) => {
      const author = await resolveContextAuthor(context, true, input.token);
      await assertAuthoritativeRecordsValid(context);
      const store = await readStore(context);
      const id = randomUUID();
      const now = timestamp();
      const events: RoadmapEvent[] = [
        {
          type: "roadmap-created",
          timestamp: now,
          author,
          content: { title: input.title },
        },
      ];
      store.roadmaps[id] = events;
      writeStore(context, store);
      return replayRoadmap(id, events);
    });
  }
  async viewRoadmap(trackerDir: string, id: string, token?: string): Promise<RoadmapRecord> {
    validateEntityId(id, "Roadmap");
    return runTransaction(trackerDir, "roadmap-view", async (context) => {
      await resolveContextAuthor(context, false, token);
      const events = (await readStore(context)).roadmaps[id];
      if (!events) fail("NOT_FOUND", `Roadmap '${id}' does not exist.`);
      return replayRoadmap(id, events);
    });
  }
  async listRoadmaps(trackerDir: string, token?: string): Promise<RoadmapRecord[]> {
    return runTransaction(trackerDir, "roadmap-list", async (context) => {
      await resolveContextAuthor(context, false, token);
      const store = await readStore(context);
      return Object.entries(store.roadmaps)
        .map(([id, events]) => replayRoadmap(id, events))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    });
  }
  async updateRoadmap(
    trackerDir: string,
    id: string,
    input: { title: string; token?: string },
  ): Promise<RoadmapRecord> {
    validateEntityId(id, "Roadmap");
    if (!isRecord(input) || !exactKeys(input, ["title", "token"]))
      fail("INVALID_PARAMS", "Roadmap input must contain only title and optional token.");
    if (!validText(input.title)) fail("INVALID_PARAMS", "Roadmap title must not be empty.");
    return runTransaction(trackerDir, "roadmap-update", async (context) => {
      const author = await resolveContextAuthor(context, true, input.token);
      await assertAuthoritativeRecordsValid(context);
      const store = await readStore(context);
      const events = store.roadmaps[id];
      if (!events) fail("NOT_FOUND", `Roadmap '${id}' does not exist.`);
      events.push({
        type: "roadmap-updated",
        timestamp: timestamp(),
        author,
        content: { title: input.title },
      });
      writeStore(context, store);
      return replayRoadmap(id, events);
    });
  }
  async deleteRoadmap(trackerDir: string, id: string, token?: string): Promise<void> {
    validateEntityId(id, "Roadmap");
    return runTransaction(trackerDir, "roadmap-delete", async (context) => {
      await resolveContextAuthor(context, true, token);
      await assertAuthoritativeRecordsValid(context);
      const store = await readStore(context);
      if (!store.roadmaps[id]) fail("NOT_FOUND", `Roadmap '${id}' does not exist.`);
      const refs = Object.entries(store.milestones).filter(
        ([, events]) => replayMilestone("", events).roadmapId === id,
      );
      if (refs.length)
        fail(
          "INVALID_STATE",
          `Cannot delete roadmap '${id}' while it has ${refs.length} milestone(s).`,
        );
      delete store.roadmaps[id];
      writeStore(context, store);
    });
  }
  async createMilestone(trackerDir: string, input: MilestoneCreateInput): Promise<MilestoneRecord> {
    if (
      !isRecord(input) ||
      !exactKeys(input, [
        "title",
        "roadmapId",
        "description",
        "targetCompletionDate",
        "triggerIssueId",
        "assignee",
        "token",
      ])
    )
      fail("INVALID_PARAMS", "Milestone input contains unsupported fields.");
    const fields = {
      title: input.title,
      description: input.description ?? "",
      roadmapId: input.roadmapId,
      targetCompletionDate: input.targetCompletionDate ?? null,
      triggerIssueId: input.triggerIssueId ?? null,
      assignee: input.assignee ?? null,
    };
    validateMilestoneFields(fields, true, "Milestone input", "INVALID_PARAMS");
    return runTransaction(trackerDir, "milestone-create", async (context) => {
      const author = await resolveContextAuthor(context, true, input.token);
      await assertAuthoritativeRecordsValid(context);
      const store = await readStore(context);
      await validateMilestoneRefs(context, fields, store);
      const id = randomUUID();
      const now = timestamp();
      const events: MilestoneEvent[] = [
        { type: "milestone-created", timestamp: now, author, content: fields },
      ];
      store.milestones[id] = events;
      writeStore(context, store);
      return this.hydrateMilestone(context, replayMilestone(id, events));
    });
  }
  async viewMilestone(trackerDir: string, id: string, token?: string): Promise<MilestoneRecord> {
    validateEntityId(id, "Milestone");
    return runTransaction(trackerDir, "milestone-view", async (context) => {
      await resolveContextAuthor(context, false, token);
      const store = await readStore(context);
      const events = store.milestones[id];
      if (!events) fail("NOT_FOUND", `Milestone '${id}' does not exist.`);
      return this.hydrateMilestone(context, replayMilestone(id, events));
    });
  }
  async listMilestones(
    trackerDir: string,
    filter: { roadmapId?: string; token?: string } = {},
  ): Promise<MilestoneRecord[]> {
    if (!isRecord(filter) || !exactKeys(filter, ["roadmapId", "token"]))
      fail("INVALID_PARAMS", "Milestone filter contains unsupported fields.");
    if (filter.roadmapId !== undefined) validateEntityId(filter.roadmapId, "Roadmap");
    return runTransaction(trackerDir, "milestone-list", async (context) => {
      await resolveContextAuthor(context, false, filter.token);
      const store = await readStore(context);
      if (filter.roadmapId && !store.roadmaps[filter.roadmapId])
        fail("NOT_FOUND", `Roadmap '${filter.roadmapId}' does not exist.`);
      const out: MilestoneRecord[] = [];
      for (const [id, events] of Object.entries(store.milestones)) {
        const milestone = replayMilestone(id, events);
        if (!filter.roadmapId || milestone.roadmapId === filter.roadmapId)
          out.push(await this.hydrateMilestone(context, milestone));
      }
      return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    });
  }
  async updateMilestone(
    trackerDir: string,
    id: string,
    input: MilestoneUpdateInput,
  ): Promise<MilestoneRecord> {
    validateEntityId(id, "Milestone");
    if (
      !isRecord(input) ||
      !exactKeys(input, [
        "title",
        "description",
        "roadmapId",
        "targetCompletionDate",
        "triggerIssueId",
        "assignee",
        "token",
      ])
    )
      fail("INVALID_PARAMS", "Milestone update contains unsupported fields.");
    return runTransaction(trackerDir, "milestone-update", async (context) => {
      const author = await resolveContextAuthor(context, true, input.token);
      await assertAuthoritativeRecordsValid(context);
      const store = await readStore(context);
      const events = store.milestones[id];
      if (!events) fail("NOT_FOUND", `Milestone '${id}' does not exist.`);
      const current = replayMilestone(id, events);
      const changes: Partial<MilestoneFields> = {};
      for (const key of [
        "title",
        "description",
        "roadmapId",
        "targetCompletionDate",
        "triggerIssueId",
        "assignee",
      ] as const)
        if (input[key] !== undefined) (changes as Record<string, unknown>)[key] = input[key];
      const next = { ...current, ...changes };
      validateMilestoneFields(
        {
          title: next.title,
          description: next.description,
          roadmapId: next.roadmapId,
          targetCompletionDate: next.targetCompletionDate,
          triggerIssueId: next.triggerIssueId,
          assignee: next.assignee,
        },
        true,
        "Milestone update",
        "INVALID_PARAMS",
      );
      await validateMilestoneRefs(context, next, store);
      events.push({
        type: "milestone-updated",
        timestamp: timestamp(),
        author,
        content: changes,
      });
      writeStore(context, store);
      return this.hydrateMilestone(context, replayMilestone(id, events));
    });
  }
  async deleteMilestone(trackerDir: string, id: string, token?: string): Promise<void> {
    validateEntityId(id, "Milestone");
    return runTransaction(trackerDir, "milestone-delete", async (context) => {
      await resolveContextAuthor(context, true, token);
      await assertAuthoritativeRecordsValid(context);
      const store = await readStore(context);
      if (!store.milestones[id]) fail("NOT_FOUND", `Milestone '${id}' does not exist.`);
      delete store.milestones[id];
      writeStore(context, store);
    });
  }
  async remainingWork(
    trackerDir: string,
    id: string,
    token?: string,
  ): Promise<RemainingWorkResult> {
    validateEntityId(id, "Milestone");
    return runTransaction(trackerDir, "milestone-remaining-work", async (context) => {
      await resolveContextAuthor(context, false, token);
      const store = await readStore(context);
      const events = store.milestones[id];
      if (!events) fail("NOT_FOUND", `Milestone '${id}' does not exist.`);
      const milestone = await this.hydrateMilestone(context, replayMilestone(id, events));
      if (!milestone.triggerIssueId) {
        const result = getMilestoneRemainingWork({ issues: [], dependencies: [] });
        if (!result.ok) fail("INVALID_STATE", "Could not compute remaining work.");
        return { milestone, graph: result.graph };
      }
      const index = await readTrackerIndex(context);
      const allEntries = [...index.open, ...index.closed];
      const issues = [];
      for (const entry of allEntries) issues.push(await getIssue(context, entry.id));
      const dependencies = await readDependencies(context);
      const edges = Object.values(dependencies.blockedBy)
        .flat()
        .map((edge) => ({
          blockedId: edge.blockedId,
          blockerId: edge.blockerId,
          resolution: edge.status === "active" ? ("active" as const) : ("resolved" as const),
        }));
      const result = getMilestoneRemainingWork({
        triggerIssueId: milestone.triggerIssueId,
        issues,
        dependencies: edges,
      });
      if (!result.ok)
        fail(
          "INVALID_STATE",
          `Remaining-work graph is invalid (${result.errors.map((error) => error.code).join(", ")}).`,
        );
      return { milestone, graph: result.graph };
    });
  }
  private async hydrateMilestone(
    context: TransactionContext,
    milestone: Omit<MilestoneRecord, "status">,
  ): Promise<MilestoneRecord> {
    let category: StatusCategory | undefined;
    if (milestone.triggerIssueId)
      category = (await getIssue(context, milestone.triggerIssueId)).statusCategory;
    return {
      ...milestone,
      status: computeMilestoneStatus({
        triggerIssueId: milestone.triggerIssueId,
        targetCompletionDate: milestone.targetCompletionDate,
        ...(category ? { triggerStatusCategory: category } : {}),
      }),
    };
  }
}

export const roadmapsService = new RoadmapsService();
