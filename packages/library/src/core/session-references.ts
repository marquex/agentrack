import { randomUUID } from "node:crypto";
import type { ConfigFile, IndexEntry, IndexFile, UsersFile } from "../types";
import { resolveAuthor } from "./auth";
import { AgentrackError, ErrorCodes } from "./errors";
import { appendEvent, replayEvents } from "./events";
import { runTrackerOperation } from "./tracker-transaction";
import type { TransactionContext } from "./transaction";

const EVENT_ADDED = "session-reference-added";
const EVENT_REMOVED = "session-reference-removed";
const INVALID_STATE = ErrorCodes.INVALID_STATE;
const INVALID_PARAMS = ErrorCodes.INVALID_PARAMS;
const NOT_FOUND = ErrorCodes.NOT_FOUND;

export interface SessionReference {
  id: string;
  provider: string;
  externalSessionId: string;
  uri?: string;
  description?: string;
  author: string;
  createdAt: string;
}
export interface SessionReferenceInput {
  provider: string;
  externalSessionId: string;
  uri?: string;
  description?: string;
  /** Optional explicit attribution override, matching Tracker mutation semantics. */
  author?: string;
}
interface SessionReferenceEvent {
  type: typeof EVENT_ADDED | typeof EVENT_REMOVED;
  timestamp: string;
  author: string;
  content: { reference?: SessionReference; id?: string };
}

function fail(code: string, message: string): never {
  const exitCode = code === NOT_FOUND.result ? NOT_FOUND.exitCode : code === INVALID_STATE.result ? INVALID_STATE.exitCode : INVALID_PARAMS.exitCode;
  throw new AgentrackError(code, message, exitCode);
}
function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function validUri(value: string): boolean {
  try { new URL(value); return true; } catch { return false; }
}
function exactKeys(value: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  return required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validate input without including supplied session data in diagnostics. */
export function validateSessionReferenceInput(input: unknown): asserts input is SessionReferenceInput {
  if (!isRecord(input) || !exactKeys(input, ["provider", "externalSessionId"], ["uri", "description", "author"]))
    fail(INVALID_PARAMS.result, "Session reference input has an invalid shape.");
  if (!validText(input["provider"]) || !validText(input["externalSessionId"]))
    fail(INVALID_PARAMS.result, "Session reference provider and external session ID are required.");
  if (input["author"] !== undefined && !validText(input["author"]))
    fail(INVALID_PARAMS.result, "Session reference author must be non-empty text.");
  if (input["uri"] !== undefined && (typeof input["uri"] !== "string" || !validUri(input["uri"])))
    fail(INVALID_PARAMS.result, "Session reference URI must be an absolute URI.");
  if (input["description"] !== undefined && typeof input["description"] !== "string")
    fail(INVALID_PARAMS.result, "Session reference description must be text.");
}

function invalidReplay(): never {
  return fail(INVALID_STATE.result, "Issue session-reference history is malformed; repair or restore the tracker data before retrying.");
}
function replayReference(value: unknown, timestamp: unknown, author: unknown): SessionReference {
  if (!isRecord(value) || !exactKeys(value, ["id", "provider", "externalSessionId", "author", "createdAt"], ["uri", "description"]) ||
    !validText(value["id"]) || !validText(value["provider"]) || !validText(value["externalSessionId"]) ||
    !validText(value["author"]) || !validText(value["createdAt"]) || !Number.isFinite(Date.parse(value["createdAt"])) ||
    value["createdAt"] !== timestamp || value["author"] !== author ||
    (value["uri"] !== undefined && (typeof value["uri"] !== "string" || !validUri(value["uri"]))) ||
    (value["description"] !== undefined && typeof value["description"] !== "string")) invalidReplay();
  return value as unknown as SessionReference;
}
/** Strictly replay session-reference events; unrelated issue events are ignored. */
export function computeSessionReferences(events: readonly unknown[]): SessionReference[] {
  const refs = new Map<string, SessionReference>();
  const seen = new Set<string>();
  for (const raw of events) {
    if (!isRecord(raw) || (raw["type"] !== EVENT_ADDED && raw["type"] !== EVENT_REMOVED)) continue;
    if (!exactKeys(raw, ["type", "timestamp", "author", "content"]) || !validText(raw["author"]) ||
      typeof raw["timestamp"] !== "string" || !Number.isFinite(Date.parse(raw["timestamp"])) || !isRecord(raw["content"])) invalidReplay();
    if (raw["type"] === EVENT_ADDED) {
      const content = raw["content"];
      if (!exactKeys(content, ["reference"])) invalidReplay();
      const ref = replayReference(content["reference"], raw["timestamp"], raw["author"]);
      if (seen.has(ref.id)) invalidReplay();
      seen.add(ref.id); refs.set(ref.id, ref);
    } else {
      const content = raw["content"];
      if (!exactKeys(content, ["id"]) || !validText(content["id"]) || !refs.has(content["id"])) invalidReplay();
      refs.delete(content["id"]);
    }
  }
  return [...refs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

async function resolveOperationAuthor(context: TransactionContext, override: string | undefined, requiresWrite: boolean): Promise<string> {
  try {
    const configRaw = await context.read("config.json");
    const usersRaw = await context.read("users.json");
    if (!configRaw || !usersRaw) fail(INVALID_STATE.result, "Tracker auth records are missing or malformed.");
    const config = JSON.parse(Buffer.from(configRaw).toString("utf8")) as ConfigFile;
    const users = JSON.parse(Buffer.from(usersRaw).toString("utf8")) as UsersFile;
    const result = resolveAuthor({ config, users, requiresWrite });
    if (result instanceof AgentrackError) throw result;
    return override ?? result.author;
  } catch (error) {
    if (error instanceof AgentrackError) throw error;
    fail(INVALID_STATE.result, "Tracker auth records are missing or malformed.");
  }
}

async function getIssuePath(context: TransactionContext, issueId: string): Promise<string> {
  let index: IndexFile;
  try {
    const raw = await context.read("index.json");
    if (!raw) throw new Error();
    index = JSON.parse(Buffer.from(raw).toString("utf8")) as IndexFile;
  } catch {
    fail(INVALID_STATE.result, "Tracker issue index is missing or malformed.");
  }
  if (!index || !Array.isArray(index.open) || !Array.isArray(index.closed))
    fail(INVALID_STATE.result, "Tracker issue index is missing or malformed.");
  const entry = [...index.open, ...index.closed].find((item) => item && item.id === issueId) as IndexEntry | undefined;
  if (!entry || typeof entry.path !== "string") fail(NOT_FOUND.result, "Issue does not exist.");
  if ((await context.read(entry.path)) === undefined) fail(INVALID_STATE.result, "Indexed issue event history is missing.");
  return entry.path;
}

/** Event-backed session references. This service is intentionally not package-exported. */
export class SessionReferencesService {
  async add(trackerDir: string, issueId: string, input: SessionReferenceInput): Promise<SessionReference> {
    validateSessionReferenceInput(input);
    return runTrackerOperation(trackerDir, "session-reference-add", async (context) => {
      const author = await resolveOperationAuthor(context, input.author, true);
      const path = await getIssuePath(context, issueId);
      const now = new Date().toISOString();
      const reference: SessionReference = {
        id: randomUUID(), provider: input.provider, externalSessionId: input.externalSessionId,
        ...(input.uri !== undefined ? { uri: input.uri } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}), author, createdAt: now,
      };
      await appendEvent(`${context.trackerPath}/${path}`, { type: EVENT_ADDED, timestamp: now, author, content: { reference } } as SessionReferenceEvent, context);
      return reference;
    });
  }
  async list(trackerDir: string, issueId: string): Promise<SessionReference[]> {
    return runTrackerOperation(trackerDir, "session-reference-list", async (context) => {
      await resolveOperationAuthor(context, undefined, false);
      const path = await getIssuePath(context, issueId);
      return computeSessionReferences(await replayEvents(`${context.trackerPath}/${path}`, context));
    });
  }
  async remove(trackerDir: string, issueId: string, referenceId: string, author?: string): Promise<void> {
    if (!validText(referenceId) || (author !== undefined && !validText(author))) fail(INVALID_PARAMS.result, "Session reference ID or author is invalid.");
    return runTrackerOperation(trackerDir, "session-reference-remove", async (context) => {
      const resolvedAuthor = await resolveOperationAuthor(context, author, true);
      const path = await getIssuePath(context, issueId);
      const events = await replayEvents(`${context.trackerPath}/${path}`, context);
      if (!computeSessionReferences(events).some((reference) => reference.id === referenceId)) fail(NOT_FOUND.result, "Session reference does not exist.");
      const timestamp = new Date().toISOString();
      await appendEvent(`${context.trackerPath}/${path}`, { type: EVENT_REMOVED, timestamp, author: resolvedAuthor, content: { id: referenceId } } as SessionReferenceEvent, context);
    });
  }
}
