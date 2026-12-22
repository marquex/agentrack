import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { ConfigFile, Event, IndexFile } from "../types";
import { isLevelAssignedEvent } from "../types";
import { computeState } from "./events";
import { validateRoadmapStore } from "./roadmap-store-validator";
import { getStatusCategory } from "./level-config";
import { reclassifyIndex } from "./index-manager";
import { preflightMigration, type MigrationDiagnostic } from "./migration-preflight";
import { validateLevelConfiguration, type LevelConfiguration } from "./level-config";
import { localTransactionDirectory, runTransaction, type TransactionContext } from "./transaction";
import { AgentrackError, ErrorCodes } from "./errors";

const FORMAT_PATH = ".agentrack-format.json";
const TARGET_VERSION = 1;
const LEGACY_VERSION = 0;

export interface MigrationOptions {
  timeoutMs?: number;
  retryMs?: number;
}

export interface MigrationLevel {
  issueId: string;
  level: number;
}

export interface MigrationDryRunSuccess {
  valid: boolean;
  sourceVersion: 0 | 1 | null;
  levels: MigrationLevel[];
  diagnostics: MigrationDiagnostic[];
}

export interface MigrationApplySuccess extends MigrationDryRunSuccess {
  applied: boolean;
  backupPath?: string;
}

export type MigrationPublicError = AgentrackError & {
  diagnostics?: MigrationFailureDiagnostic[];
};

export type MigrationDryRunResult = MigrationDryRunSuccess | MigrationPublicError;
export type MigrationApplyResult = MigrationApplySuccess | MigrationPublicError;

interface RawFile {
  path: string;
  bytes: Buffer;
}
interface Snapshot {
  result: MigrationDryRunSuccess;
  config: LevelConfiguration;
  index: IndexFile;
  issueFiles: Map<string, { path: string; bytes: Buffer; events: Event[]; level: number }>;
  allFiles: RawFile[];
}

export interface MigrationFailureDiagnostic {
  code: string;
  message: string;
  path?: string;
  issueId?: string;
  referenceId?: string;
}

export type MigrationValidationErrorResult = MigrationPublicError & {
  diagnostics: MigrationFailureDiagnostic[];
};

class MigrationValidationError extends Error {
  constructor(
    message: string,
    readonly diagnostics: MigrationFailureDiagnostic[],
  ) {
    super(message);
    this.name = "MigrationValidationError";
  }
}

function fail(message: string, diagnostic?: MigrationFailureDiagnostic): never {
  const path = message.match(/(?:issues|roadmaps)\/[^\s'`]+|[A-Za-z0-9_.-]+\.json/)?.[0];
  const issueId = message.match(/issue '([^']+)'/)?.[1];
  throw new MigrationValidationError(`Migration validation failed: ${message}`, [
    diagnostic ?? {
      code: "INVALID_RECORD",
      message,
      ...(path ? { path } : {}),
      ...(issueId ? { issueId, path: path ?? `issues/${issueId}.json` } : {}),
    },
  ]);
}

function failPreflight(diagnostics: MigrationDiagnostic[]): never {
  const actionable = diagnostics.map((item) => ({
    ...item,
    ...(item.code.includes("DEPENDENCY")
      ? { path: "dependencies.json" }
      : item.issueId
        ? { path: `issues/${item.issueId}.json` }
        : item.code === "INVALID_CONFIGURATION"
          ? { path: "config.json" }
          : {}),
  }));
  const summary = actionable
    .map((item) => `${item.code}${item.path ? ` at ${item.path}` : ""}: ${item.message}`)
    .join("; ");
  throw new MigrationValidationError(
    `Migration validation failed: ${summary || "a level could not be derived for every issue."}`,
    actionable,
  );
}

const FILESYSTEM_ERROR_CODES = new Set([
  "EACCES",
  "EBADF",
  "EBUSY",
  "EEXIST",
  "EIO",
  "EISDIR",
  "EMFILE",
  "ENAMETOOLONG",
  "ENFILE",
  "ENOENT",
  "ENOMEM",
  "ENOSPC",
  "ENOTDIR",
  "EPERM",
  "EROFS",
  "ETXTBSY",
]);

function filesystemErrorCode(error: unknown, depth = 0): string | undefined {
  if (!error || typeof error !== "object" || depth > 3) return undefined;
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === "string" && FILESYSTEM_ERROR_CODES.has(record.code))
    return record.code;
  return filesystemErrorCode(record.cause, depth + 1);
}

function asMigrationPublicError(error: unknown): MigrationPublicError | undefined {
  if (error instanceof AgentrackError) return error;
  if (error instanceof MigrationValidationError) {
    return Object.assign(
      new AgentrackError(
        ErrorCodes.INVALID_STATE.result,
        error.message,
        ErrorCodes.INVALID_STATE.exitCode,
      ),
      { diagnostics: error.diagnostics },
    );
  }
  if (filesystemErrorCode(error)) {
    return new AgentrackError("IO_ERROR", "Migration could not read or write tracker data.", 1);
  }
  return undefined;
}

async function runWithMigrationErrors<T>(
  operation: () => Promise<T>,
): Promise<T | MigrationPublicError> {
  try {
    return await operation();
  } catch (error) {
    return (
      asMigrationPublicError(error) ??
      (new AgentrackError(
        "INTERNAL_ERROR",
        "An unexpected error occurred.",
        1,
      ) as MigrationPublicError)
    );
  }
}
type JsonObject = Record<string, unknown> & {
  type?: unknown;
  timestamp?: unknown;
  author?: unknown;
  content?: unknown;
  level?: unknown;
  parentId?: unknown;
  status?: unknown;
  tags?: unknown;
  priority?: unknown;
  assignee?: unknown;
  id?: unknown;
  title?: unknown;
  path?: unknown;
  blockerId?: unknown;
  blockedId?: unknown;
  reason?: unknown;
  auth?: unknown;
  mode?: unknown;
  defaultUser?: unknown;
  open?: unknown;
  closed?: unknown;
  childrenOf?: unknown;
  blockedBy?: unknown;
  blocks?: unknown;
  users?: unknown;
  name?: unknown;
  token?: unknown;
  registeredAt?: unknown;
  formatVersion?: unknown;
};
function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}
function json(bytes: Buffer, path: string): unknown {
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    fail(`Malformed JSON in '${path}'.`);
  }
}
function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function validateEvent(value: unknown, issueId: string, index: number): asserts value is Event {
  const label = `event ${index} for '${issueId}'`;
  if (
    !isRecord(value) ||
    typeof value.type !== "string" ||
    value.type.trim().length === 0 ||
    typeof value.timestamp !== "string" ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    typeof value.author !== "string" ||
    value.author.length === 0
  )
    fail(`${label} has an invalid event envelope.`);
  const content = value.content;
  switch (value.type) {
    case "creation":
      if (Object.hasOwn(value, "content")) fail(`${label} has unexpected creation content.`);
      return;
    case "level-assigned":
      if (!isRecord(content) || !Number.isInteger(content.level) || (content.level as number) < 0)
        fail(`${label} has malformed level content.`);
      return;
    case "update":
      if (!isRecord(content)) fail(`${label} has malformed update content.`);
      if (content.parentId !== undefined && content.parentId !== null && !validId(content.parentId))
        fail(`${label} has a malformed parent ID.`);
      if (content.status !== undefined && typeof content.status !== "string")
        fail(`${label} has malformed status.`);
      if (content.reason !== undefined && typeof content.reason !== "string")
        fail(`${label} has malformed update reason.`);
      if (
        content.tags !== undefined &&
        (!Array.isArray(content.tags) || content.tags.some((tag) => typeof tag !== "string"))
      )
        fail(`${label} has malformed tags.`);
      if (content.priority !== undefined && ![1, 2, 3, 4, 5].includes(content.priority as number))
        fail(`${label} has malformed priority.`);
      for (const key of ["title", "description"])
        if (content[key] !== undefined && typeof content[key] !== "string")
          fail(`${label} has malformed ${key}.`);
      if (
        content.assignee !== undefined &&
        content.assignee !== null &&
        typeof content.assignee !== "string"
      )
        fail(`${label} has malformed assignee.`);
      return;
    case "comment":
    case "comment-update":
      if (!isRecord(content) || !validId(content.id) || typeof content.content !== "string")
        fail(`${label} has malformed comment content.`);
      return;
    case "comment-delete":
      if (!isRecord(content) || !validId(content.id))
        fail(`${label} has malformed comment-delete content.`);
      return;
    case "blockage-added":
    case "blockage-resolved":
    case "blockage-deleted":
      if (
        !isRecord(content) ||
        !validId(content.blockerId) ||
        (content.reason !== undefined && typeof content.reason !== "string")
      )
        fail(`${label} has malformed blockage content.`);
      return;
    case "session-reference-added": {
      if (
        !isRecord(value) ||
        Object.keys(value).sort().join(",") !== "author,content,timestamp,type" ||
        !isRecord(content) ||
        Object.keys(content).join(",") !== "reference" ||
        !isRecord(content["reference"])
      )
        fail(
          `${label} has an ambiguous legacy custom-event collision or malformed session-reference content.`,
        );
      const ref = content["reference"];
      const keys = Object.keys(ref).sort().join(",");
      if (
        ![
          "author,createdAt,externalSessionId,id,provider",
          "author,createdAt,description,externalSessionId,id,provider",
          "author,createdAt,externalSessionId,id,provider,uri",
          "author,createdAt,description,externalSessionId,id,provider,uri",
        ].includes(keys) ||
        !validId(ref["id"]) ||
        !validId(ref["provider"]) ||
        !validId(ref["externalSessionId"]) ||
        !validId(ref["author"]) ||
        typeof ref["createdAt"] !== "string" ||
        !Number.isFinite(Date.parse(ref["createdAt"])) ||
        ref["createdAt"] !== value.timestamp ||
        ref["author"] !== value.author ||
        (ref["description"] !== undefined && typeof ref["description"] !== "string") ||
        (ref["uri"] !== undefined && (typeof ref["uri"] !== "string" || !validUri(ref["uri"])))
      )
        fail(`${label} has malformed session-reference content.`);
      return;
    }
    case "session-reference-removed":
      if (
        !isRecord(value) ||
        Object.keys(value).sort().join(",") !== "author,content,timestamp,type" ||
        !isRecord(content) ||
        Object.keys(content).join(",") !== "id" ||
        !validId(content.id)
      )
        fail(
          `${label} has an ambiguous legacy custom-event collision or malformed session-reference removal content.`,
        );
      return;
    default:
      if (!isRecord(content)) fail(`${label} has malformed custom-event content.`);
  }
}
function validUri(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}
function validateSessionReferenceHistory(events: unknown[], issueId: string): void {
  const seen = new Set<string>();
  const active = new Set<string>();
  for (const [index, raw] of events.entries()) {
    if (!isRecord(raw)) continue;
    if (
      raw.type === "session-reference-added" &&
      isRecord(raw.content) &&
      isRecord(raw.content["reference"])
    ) {
      const id = raw.content["reference"]["id"];
      if (typeof id !== "string" || seen.has(id))
        fail(`issue '${issueId}' has a duplicate session-reference ID at event ${index}.`);
      seen.add(id);
      active.add(id);
    } else if (raw.type === "session-reference-removed" && isRecord(raw.content)) {
      const id = raw.content.id;
      if (typeof id !== "string" || !active.delete(id))
        fail(`issue '${issueId}' has an invalid session-reference removal at event ${index}.`);
    }
  }
}

async function collectFilePaths(root: string, rel = ""): Promise<string[]> {
  const dir = rel ? join(root, rel) : root;
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (!rel && entry.name === ".git") continue;
    const childRel = rel ? join(rel, entry.name) : entry.name;
    if (entry.isSymbolicLink()) fail(`symlink encountered at '${childRel}'.`);
    if (entry.isDirectory()) files.push(...(await collectFilePaths(root, childRel)));
    else if (entry.isFile()) files.push(childRel.split(sep).join("/"));
    else fail(`non-regular filesystem entry encountered at '${childRel}'.`);
  }
  return files;
}

function validateRoadmapSnapshot(bytes: Buffer | undefined, issueIds: Set<string>): void {
  // Absence is valid for legacy trackers and does not create or rewrite roadmap data.
  if (bytes === undefined) return;
  const diagnostic = validateRoadmapStore(json(bytes, "roadmaps/events.json"), issueIds);
  if (diagnostic) fail(`roadmaps/events.json is invalid: ${diagnostic}.`);
}

function validateConfig(value: unknown): LevelConfiguration {
  if (
    !isRecord(value) ||
    !isRecord(value.auth) ||
    !["open", "read-only", "strict"].includes(String(value.auth.mode)) ||
    typeof value.auth.defaultUser !== "string"
  )
    fail("config.json does not match the supported legacy config shape.");
  const config = value as unknown as ConfigFile;
  const errors = validateLevelConfiguration(config);
  if (errors.length) fail(`invalid level configuration: ${errors.join("; ")}`);
  return config;
}

function validateIndex(value: unknown): IndexFile {
  if (
    !isRecord(value) ||
    !Array.isArray(value.open) ||
    !Array.isArray(value.closed) ||
    !isRecord(value.childrenOf)
  )
    fail("index.json does not match the supported index shape.");
  const ids = new Set<string>();
  for (const [bucket, entries] of [
    ["open", value.open],
    ["closed", value.closed],
  ] as const) {
    let previous = "";
    for (const item of entries) {
      if (
        !isRecord(item) ||
        !validId(item.id) ||
        typeof item.title !== "string" ||
        typeof item.path !== "string" ||
        typeof item.status !== "string" ||
        (item.assignee !== null && typeof item.assignee !== "string") ||
        (item.parentId !== null && !validId(item.parentId)) ||
        !Array.isArray(item.tags) ||
        item.tags.some((tag) => typeof tag !== "string") ||
        ![1, 2, 3, 4, 5].includes(item.priority as number)
      )
        fail(`index.json has a malformed ${bucket} entry.`);
      if (ids.has(item.id) || (previous && previous.localeCompare(item.id) >= 0))
        fail(`index.json has duplicate or unsorted ID '${item.id}'.`);
      ids.add(item.id);
      previous = item.id;
    }
  }
  for (const [parent, children] of Object.entries(value.childrenOf)) {
    if (
      !validId(parent) ||
      !Array.isArray(children) ||
      children.length === 0 ||
      children.some((id) => !validId(id)) ||
      new Set(children).size !== children.length
    )
      fail(`index.json has malformed childrenOf entry '${parent}'.`);
  }
  return value as unknown as IndexFile;
}

function validateDependencies(
  value: unknown,
  issueIds: Set<string>,
): Array<{ blockerId: string; blockedId: string; status: string }> {
  if (!isRecord(value) || !isRecord(value.blockedBy) || !isRecord(value.blocks))
    fail("dependencies.json does not match the supported relationship shape.");
  const maps: Array<Map<string, string>> = [];
  for (const key of ["blockedBy", "blocks"] as const) {
    const records = new Map<string, string>();
    const relationshipMap = value[key] as Record<string, unknown>;
    for (const [owner, rows] of Object.entries(relationshipMap)) {
      if (!validId(owner) || !issueIds.has(owner) || !Array.isArray(rows))
        fail(`dependencies.json has malformed ${key} owner '${owner}'.`);
      for (const row of rows) {
        if (
          !isRecord(row) ||
          !validId(row.blockerId) ||
          !validId(row.blockedId) ||
          !["active", "resolved"].includes(String(row.status)) ||
          !issueIds.has(row.blockerId) ||
          !issueIds.has(row.blockedId)
        )
          fail(`dependencies.json has a malformed or dangling relationship under '${owner}'.`);
        if (
          (key === "blockedBy" && owner !== row.blockedId) ||
          (key === "blocks" && owner !== row.blockerId)
        )
          fail(`relationship is stored under the wrong ${key} key.`);
        const edge = `${row.blockerId}\0${row.blockedId}`;
        if (records.has(edge))
          fail(`duplicate relationship '${row.blockerId}' -> '${row.blockedId}'.`);
        records.set(edge, row.status as string);
      }
    }
    maps.push(records);
  }
  const [blockedBy, blocks] = maps as [Map<string, string>, Map<string, string>];
  if (
    blockedBy.size !== blocks.size ||
    [...blockedBy].some(([edge, status]) => blocks.get(edge) !== status)
  ) {
    const mismatch =
      [...blockedBy].find(([edge, status]) => blocks.get(edge) !== status)?.[0] ??
      [...blocks.keys()].find((edge) => !blockedBy.has(edge));
    const [blockerId, blockedId] = mismatch?.split("\0") ?? [];
    fail(
      `dependencies.json blockedBy/blocks maps disagree for blocker issue '${blockerId ?? "unknown"}' and blocked issue '${blockedId ?? "unknown"}'.`,
      {
        code: "MALFORMED_DEPENDENCY_REFERENCE",
        message: "blockedBy and blocks relationship maps disagree.",
        path: "dependencies.json",
        ...(blockerId ? { issueId: blockerId } : {}),
        ...(blockedId ? { referenceId: blockedId } : {}),
      },
    );
  }
  return [...blockedBy].map(([edge, status]) => {
    const [blockerId, blockedId] = edge.split("\0") as [string, string];
    return { blockerId, blockedId, status };
  });
}

function validateUsers(value: unknown): void {
  if (!isRecord(value) || !Array.isArray(value.users))
    fail("users.json does not match the supported user shape.");
  const names = new Set<string>();
  for (const user of value.users) {
    if (
      !isRecord(user) ||
      typeof user.name !== "string" ||
      !user.name.trim() ||
      typeof user.token !== "string" ||
      !user.token ||
      typeof user.registeredAt !== "string" ||
      !Number.isFinite(Date.parse(user.registeredAt))
    )
      fail("users.json contains a malformed user record.");
    const normalizedName = user.name.toLowerCase();
    if (names.has(normalizedName)) fail(`users.json contains duplicate user '${user.name}'.`);
    names.add(normalizedName);
  }
}

async function snapshot(context: TransactionContext): Promise<Snapshot> {
  const root = context.trackerPath;
  const paths = await collectFilePaths(root);
  const files: RawFile[] = [];
  for (const path of paths) {
    const bytes = await context.read(path);
    if (bytes === undefined) fail(`file '${path}' disappeared during locked snapshot.`);
    files.push({ path, bytes: Buffer.from(bytes) });
  }
  const byPath = new Map(files.map((file) => [file.path, file.bytes]));
  const readRequired = (path: string): unknown => {
    const bytes = byPath.get(path);
    if (!bytes) fail(`required file '${path}' is missing.`);
    return json(bytes, path);
  };
  const markerBytes = byPath.get(FORMAT_PATH);
  let sourceVersion: 0 | 1 | null = LEGACY_VERSION;
  if (markerBytes) {
    const marker = json(markerBytes, FORMAT_PATH);
    if (
      !isRecord(marker) ||
      Object.keys(marker).length !== 1 ||
      ![0, 1].includes(marker.formatVersion as number)
    )
      fail(`${FORMAT_PATH} is malformed or has an unsupported version.`);
    sourceVersion = marker.formatVersion as 0 | 1;
  }
  const config = validateConfig(readRequired("config.json"));
  const index = validateIndex(readRequired("index.json"));
  validateUsers(readRequired("users.json"));
  const issuePaths = files.filter(
    (file) => file.path.startsWith("issues/") && file.path.endsWith(".json"),
  );
  const issueFiles = new Map<
    string,
    Snapshot["issueFiles"] extends Map<string, infer T> ? T : never
  >();
  const ids = new Set<string>();
  const issueInputs: Array<{
    id: string;
    parentId: string | null;
    status: string;
    events: Array<{ type: string; status?: string; parentId?: string | null }>;
  }> = [];
  const indexEntries = new Map(
    [...index.open, ...index.closed].map((entry) => [entry.id, entry] as const),
  );
  for (const file of issuePaths) {
    const id = file.path.slice("issues/".length, -".json".length);
    if (!validId(id) || file.path !== `issues/${id}.json` || ids.has(id))
      fail(`invalid or duplicate issue filename '${file.path}'.`);
    ids.add(id);
    const parsed = json(file.bytes, file.path);
    if (!Array.isArray(parsed) || parsed.length === 0)
      fail(`issue file '${file.path}' must contain a non-empty event array.`);
    parsed.forEach((event, indexInFile) => validateEvent(event, id, indexInFile));
    validateSessionReferenceHistory(parsed, id);
    if (
      (parsed[0] as Event).type !== "creation" ||
      parsed.filter((event) => (event as Event).type === "creation").length !== 1
    )
      fail(`issue '${id}' must contain exactly one creation event, first in history.`);
    if (parsed.some((event) => (event as Event).type === "level-assigned")) {
      if (sourceVersion === LEGACY_VERSION)
        fail(
          `legacy issue '${id}' already contains level-assigned metadata without format version 1.`,
        );
    }
    const current = computeState(parsed as Event[], id);
    const entry = indexEntries.get(id);
    if (!entry) fail(`issue '${id}' is absent from index.json.`);
    if (
      entry.path !== file.path ||
      entry.title !== current.title ||
      entry.status !== current.status ||
      entry.parentId !== current.parentId ||
      entry.assignee !== current.assignee ||
      entry.priority !== current.priority ||
      JSON.stringify(entry.tags) !== JSON.stringify(current.tags)
    )
      fail(`index entry for '${id}' disagrees with its event replay.`);
    issueFiles.set(id, { path: file.path, bytes: file.bytes, events: parsed as Event[], level: 0 });
    const eventSnapshots: Array<{ type: string; status?: string; parentId?: string | null }> = [];
    for (const event of parsed as Event[]) {
      if (event.type === "update") {
        const content = event.content as { status?: string; parentId?: string | null };
        eventSnapshots.push({
          type: event.type,
          ...(content.status === undefined ? {} : { status: content.status }),
          ...(content.parentId === undefined ? {} : { parentId: content.parentId }),
        });
      } else eventSnapshots.push({ type: event.type });
    }
    issueInputs.push({
      id,
      parentId: current.parentId,
      status: current.status,
      events: eventSnapshots,
    });
  }
  const indexedIds = new Set(indexEntries.keys());
  const missingIssueFiles = [...indexedIds].filter((id) => !ids.has(id)).sort();
  const unindexedIssueFiles = [...ids].filter((id) => !indexedIds.has(id)).sort();
  if (missingIssueFiles.length || unindexedIssueFiles.length)
    fail(
      `index.json and issue files disagree: missing issue files for indexed IDs [${missingIssueFiles.join(", ")}]; issue files absent from index [${unindexedIssueFiles.join(", ")}].`,
    );
  const expectedChildren = new Map<string, string[]>();
  for (const { id, parentId } of issueInputs)
    if (parentId !== null) {
      const children = expectedChildren.get(parentId) ?? [];
      children.push(id);
      expectedChildren.set(parentId, children);
    }
  for (const children of expectedChildren.values()) children.sort((a, b) => a.localeCompare(b));
  const actualParents = Object.keys(index.childrenOf).sort();
  const wantedParents = [...expectedChildren.keys()].sort();
  if (
    JSON.stringify(actualParents) !== JSON.stringify(wantedParents) ||
    wantedParents.some(
      (parent) =>
        JSON.stringify([...(index.childrenOf[parent] ?? [])].sort()) !==
        JSON.stringify(expectedChildren.get(parent)),
    )
  )
    fail("index.json childrenOf does not exactly match issue parent references.");
  validateRoadmapSnapshot(byPath.get("roadmaps/events.json"), ids);
  const dependencies = validateDependencies(readRequired("dependencies.json"), ids);
  const preflight = preflightMigration({
    issues: issueInputs,
    dependencies,
    configuration: config as LevelConfiguration,
  });
  const levels = preflight.levels
    .map(({ issueId, level }) => ({ issueId, level }))
    .filter((item): item is MigrationLevel => item.level !== null);
  const diagnostics = [...preflight.diagnostics];
  const valid = preflight.valid && levels.length === ids.size;
  if (!valid) failPreflight(diagnostics);
  const result: MigrationDryRunSuccess = { valid: true, sourceVersion, levels, diagnostics };
  for (const { issueId, level } of levels) {
    const record = issueFiles.get(issueId);
    if (record) record.level = level;
  }
  if (sourceVersion === TARGET_VERSION) {
    if (!valid)
      fail(
        `format version 1 data fails migration validation: ${diagnostics.map((item) => `${item.code}: ${item.message}`).join("; ")}`,
      );
    const levelById = new Map(levels.map(({ issueId, level }) => [issueId, level]));
    const closedIds = new Set(index.closed.map((entry) => entry.id));
    for (const entry of indexEntries.values()) {
      const level = levelById.get(entry.id);
      if (
        level === undefined ||
        closedIds.has(entry.id) !== (getStatusCategory(level, entry.status, config) === "closed")
      )
        fail(`version 1 index entry '${entry.id}' is in the wrong status-category bucket.`);
    }
    for (const [id, record] of issueFiles) {
      const levelEvents = record.events.filter(isLevelAssignedEvent);
      const computed = computeState(record.events, id).level;
      if (
        levelEvents.length !== 1 ||
        computed !== record.level ||
        levelEvents[0]?.content.level !== record.level
      )
        fail(`version 1 issue '${id}' does not have exactly one matching level assignment.`);
    }
  }
  return { result, config, index, issueFiles, allFiles: files };
}

/** Read-only validation of every authoritative record in an already-locked snapshot. */
export async function validateAuthoritativeSnapshot(context: TransactionContext): Promise<void> {
  const state = await snapshot(context);
  if (!state.result.valid)
    fail(
      `authoritative snapshot fails validation: ${state.result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("; ")}`,
    );
}

async function fsyncDir(path: string): Promise<void> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY);
    await handle.sync();
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  } finally {
    await handle?.close();
  }
}

async function createVerifiedBackup(
  context: TransactionContext,
  files: RawFile[],
): Promise<string> {
  const local = localTransactionDirectory(context.trackerPath);
  const backupRoot = join(local, "backup");
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(local);
  const backupInfo = await lstat(backupRoot);
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    !backupInfo.isDirectory() ||
    backupInfo.isSymbolicLink()
  )
    fail("backup location is unsafe.");
  const id = randomUUID();
  const destination = join(backupRoot, id);
  await mkdir(destination, { mode: 0o700 });
  const manifest: Record<string, string> = {};
  for (const file of files) {
    const target = join(destination, file.path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const handle = await open(target, "wx", 0o600);
    try {
      await handle.writeFile(file.bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsyncDir(dirname(target));
    manifest[file.path] = sha(file.bytes);
  }
  const manifestBytes = Buffer.from(
    `${JSON.stringify({ version: 1, files: manifest }, null, 2)}\n`,
  );
  const handle = await open(join(destination, "backup-manifest.json"), "wx", 0o600);
  try {
    await handle.writeFile(manifestBytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  for (const [path, expected] of Object.entries(manifest)) {
    const actual = await readFile(join(destination, path));
    if (sha(actual) !== expected) fail(`backup verification failed for '${path}'.`);
  }
  await fsyncDir(destination);
  await fsyncDir(backupRoot);
  return destination;
}

function resultFor(
  snapshotValue: Snapshot,
  applied = false,
  backupPath?: string,
): MigrationApplyResult {
  return { ...snapshotValue.result, applied, ...(backupPath ? { backupPath } : {}) };
}

/** Validate the current snapshot while holding the transaction lock; does not write tracker data. */
export async function dryRunMigration(
  trackerPath: string,
  options: MigrationOptions = {},
): Promise<MigrationDryRunResult> {
  return runWithMigrationErrors(() =>
    runTransaction(
      resolve(trackerPath),
      "migration-dry-run",
      async (context) => {
        const state = await snapshot(context);
        return state.result;
      },
      options,
    ),
  );
}

/** Apply legacy format 0 -> 1 with a verified local backup and a journaled write set. */
export async function applyMigration(
  trackerPath: string,
  options: MigrationOptions = {},
): Promise<MigrationApplyResult> {
  return runWithMigrationErrors(() =>
    runTransaction(
      resolve(trackerPath),
      "migration-apply",
      async (context) => {
        const state = await snapshot(context);
        if (state.result.sourceVersion === TARGET_VERSION) return resultFor(state);
        const backupPath = await createVerifiedBackup(context, state.allFiles);
        const levelById = new Map(
          state.result.levels.map(({ issueId, level }) => [issueId, level]),
        );
        const reclassifiedIndex = reclassifyIndex(state.index, (entry) => {
          const level = levelById.get(entry.id);
          if (level === undefined) fail(`no derived level for '${entry.id}'.`);
          return getStatusCategory(level, entry.status, state.config) === "closed";
        });
        context.write("index.json", `${JSON.stringify(reclassifiedIndex, null, 2)}\n`);
        for (const [id, record] of state.issueFiles) {
          const event: Event = {
            type: "level-assigned",
            timestamp: new Date().toISOString(),
            author: "system",
            content: { level: record.level },
          };
          context.write(record.path, `${JSON.stringify([...record.events, event], null, 2)}\n`);
          // id is intentionally used only as a checked key; original events remain untouched and ordered.
          if (!state.result.levels.some((level) => level.issueId === id))
            fail(`no derived level for '${id}'.`);
        }
        context.write(
          FORMAT_PATH,
          `${JSON.stringify({ formatVersion: TARGET_VERSION }, null, 2)}\n`,
        );
        return resultFor(state, true, backupPath);
      },
      options,
    ),
  );
}
