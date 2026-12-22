import { existsSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import type {
  BlockagesAddParams,
  BlockagesAddResult,
  BlockagesDeleteParams,
  BlockagesDeleteResult,
  BlockagesListResult,
  BlockagesResolveParams,
  BlockagesResolveResult,
  CommentAddParams,
  CommentAddResult,
  CommentDeleteParams,
  CommentDeleteResult,
  CommentsListResult,
  CommentUpdateParams,
  CommentUpdateResult,
  ConfigFile,
  ConfigurationUpdateResult,
  ConfigurationViewResult,
  CreateParams,
  CreateResult,
  DependenciesFile,
  Event,
  EventsAddParams,
  EventsAddResult,
  EventsListParams,
  EventsListResult,
  HistoryResult,
  IndexEntry,
  InitResult,
  IssueDeleteParams,
  IssueDeleteResult,
  IssueId,
  IssueProperties,
  IssueStatus,
  ListParams,
  ListResult,
  MentionEntry,
  MentionsListResult,
  MentionsReadResult,
  MentionsRebuildResult,
  MentionsUnreadResult,
  MentionsViewResult,
  UpdateParams,
  UpdateResult,
  UserEntry,
  UsersFile,
  UsersListResult,
  UsersRegenerateParams,
  UsersRegenerateResult,
  UsersRegisterResult,
  UsersRevokeResult,
  ViewResult,
} from "../types";
import { isReservedEventType } from "../types";
import { resolveAuthor } from "./auth";
import { ErrorCodes, AgentrackError } from "./errors";
import { appendEvent, computeComments, computeState, replayEvents } from "./events";
import { atomicWriteJSON, readJSON } from "./file-io";
import { initializePlainTracker } from "./tracker-init";
import { generateCommentId, generateId } from "./id";
import {
  getLevelStatuses,
  getStatusCategory,
  validateLevel,
  validateLevelConfiguration,
  isValidStatus,
  matchesStatusFilter,
  validateConfigurationCompatibility,
  type LevelConfiguration,
} from "./level-config";
import {
  addChild,
  findEntry,
  getChildren,
  insertEntry,
  readIndex,
  removeChild,
  removeEntry,
  reclassifyIndex,
  updateEntry,
  writeIndex,
} from "./index-manager";
import { resolveTrackerDirUnsafe as resolveTrackerDir } from "./resolution";
import { resolveWorktreeOptionsUnsafe as resolveWorktreeOptions } from "./branch-config";
import { roadmapsService, milestonesTriggeringIssue } from "./roadmaps";
import type { MilestoneCreateInput, MilestoneRecord, MilestoneUpdateInput, RemainingWorkResult, RoadmapRecord } from "./roadmaps";
import { SessionReferencesService, type SessionReference, type SessionReferenceInput } from "./session-references";
import { runTrackerOperation } from "./tracker-transaction";
import { withPublicErrorsAsync } from "./public-errors";
import { currentTransactionContext } from "./transaction-context";
import {
  addBlockage,
  deleteBlockage,
  detectCycle,
  getImpactScore,
  readDependencies,
  removeAllBlockagesForIssue,
  resolveBlockage,
  writeDependencies,
} from "./dependency-manager";
import {
  addMentionEntries,
  extractMentions,
  findMentionByIdWithContext,
  readMentionsFileWithContext,
  rebuildMentionsIndex,
  removeCommentMentions,
  removeIssueMentions,
  writeMentionsFile,
} from "./mentions";

/**
 * Generate a token: tk_ + 8 random alphanumeric characters.
 */
function generateToken(): string {
  return `tk_${Math.random().toString(36).slice(2, 10)}`;
}

/** Resolve levels from authoritative events in v1, or parent chains for untouched legacy data. */
async function readIssueLevels(
  trackerDir: string,
  index: Awaited<ReturnType<typeof readIndex>>,
  config: LevelConfiguration,
): Promise<Map<IssueId, number>> {
  const markerPath = join(trackerDir, ".agentrack-format.json");
  let formatVersion = 0;
  if (existsSync(markerPath)) {
    const marker = await readJSON<{ formatVersion?: unknown }>(markerPath);
    if (marker.formatVersion !== 1) {
      throw new AgentrackError(
        ErrorCodes.INVALID_STATE.result,
        `Unsupported tracker format version '${String(marker.formatVersion)}'.`,
        ErrorCodes.INVALID_STATE.exitCode,
      );
    }
    formatVersion = 1;
  }
  const entries = [...index.open, ...index.closed];
  const computed = new Map<IssueId, ReturnType<typeof computeState>>();
  for (const entry of entries) {
    const events = await replayEvents(join(trackerDir, entry.path));
    const levelEvents = events.filter((event) => event.type === "level-assigned");
    const state = computeState(events, entry.id);
    if (formatVersion === 1 && (levelEvents.length !== 1 || state.level === undefined)) {
      throw new AgentrackError(
        ErrorCodes.INVALID_STATE.result,
        `Issue '${entry.id}' must have exactly one authoritative level-assigned event.`,
        ErrorCodes.INVALID_STATE.exitCode,
      );
    }
    if (formatVersion === 0 && levelEvents.length > 0) {
      throw new AgentrackError(
        ErrorCodes.INVALID_STATE.result,
        `Legacy issue '${entry.id}' contains level metadata without format version 1. Run explicit migration.`,
        ErrorCodes.INVALID_STATE.exitCode,
      );
    }
    computed.set(entry.id, state);
  }
  const levels = new Map<IssueId, number>();
  const visit = (id: IssueId, visiting = new Set<IssueId>()): number => {
    const existing = levels.get(id);
    if (existing !== undefined) return existing;
    if (visiting.has(id)) throw new AgentrackError(ErrorCodes.HIERARCHY_CONSTRAINT.result, `Hierarchy cycle includes '${id}'.`, ErrorCodes.HIERARCHY_CONSTRAINT.exitCode);
    const state = computed.get(id);
    if (!state) throw new AgentrackError(ErrorCodes.NOT_FOUND.result, `Parent issue '${id}' was not found.`, ErrorCodes.NOT_FOUND.exitCode);
    const next = new Set(visiting).add(id);
    const level = formatVersion === 1 ? state.level! : state.parentId === null ? 0 : visit(state.parentId, next) + 1;
    const error = validateLevel(level, config);
    if (error) throw new AgentrackError(ErrorCodes.HIERARCHY_CONSTRAINT.result, `Issue '${id}': ${error}`, ErrorCodes.HIERARCHY_CONSTRAINT.exitCode);
    levels.set(id, level);
    return level;
  };
  for (const entry of entries) visit(entry.id);
  return levels;
}

const TRACKER_PUBLIC_OPERATIONS = new Set<PropertyKey>([
  "roadmapsCreate", "roadmapsView", "roadmapsList", "roadmapsUpdate", "roadmapsDelete",
  "milestonesCreate", "milestonesView", "milestonesList", "milestonesUpdate", "milestonesDelete", "milestonesRemainingWork",
  "sessionReferencesAdd", "sessionReferencesList", "sessionReferencesRemove",
  "init", "configurationView", "configurationUpdate", "create", "list", "view", "update",
  "eventsList", "eventsAdd", "history", "issueDelete", "commentsAdd", "commentsUpdate", "commentsDelete", "commentsList",
  "blockagesAdd", "blockagesResolve", "blockagesDelete", "blockagesList",
  "usersRegister", "usersList", "usersRevoke", "usersRegenerate",
  "mentionsList", "mentionsView", "mentionsRead", "mentionsUnread", "mentionsRebuild",
]);

/**
 * Tracker — the main programmatic API for agentrack.
 *
 * Provides methods for issue CRUD, comments, blockages, user management,
 * and event history. The constructor accepts a `cwd` parameter that defaults
 * to `process.cwd()`. It does NOT validate that `.agentrack/` exists at
 * construction time — resolution happens on each method call.
 *
 * @example
 * ```typescript
 * import { Tracker } from "agentrack";
 *
 * const tracker = new Tracker("/path/to/project");
 * await tracker.init();
 * const created = await tracker.create({ title: "My first issue" });
 * if ("id" in created) console.log("Created", created.id);
 * ```
 */
export class Tracker {
  private cwd: string;
  private readonly sessionReferences = new SessionReferencesService();

  /**
   * Create a new Tracker instance.
   *
   * @param cwd - Working directory to resolve `.agentrack/` from. Defaults to `process.cwd()`.
   */
  constructor(cwd?: string) {
    this.cwd = cwd ?? process.cwd();
    // One outer boundary covers every public operation, including argument
    // evaluation and legacy methods that throw before entering a transaction.
    // Constructors remain I/O-free; each call is translated independently.
    return new Proxy(this, {
      get: (target, property, receiver) => {
        const member = Reflect.get(target, property, receiver) as unknown;
        if (!TRACKER_PUBLIC_OPERATIONS.has(property) || typeof member !== "function") return member;
        return (...args: unknown[]) => withPublicErrorsAsync(() => Reflect.apply(member, target, args));
      },
    });
  }

  private trackerDirectory(): string {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) throw new AgentrackError(ErrorCodes.NOT_INITIALIZED.result, "Tracker is not initialized.", ErrorCodes.NOT_INITIALIZED.exitCode);
    return trackerDir;
  }

  roadmapsCreate(input: { title: string; token?: string }): Promise<RoadmapRecord | AgentrackError> {
    return roadmapsService.createRoadmap(this.trackerDirectory(), input);
  }
  roadmapsView(id: string, token?: string): Promise<RoadmapRecord | AgentrackError> {
    return roadmapsService.viewRoadmap(this.trackerDirectory(), id, token);
  }
  roadmapsList(token?: string): Promise<RoadmapRecord[] | AgentrackError> {
    return roadmapsService.listRoadmaps(this.trackerDirectory(), token);
  }
  roadmapsUpdate(id: string, input: { title: string; token?: string }): Promise<RoadmapRecord | AgentrackError> {
    return roadmapsService.updateRoadmap(this.trackerDirectory(), id, input);
  }
  roadmapsDelete(id: string, token?: string): Promise<void | AgentrackError> {
    return roadmapsService.deleteRoadmap(this.trackerDirectory(), id, token);
  }
  milestonesCreate(input: MilestoneCreateInput): Promise<MilestoneRecord | AgentrackError> {
    return roadmapsService.createMilestone(this.trackerDirectory(), input);
  }
  milestonesView(id: string, token?: string): Promise<MilestoneRecord | AgentrackError> {
    return roadmapsService.viewMilestone(this.trackerDirectory(), id, token);
  }
  milestonesList(filter: { roadmapId?: string; token?: string } = {}): Promise<MilestoneRecord[] | AgentrackError> {
    return roadmapsService.listMilestones(this.trackerDirectory(), filter);
  }
  milestonesUpdate(id: string, changes: MilestoneUpdateInput): Promise<MilestoneRecord | AgentrackError> {
    return roadmapsService.updateMilestone(this.trackerDirectory(), id, changes);
  }
  milestonesDelete(id: string, token?: string): Promise<void | AgentrackError> {
    return roadmapsService.deleteMilestone(this.trackerDirectory(), id, token);
  }
  milestonesRemainingWork(id: string, token?: string): Promise<RemainingWorkResult | AgentrackError> {
    return roadmapsService.remainingWork(this.trackerDirectory(), id, token);
  }
  sessionReferencesAdd(id: IssueId, input: SessionReferenceInput): Promise<SessionReference | AgentrackError> {
    return this.sessionReferences.add(this.trackerDirectory(), id, input);
  }
  sessionReferencesList(id: IssueId): Promise<SessionReference[] | AgentrackError> {
    return this.sessionReferences.list(this.trackerDirectory(), id);
  }
  sessionReferencesRemove(id: IssueId, referenceId: string, author?: string): Promise<void | AgentrackError> {
    return this.sessionReferences.remove(this.trackerDirectory(), id, referenceId, author);
  }

  /**
   * Initialize a new agentrack data directory in `cwd`.
   *
   * Creates the directory structure with all initial files:
   * `config.json`, `index.json`, `dependencies.json`, `users.json`,
   * and an empty `issues/` subdirectory.
   *
   * When `dirName` is not provided, resolves the directory from the pointer
   * file (`.agentrack.json`) or falls back to `.agentrack/`.
   *
   * Initialization stages the complete directory and atomically renames it into
   * place while holding the same canonical local lock used by tracker operations.
   * Cooperating initializers cannot race; a non-cooperating external process can
   * still race the existence check and POSIX rename (which may replace an empty
   * directory), so this is not an absolute no-overwrite guarantee.
   *
   * @param dirName - Optional directory name override (e.g. ".testing")
   * @returns `{ result: "OK", path }` on success
   * @remarks Returns an AgentrackError INVALID_STATE if the destination already exists
   *
   * @example
   * ```typescript
   * const result = await tracker.init();
   * if ("path" in result) console.log("Created at", result.path);
   * ```
   */
  async init(dirName?: string): Promise<Extract<InitResult, { result: "OK" }> | AgentrackError> {
    const dir = dirName ?? resolveWorktreeOptions(this.cwd).dir;
    const trackerDir = resolve(join(this.cwd, dir));
    const result = await initializePlainTracker(trackerDir);
    if (result.result !== "created") {
      throw new AgentrackError(
        ErrorCodes.INVALID_STATE.result,
        "Cannot initialize tracker: destination already exists.",
        ErrorCodes.INVALID_STATE.exitCode,
      );
    }
    return { result: "OK", path: trackerDir };
  }

  /** Read the current tracker configuration. */
  async configurationView(): Promise<ConfigurationViewResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) return new AgentrackError(ErrorCodes.NOT_INITIALIZED.result, "Tracker is not initialized.", ErrorCodes.NOT_INITIALIZED.exitCode);
    return runTrackerOperation(trackerDir, "configuration-view", async (context) => {
      const config = await readJSON<ConfigFile>(join(context.trackerPath, "config.json"));
      const errors = validateLevelConfiguration(config);
      if (errors.length) return new AgentrackError(ErrorCodes.INVALID_STATE.result, errors.join("; "), ErrorCodes.INVALID_STATE.exitCode);
      return config;
    });
  }

  /** Replace the level/status configuration only when every existing issue remains valid. */
  async configurationUpdate(changes: Pick<ConfigFile, "nestingLevels" | "levelStatuses">): Promise<ConfigurationUpdateResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) return new AgentrackError(ErrorCodes.NOT_INITIALIZED.result, "Tracker is not initialized.", ErrorCodes.NOT_INITIALIZED.exitCode);
    return runTrackerOperation(trackerDir, "configuration-update", async (context) => {
      const path = join(context.trackerPath, "config.json");
      const current = await readJSON<ConfigFile>(path);
      const next: ConfigFile = { ...current, ...changes };
      const index = await readIndex(context.trackerPath);
      const levels = await readIssueLevels(context.trackerPath, index, current);
      const records = [...index.open, ...index.closed].map((entry) => ({ level: levels.get(entry.id)!, status: entry.status }));
      const errors = validateConfigurationCompatibility(next, records, current);
      if (errors.length) return new AgentrackError(ErrorCodes.INVALID_PARAMS.result, errors.join("; "), ErrorCodes.INVALID_PARAMS.exitCode);
      const reclassified = reclassifyIndex(index, (entry) => getStatusCategory(levels.get(entry.id)!, entry.status, next) === "closed");
      await atomicWriteJSON(path, next);
      await writeIndex(context.trackerPath, reclassified);
      return { result: "OK" };
    });
  }

  /**
   * Create a new issue.
   *
   * Generates a unique ID, creates the issue file with creation + update events,
   * and inserts an entry into the sorted index. Validates parent constraints if
   * `parentId` is provided.
   *
   * @param params - Creation parameters
   * @param params.title - The issue title (required)
   * @param params.description - Optional description, defaults to ""
   * @param params.status - Initial status, defaults to "idea"
   * @param params.priority - Priority 1-5, defaults to 3
   * @param params.assignee - Optional assignee, defaults to null
   * @param params.tags - Optional tags, defaults to []
   * @param params.parentId - Optional parent issue ID for hierarchy
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ id }` on success, or a AgentrackError on auth failure
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if parentId doesn't exist in index
   * Parent status does not restrict issue creation.
   *
   * @example
   * ```typescript
   * const result = await tracker.create({
   *   title: "Bug fix",
   *   priority: 1,
   *   tags: ["bug", "urgent"],
   * });
   * if ("id" in result) console.log("Created", result.id);
   * ```
   */
  async create(params: CreateParams): Promise<CreateResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "create", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const id = generateId();
      const issuePath = params.path ?? `issues/${id}.json`;
      const now = new Date().toISOString();

      const title = params.title;
      const description = params.description ?? "";
      const index = await readIndex(trackerDir);
      const levels = await readIssueLevels(trackerDir, index, config);
      const parentId = params.parentId ?? null;
      let level = 0;
      if (parentId !== null) {
        if (!findEntry(index, parentId)) {
          throw new AgentrackError(ErrorCodes.NOT_FOUND.result, `Parent issue \`${parentId}\` not found in index.`, ErrorCodes.NOT_FOUND.exitCode);
        }
        level = levels.get(parentId)! + 1;
      }
      if (params.level !== undefined && params.level !== level) {
        throw new AgentrackError(ErrorCodes.HIERARCHY_CONSTRAINT.result, `Requested level ${params.level} conflicts with parent-derived level ${level}.`, ErrorCodes.HIERARCHY_CONSTRAINT.exitCode);
      }
      const levelError = validateLevel(level, config);
      if (levelError) throw new AgentrackError(ErrorCodes.HIERARCHY_CONSTRAINT.result, levelError, ErrorCodes.HIERARCHY_CONSTRAINT.exitCode);
      const statuses = getLevelStatuses(level, config);
      const status: IssueStatus = params.status ?? statuses.pending[0]!;
      if (!isValidStatus(level, status, config)) {
        throw new AgentrackError(ErrorCodes.INVALID_PARAMS.result, `Status '${status}' is not configured for level ${level}.`, ErrorCodes.INVALID_PARAMS.exitCode);
      }
      if (!existsSync(join(trackerDir, ".agentrack-format.json"))) {
        throw new AgentrackError(ErrorCodes.INVALID_STATE.result, "Tracker format 0 must be explicitly migrated before creating level-assigned issues.", ErrorCodes.INVALID_STATE.exitCode);
      }
      const priority = params.priority ?? 3;
      const assignee = params.assignee ?? null;
      const tags = params.tags ?? [];

      // Build update content with only non-default values
      const updateContent: Partial<
        Pick<
          IssueProperties,
          "title" | "description" | "status" | "assignee" | "tags" | "priority" | "parentId"
        >
      > & { title: string } = { title };
      if (description) updateContent.description = description;
      if (status !== "idea") updateContent.status = status;
      if (priority !== 3) updateContent.priority = priority;
      if (assignee !== null) updateContent.assignee = assignee;
      if (parentId !== null) updateContent.parentId = parentId;
      if (tags.length > 0) updateContent.tags = tags;

      // Create issue file with two events: creation + update
      const creationEvent = { type: "creation" as const, timestamp: now, author };
      const levelEvent: Event = { type: "level-assigned", timestamp: now, author, content: { level } };
      const updateEvent = {
        type: "update" as const,
        timestamp: now,
        author,
        content: updateContent,
      };

      const issueFilePath = join(trackerDir, issuePath);
      await atomicWriteJSON(issueFilePath, [creationEvent, levelEvent, updateEvent]);

      // Build index entry and insert into index
      const entry: IndexEntry = {
        id,
        title,
        path: issuePath,
        status,
        assignee,
        parentId,
        tags,
        priority,
      };

      const updatedIndex = insertEntry(index, entry, getStatusCategory(level, status, config) === "closed");
      await writeIndex(trackerDir, updatedIndex);

      return { id };
    });
  }

  /**
   * List issues from the index with optional filters.
   *
   * Returns entries sorted by: priority ASC → impact score DESC → id ASC.
   * Impact score is the count of active issues this issue blocks.
   *
   * @param params - Optional filter parameters
   * @param params.status - Filter by status; "open" = all non-closed, "closed" = closed only
   * @param params.assignee - Filter by assignee name
   * @param params.tags - AND filter — issue must have ALL specified tags
   * @param params.parentId - Filter by parent ID; null = top-level issues only
   * @returns Array of index entries matching the filters
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError TOKEN_REQUIRED if auth mode is strict and no token provided
   *
   * @example
   * ```typescript
   * const openUrgent = await tracker.list({
   *   status: "open",
   *   tags: ["urgent"],
   *   parentId: null,
   * });
   * ```
   */
  async list(params?: ListParams): Promise<ListResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "list", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: false });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const index = await readIndex(trackerDir);
      const levels = await readIssueLevels(trackerDir, index, config);

      // Status names and category names are separate filters; "closed" is never overloaded.
      let filtered = [...index.open, ...index.closed].filter((entry) => {
        const level = levels.get(entry.id);
        return level !== undefined && matchesStatusFilter(level, entry.status, params ?? {}, config);
      });

      if (params?.assignee) {
        filtered = filtered.filter((e) => e.assignee === params.assignee);
      }

      if (params?.tags && params.tags.length > 0) {
        filtered = filtered.filter((e) => params.tags?.every((tag) => e.tags.includes(tag)));
      }

      if (params?.parentId !== undefined) {
        if (params.parentId === null) {
          filtered = filtered.filter((e) => e.parentId === null);
        } else {
          filtered = filtered.filter((e) => e.parentId === params.parentId);
        }
      }

      // Read dependencies once for impact score
      let deps: DependenciesFile | null = null;

      // Sort: priority ASC → impact DESC → id ASC
      if (new Set(filtered.map((entry) => entry.priority)).size < filtered.length) {
        deps = await readDependencies(trackerDir);
      }
      filtered.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        const impactA = getImpactScore(deps!, a.id);
        const impactB = getImpactScore(deps!, b.id);
        if (impactA !== impactB) return impactB - impactA;
        return a.id.localeCompare(b.id);
      });

      return filtered;
    });
  }

  /**
   * View a single issue's full computed state.
   *
   * Replays all events from the issue file to produce the current computed state,
   * including all property values and timestamps.
   *
   * @param id - The issue ID to look up
   * @returns The full computed issue state, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   *
   * @example
   * ```typescript
   * const issue = await tracker.view("abc123def4");
   * if ("title" in issue) console.log(issue.title, issue.status);
   * ```
   */
  async view(id: IssueId): Promise<ViewResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "view", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: false });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const events = await replayEvents(issueFilePath);
      const state = computeState(events, id);
      const levels = await readIssueLevels(trackerDir, index, config);
      const level = levels.get(id);
      if (level !== undefined) state.level = level;
      return state;
    });
  }

  /**
   * Update an existing issue.
   *
   * Appends an update event to the issue file, recomputes state, and updates the index.
   * Updates only the requested issue. Reparenting updates the hierarchy index, but status
   * changes do not promote ancestors, cascade to children, or resolve dependencies.
   *
   * @param id - The issue ID to update
   * @param params - Update parameters (at least one field required besides author)
   * @param params.title - New title
   * @param params.description - New description
   * @param params.status - New status
   * @param params.assignee - New assignee, or null to clear
   * @param params.tags - New tags (replaces existing)
   * @param params.priority - New priority (1-5)
   * @param params.parentId - New parent ID, or null to detach
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or a AgentrackError on auth failure
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError INVALID_PARAMS if no fields provided besides author
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   * @remarks Returns an AgentrackError HIERARCHY_CONSTRAINT if hierarchy constraints are violated
   *
   * @example
   * ```typescript
   * await tracker.update("abc123def4", { status: "in-progress", priority: 2 });
   * ```
   */
  async update(id: IssueId, params: UpdateParams): Promise<UpdateResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "update", async (context) => {
      const trackerDir = context.trackerPath;

      // Validate at least one field provided (besides author)
      const hasField =
        params.title !== undefined ||
        params.description !== undefined ||
        params.status !== undefined ||
        params.assignee !== undefined ||
        params.tags !== undefined ||
        params.priority !== undefined ||
        params.parentId !== undefined;

      if (!hasField) {
        throw new AgentrackError(
          ErrorCodes.INVALID_PARAMS.result,
          "At least one field must be provided for update.",
          ErrorCodes.INVALID_PARAMS.exitCode,
        );
      }

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      // Resolve this issue's level and validate status/reparent constraints under the lock.
      const levels = await readIssueLevels(trackerDir, index, config);
      const currentLevel = levels.get(id)!;
      if (params.status !== undefined && !isValidStatus(currentLevel, params.status, config)) {
        throw new AgentrackError(ErrorCodes.INVALID_PARAMS.result, `Status '${params.status}' is not configured for level ${currentLevel}.`, ErrorCodes.INVALID_PARAMS.exitCode);
      }
      const oldParentId = entry.parentId;

      // Validate structural reparenting constraints while preserving stored depth.
      if (params.parentId !== undefined && params.parentId !== oldParentId) {
        if (params.parentId !== null) {
          const newParentEntry = findEntry(index, params.parentId);
          if (!newParentEntry) {
            throw new AgentrackError(
              ErrorCodes.NOT_FOUND.result,
              `Parent issue \`${params.parentId}\` not found in index.`,
              ErrorCodes.NOT_FOUND.exitCode,
            );
          }
          if (currentLevel === 0 || levels.get(params.parentId) !== currentLevel - 1) {
            throw new AgentrackError(ErrorCodes.HIERARCHY_CONSTRAINT.result, `Reparenting issue '${id}' must preserve level ${currentLevel}; its parent must be at level ${currentLevel - 1}.`, ErrorCodes.HIERARCHY_CONSTRAINT.exitCode);
          }
          const descendantIds = new Set<IssueId>();
          const visitDescendants = (parentId: IssueId): void => {
            for (const childId of getChildren(index, parentId)) {
              if (!descendantIds.has(childId)) {
                descendantIds.add(childId);
                visitDescendants(childId);
              }
            }
          };
          visitDescendants(id);
          if (params.parentId === id || descendantIds.has(params.parentId)) {
            throw new AgentrackError(
              ErrorCodes.HIERARCHY_CONSTRAINT.result,
              `Cannot reparent issue \`${id}\` under itself or one of its descendants (\`${params.parentId}\`).`,
              ErrorCodes.HIERARCHY_CONSTRAINT.exitCode,
            );
          }
        } else if (currentLevel !== 0) {
          throw new AgentrackError(ErrorCodes.HIERARCHY_CONSTRAINT.result, `Issue '${id}' at level ${currentLevel} cannot be detached without changing depth.`, ErrorCodes.HIERARCHY_CONSTRAINT.exitCode);
        }
      }

      // ── Build and append update event ──────────────────────────────

      // Build update event content with only the provided fields
      const content: Partial<
        Pick<
          IssueProperties,
          "title" | "description" | "status" | "assignee" | "tags" | "priority" | "parentId"
        >
      > = {};
      if (params.title !== undefined) content.title = params.title;
      if (params.description !== undefined) content.description = params.description;
      if (params.status !== undefined) content.status = params.status;
      if (params.assignee !== undefined) content.assignee = params.assignee;
      if (params.tags !== undefined) content.tags = params.tags;
      if (params.priority !== undefined) content.priority = params.priority;
      if (params.parentId !== undefined) content.parentId = params.parentId;

      const now = new Date().toISOString();

      const updateEvent = {
        type: "update" as const,
        timestamp: now,
        author,
        content,
      };

      // Append event to issue file
      await appendEvent(issueFilePath, updateEvent);

      // Recompute state from all events
      const events = await replayEvents(issueFilePath);
      const computed = computeState(events, id);

      // Update index entry with new computed values
      let updatedIndex = updateEntry(index, id, {
        title: computed.title,
        status: computed.status,
        assignee: computed.assignee,
        parentId: computed.parentId,
        tags: computed.tags,
        priority: computed.priority,
      }, getStatusCategory(currentLevel, computed.status, config) === "closed");

      // ── Hierarchy handling (after event append, before index write) ─

      // Handle reparenting (childrenOf updates)
      if (params.parentId !== undefined && params.parentId !== oldParentId) {
        // Detach from old parent
        if (oldParentId !== null) {
          updatedIndex = removeChild(updatedIndex, oldParentId, id);
        }
        // Attach to new parent; hierarchy changes do not mutate other issues.
        if (params.parentId !== null) {
          updatedIndex = addChild(updatedIndex, params.parentId, id);
        }
      }

      await writeIndex(trackerDir, updatedIndex);

      return { result: "OK" };
    });
  }

  /**
   * Get the raw events for an issue, optionally filtered by type.
   *
   * Returns the complete array of events stored in the issue file in
   * chronological order. When `params.type` is provided, the result is filtered
   * to events whose `type` equals it exactly (reserved or custom).
   *
   * @param id - The issue ID to look up
   * @param params - Optional parameters
   * @param params.type - Optional exact-match type filter
   * @returns Array of events, or an AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   *
   * @example
   * ```typescript
   * const events = await tracker.eventsList("abc123def4", { type: "comment" });
   * if (Array.isArray(events)) {
   *   for (const event of events) console.log(event.type, event.timestamp);
   * }
   * ```
   */
  async eventsList(id: IssueId, params: EventsListParams = {}): Promise<EventsListResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "eventsList", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: false });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const events = await replayEvents(issueFilePath);
      if (params.type !== undefined) {
        return events.filter((event) => event.type === params.type);
      }
      return events;
    });
  }

  /**
   * Append a custom event to an issue's event log.
   *
   * The event `type` must be a non-empty string that does not collide with a
   * reserved agentrack event type (see {@link RESERVED_EVENT_TYPES}). The
   * `content` must be a plain JSON object. Agentrack auto-attaches the
   * `timestamp` (ISO 8601) and the resolved `author`. Custom events are never
   * interpreted by state computation, but they DO bump `updatedAt`.
   *
   * @param id - The issue ID to append to
   * @param params - Event parameters
   * @param params.type - Caller-chosen event type; must not be reserved
   * @param params.content - Arbitrary JSON object payload
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or an AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   *
   * @example
   * ```typescript
   * await tracker.eventsAdd("abc123def4", {
   *   type: "label.added",
   *   content: { label: "bug" },
   * });
   * ```
   */
  async eventsAdd(id: IssueId, params: EventsAddParams): Promise<EventsAddResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "eventsAdd", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      // Validate type
      if (typeof params.type !== "string" || params.type.trim().length === 0) {
        return new AgentrackError(
          ErrorCodes.INVALID_PARAMS.result,
          "Event `type` must be a non-empty string.",
          ErrorCodes.INVALID_PARAMS.exitCode,
        );
      }
      if (isReservedEventType(params.type)) {
        return new AgentrackError(
          ErrorCodes.RESERVED_EVENT_TYPE.result,
          `Event type \`${params.type}\` is reserved by agentrack. Choose a non-reserved, namespaced type (e.g. \`label.added\`).`,
          ErrorCodes.RESERVED_EVENT_TYPE.exitCode,
        );
      }

      // Validate content — must be a plain object (not null, not array)
      if (
        typeof params.content !== "object" ||
        params.content === null ||
        Array.isArray(params.content)
      ) {
        return new AgentrackError(
          ErrorCodes.INVALID_PARAMS.result,
          "Event `content` must be a plain JSON object.",
          ErrorCodes.INVALID_PARAMS.exitCode,
        );
      }

      const customEvent = {
        type: params.type,
        timestamp: new Date().toISOString(),
        author,
        content: params.content,
      };

      await appendEvent(issueFilePath, customEvent);

      return { result: "OK" };
    });
  }

  /**
   * Get the raw event history for an issue.
   *
   * @deprecated Use {@link Tracker.eventsList} instead. This is a back-compat
   * alias that delegates to `eventsList` with no type filter.
   *
   * @param id - The issue ID to look up
   * @returns Array of events, or an AgentrackError
   */
  async history(id: IssueId): Promise<HistoryResult> {
    return this.eventsList(id);
  }

  /**
   * Hard delete an unreferenced issue from the index, mentions, and event files.
   * Deletion is rejected while children or dependency edges refer to the issue; callers
   * must explicitly remove those references first.
   *
   * @param id - The issue ID to delete
   * @param params - Optional parameters
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK", deletedIds }` containing the deleted ID, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   *
   * @example
   * ```typescript
   * const result = await tracker.issueDelete("abc123def4");
   * if ("deletedIds" in result) console.log("Deleted:", result.deletedIds);
   * ```
   */
  async issueDelete(id: IssueId, _params?: IssueDeleteParams): Promise<IssueDeleteResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "issueDelete", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const milestoneRefs = await milestonesTriggeringIssue(context, id);
      if (milestoneRefs.length > 0) {
        throw new AgentrackError(
          ErrorCodes.HIERARCHY_CONSTRAINT.result,
          `Cannot delete issue \`${id}\` while milestones reference it (${milestoneRefs.join(", ")}). Unlink or delete those milestones first.`,
          ErrorCodes.HIERARCHY_CONSTRAINT.exitCode,
        );
      }

      let deps = await readDependencies(trackerDir);
      const childIds = getChildren(index, id);
      const blockageRefs = [
        ...(deps.blockedBy[id] ?? []).map((edge) => edge.blockerId),
        ...(deps.blocks[id] ?? []).map((edge) => edge.blockedId),
      ];
      if (childIds.length > 0 || blockageRefs.length > 0) {
        const references = [
          ...(childIds.length > 0 ? [`children: ${childIds.join(", ")}`] : []),
          ...(blockageRefs.length > 0 ? [`blockages: ${[...new Set(blockageRefs)].join(", ")}`] : []),
        ];
        throw new AgentrackError(
          ErrorCodes.HIERARCHY_CONSTRAINT.result,
          `Cannot delete issue \`${id}\` while it is referenced (${references.join("; ")}). Remove the relationships and reparent or delete its children first.`,
          ErrorCodes.HIERARCHY_CONSTRAINT.exitCode,
        );
      }

      // Collect descendants recursively (empty after the child-reference check).
      const collectDescendants = (parentId: IssueId): IssueId[] => {
        const childIds = getChildren(index, parentId);
        const result: IssueId[] = [];
        for (const childId of childIds) {
          // Recurse into this child's children first (depth-first)
          result.push(...collectDescendants(childId));
          result.push(childId);
        }
        return result;
      };

      const descendantIds = collectDescendants(id);

      let updatedIndex = index;

      // Delete descendants (leaves first, parents last)
      for (const descendantId of descendantIds) {
        const descendantEntry = findEntry(updatedIndex, descendantId);

        // Clean blockages
        deps = removeAllBlockagesForIssue(deps, descendantId);

        // Clean mentions
        await removeIssueMentions(trackerDir, descendantId);

        // Delete event file from disk
        if (descendantEntry) {
          const filePath = join(trackerDir, descendantEntry.path);
          currentTransactionContext()!.delete(
            relative(currentTransactionContext()!.trackerPath, filePath),
          );

          // Remove from parent's childrenOf
          if (descendantEntry.parentId) {
            updatedIndex = removeChild(updatedIndex, descendantEntry.parentId, descendantId);
          }
        }

        // Remove childrenOf key for this descendant (cleanup)
        if (updatedIndex.childrenOf[descendantId]) {
          const { [descendantId]: _, ...restChildrenOf } = updatedIndex.childrenOf;
          updatedIndex = { ...updatedIndex, childrenOf: restChildrenOf };
        }

        // Remove from index
        updatedIndex = removeEntry(updatedIndex, descendantId);
      }

      // Delete the target issue itself
      // Clean blockages
      deps = removeAllBlockagesForIssue(deps, id);

      // Clean mentions
      await removeIssueMentions(trackerDir, id);

      // Delete event file from disk
      const filePath = join(trackerDir, entry.path);
      currentTransactionContext()!.delete(
        relative(currentTransactionContext()!.trackerPath, filePath),
      );

      // Remove from parent's childrenOf
      if (entry.parentId) {
        updatedIndex = removeChild(updatedIndex, entry.parentId, id);
      }

      // Remove childrenOf key for target (cleanup)
      if (updatedIndex.childrenOf[id]) {
        const { [id]: _, ...restChildrenOf } = updatedIndex.childrenOf;
        updatedIndex = { ...updatedIndex, childrenOf: restChildrenOf };
      }

      // Remove from index
      updatedIndex = removeEntry(updatedIndex, id);

      // Write updated files
      await writeIndex(trackerDir, updatedIndex);
      await writeDependencies(trackerDir, deps);

      return { result: "OK", deletedIds: [...descendantIds, id] };
    });
  }

  // ─── Comments ─────────────────────────────────────────────────────

  /**
   * Add a comment to an issue.
   *
   * Appends a comment event to the issue file with a newly generated comment ID.
   *
   * @param id - The issue ID to comment on
   * @param params - Comment parameters
   * @param params.content - The comment content
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK", commentId }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   *
   * @example
   * ```typescript
   * const result = await tracker.commentsAdd("abc123def4", {
   *   content: "This looks like a duplicate.",
   * });
   * if ("commentId" in result) console.log("Added comment", result.commentId);
   * ```
   */
  async commentsAdd(id: IssueId, params: CommentAddParams): Promise<CommentAddResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "commentsAdd", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const commentId = generateCommentId();
      const now = new Date().toISOString();

      const commentEvent = {
        type: "comment" as const,
        timestamp: now,
        author,
        content: { id: commentId, content: params.content },
      };

      await appendEvent(issueFilePath, commentEvent);

      // Index mentions
      const registeredUsers = users.users.map((u) => u.name);
      const mentionedUsers = extractMentions(params.content, registeredUsers);
      if (mentionedUsers.length > 0) {
        const mentionEntries: MentionEntry[] = mentionedUsers.map((userName) => ({
          id: generateId(),
          createdAt: now,
          mentionedUser: userName,
          mentionedBy: author,
          issueId: id,
          commentId,
          isRead: false,
        }));
        await addMentionEntries(trackerDir, mentionEntries);
      }

      return { result: "OK", commentId };
    });
  }

  /**
   * Update an existing comment.
   *
   * Validates that the comment exists (not soft-deleted), then appends
   * a comment-update event to the issue file.
   *
   * @param id - The issue ID containing the comment
   * @param commentId - The comment ID to update
   * @param params - Update parameters
   * @param params.content - The new comment content
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   * @remarks Returns an AgentrackError COMMENT_NOT_FOUND if comment ID is not found
   */
  async commentsUpdate(
    id: IssueId,
    commentId: string,
    params: CommentUpdateParams,
  ): Promise<CommentUpdateResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "commentsUpdate", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const events = await replayEvents(issueFilePath);
      const comments = computeComments(events);
      if (!comments.find((c) => c.id === commentId)) {
        throw new AgentrackError(
          ErrorCodes.COMMENT_NOT_FOUND.result,
          `Comment \`${commentId}\` not found.`,
          ErrorCodes.COMMENT_NOT_FOUND.exitCode,
        );
      }

      const now = new Date().toISOString();

      const updateEvent = {
        type: "comment-update" as const,
        timestamp: now,
        author,
        content: { id: commentId, content: params.content },
      };

      await appendEvent(issueFilePath, updateEvent);

      // Re-index mentions: remove old, add new
      await removeCommentMentions(trackerDir, commentId);
      const registeredUsers = users.users.map((u) => u.name);
      const mentionedUsers = extractMentions(params.content, registeredUsers);
      if (mentionedUsers.length > 0) {
        const mentionEntries: MentionEntry[] = mentionedUsers.map((userName) => ({
          id: generateId(),
          createdAt: now,
          mentionedUser: userName,
          mentionedBy: author,
          issueId: id,
          commentId,
          isRead: false,
        }));
        await addMentionEntries(trackerDir, mentionEntries);
      }

      return { result: "OK" };
    });
  }

  /**
   * Delete a comment from an issue (soft-delete).
   *
   * Validates that the comment exists and is not already deleted, then appends
   * a comment-delete event. Deleted comments are excluded from computed output
   * but remain in the event log for audit purposes.
   *
   * @param id - The issue ID containing the comment
   * @param commentId - The comment ID to delete
   * @param params - Optional parameters
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   * @remarks Returns an AgentrackError COMMENT_NOT_FOUND if comment ID is not found or already deleted
   */
  async commentsDelete(
    id: IssueId,
    commentId: string,
    params?: CommentDeleteParams,
  ): Promise<CommentDeleteResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "commentsDelete", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params?.author ?? authResult.author;

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const events = await replayEvents(issueFilePath);
      const comments = computeComments(events);
      if (!comments.find((c) => c.id === commentId)) {
        throw new AgentrackError(
          ErrorCodes.COMMENT_NOT_FOUND.result,
          `Comment \`${commentId}\` not found.`,
          ErrorCodes.COMMENT_NOT_FOUND.exitCode,
        );
      }

      const now = new Date().toISOString();

      const deleteEvent = {
        type: "comment-delete" as const,
        timestamp: now,
        author,
        content: { id: commentId },
      };

      await appendEvent(issueFilePath, deleteEvent);

      // Remove mentions for the deleted comment
      await removeCommentMentions(trackerDir, commentId);

      return { result: "OK" };
    });
  }

  /**
   * List all non-deleted comments for an issue.
   *
   * Replays all comment-related events to produce the current computed
   * comment list, excluding soft-deleted comments.
   *
   * @param id - The issue ID to list comments for
   * @returns Array of computed comments, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   * @remarks Returns an AgentrackError ISSUE_MISSING if index entry exists but file is missing
   *
   * @example
   * ```typescript
   * const comments = await tracker.commentsList("abc123def4");
   * if (Array.isArray(comments)) {
   *   for (const c of comments) console.log(c.author, c.content);
   * }
   * ```
   */
  async commentsList(id: IssueId): Promise<CommentsListResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "commentsList", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: false });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const index = await readIndex(trackerDir);
      const entry = findEntry(index, id);
      if (!entry) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, entry.path);
      if (!existsSync(issueFilePath)) {
        throw new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${id}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const events = await replayEvents(issueFilePath);
      return computeComments(events);
    });
  }

  // ─── Blockages ────────────────────────────────────────────────────

  /**
   * Add blockage dependencies to an issue.
   *
   * Batch atomic: if adding any blocker would create a cycle, the entire batch
   * is rejected and no changes are written. Validates that both the blocked issue
   * and all blocker issues exist in the index.
   *
   * @param blockedId - The issue that is blocked
   * @param params - Blockage parameters
   * @param params.blockerIds - Array of blocker issue IDs
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if blockedId or any blockerId is not in the index
   * @remarks Returns an AgentrackError BLOCKAGE_CYCLE if adding the blockage would create a cycle
   *
   * @example
   * ```typescript
   * await tracker.blockagesAdd("blocked001", {
   *   blockerIds: ["blocker001", "blocker002"],
   * });
   * ```
   */
  async blockagesAdd(blockedId: IssueId, params: BlockagesAddParams): Promise<BlockagesAddResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "blockagesAdd", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);

      // Validate blockedId exists
      if (!findEntry(index, blockedId)) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${blockedId}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      // Validate all blockerIds exist
      for (const blockerId of params.blockerIds) {
        if (!findEntry(index, blockerId)) {
          throw new AgentrackError(
            ErrorCodes.NOT_FOUND.result,
            `Issue \`${blockerId}\` not found in index.`,
            ErrorCodes.NOT_FOUND.exitCode,
          );
        }
      }

      const deps = await readDependencies(trackerDir);

      // Projected state: deep clone and validate cycle for each blocker
      let projected = {
        blockedBy: { ...deps.blockedBy },
        blocks: { ...deps.blocks },
      };

      for (const blockerId of params.blockerIds) {
        projected = addBlockage(projected, blockedId, blockerId);
        if (detectCycle(projected, blockedId, blockerId)) {
          throw new AgentrackError(
            ErrorCodes.BLOCKAGE_CYCLE.result,
            `Blockage would create a cycle: \`${blockedId}\` → ... → \`${blockerId}\`.`,
            ErrorCodes.BLOCKAGE_CYCLE.exitCode,
          );
        }
      }

      // All passed — write projected state
      await writeDependencies(trackerDir, projected);

      // Append events to blockedId's issue file
      const blockedEntry = findEntry(index, blockedId)!;
      const issueFilePath = join(trackerDir, blockedEntry.path);

      for (const blockerId of params.blockerIds) {
        const now = new Date().toISOString();
        const event: Event = {
          type: "blockage-added",
          timestamp: now,
          author,
          content: { blockerId },
        };
        await appendEvent(issueFilePath, event);
      }

      return { result: "OK" };
    });
  }

  /**
   * Resolve blockage dependencies for an issue.
   *
   * Marks the specified blockages as "resolved" in the dependencies file
   * and appends blockage-resolved events to the blocked issue's file.
   *
   * @param blockedId - The issue that was blocked
   * @param params - Resolve parameters
   * @param params.blockerIds - Array of blocker issue IDs to resolve
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if blockedId is not in the index
   *
   * @example
   * ```typescript
   * await tracker.blockagesResolve("blocked001", { blockerIds: ["blocker001"] });
   * ```
   */
  async blockagesResolve(
    blockedId: IssueId,
    params: BlockagesResolveParams,
  ): Promise<BlockagesResolveResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "blockagesResolve", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);

      if (!findEntry(index, blockedId)) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${blockedId}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      let deps = await readDependencies(trackerDir);
      for (const blockerId of params.blockerIds) {
        if (!(deps.blockedBy[blockedId] ?? []).some((edge) => edge.blockerId === blockerId)) {
          throw new AgentrackError(
            ErrorCodes.NOT_FOUND.result,
            `Blockage from \`${blockerId}\` to \`${blockedId}\` does not exist.`,
            ErrorCodes.NOT_FOUND.exitCode,
          );
        }
      }

      for (const blockerId of params.blockerIds) {
        deps = resolveBlockage(deps, blockedId, blockerId);
      }

      await writeDependencies(trackerDir, deps);

      // Append events
      const blockedEntry = findEntry(index, blockedId)!;
      const issueFilePath = join(trackerDir, blockedEntry.path);

      for (const blockerId of params.blockerIds) {
        const now = new Date().toISOString();
        const event: Event = {
          type: "blockage-resolved",
          timestamp: now,
          author,
          content: { blockerId },
        };
        await appendEvent(issueFilePath, event);
      }

      return { result: "OK" };
    });
  }

  /**
   * Delete blockage dependencies for an issue.
   *
   * Removes the specified blockage entries entirely from the dependencies file
   * (not a soft-delete — entries are removed) and appends blockage-deleted events
   * to the blocked issue's file.
   *
   * @param blockedId - The issue that was blocked
   * @param params - Delete parameters
   * @param params.blockerIds - Array of blocker issue IDs to delete
   * @param params.author - Override author (resolved by auth layer if not provided)
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if blockedId is not in the index
   *
   * @example
   * ```typescript
   * await tracker.blockagesDelete("blocked001", { blockerIds: ["blocker001"] });
   * ```
   */
  async blockagesDelete(
    blockedId: IssueId,
    params: BlockagesDeleteParams,
  ): Promise<BlockagesDeleteResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "blockagesDelete", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const author = params.author ?? authResult.author;

      const index = await readIndex(trackerDir);

      if (!findEntry(index, blockedId)) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${blockedId}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      let deps = await readDependencies(trackerDir);
      for (const blockerId of params.blockerIds) {
        if (!(deps.blockedBy[blockedId] ?? []).some((edge) => edge.blockerId === blockerId)) {
          throw new AgentrackError(
            ErrorCodes.NOT_FOUND.result,
            `Blockage from \`${blockerId}\` to \`${blockedId}\` does not exist.`,
            ErrorCodes.NOT_FOUND.exitCode,
          );
        }
      }

      for (const blockerId of params.blockerIds) {
        deps = deleteBlockage(deps, blockedId, blockerId);
      }

      await writeDependencies(trackerDir, deps);

      // Append events
      const blockedEntry = findEntry(index, blockedId)!;
      const issueFilePath = join(trackerDir, blockedEntry.path);

      for (const blockerId of params.blockerIds) {
        const now = new Date().toISOString();
        const event: Event = {
          type: "blockage-deleted",
          timestamp: now,
          author,
          content: { blockerId },
        };
        await appendEvent(issueFilePath, event);
      }

      return { result: "OK" };
    });
  }

  /**
   * List all blockage info for an issue.
   *
   * Returns both directions: what blocks this issue (`blockedBy`) and
   * what this issue blocks (`blocks`).
   *
   * @param id - The issue ID to look up blockages for
   * @returns Blockage info with `blockedBy` and `blocks` arrays, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError NOT_FOUND if issue ID is not in the index
   *
   * @example
   * ```typescript
   * const info = await tracker.blockagesList("abc123def4");
   * if ("issueId" in info) {
   *   console.log("Blocked by:", info.blockedBy.length);
   *   console.log("Blocks:", info.blocks.length);
   * }
   * ```
   */
  async blockagesList(id: IssueId): Promise<BlockagesListResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "blockagesList", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: false });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const index = await readIndex(trackerDir);

      if (!findEntry(index, id)) {
        throw new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${id}\` not found in index.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const deps = await readDependencies(trackerDir);

      return {
        issueId: id,
        blockedBy: deps.blockedBy[id] ?? [],
        blocks: deps.blocks[id] ?? [],
      };
    });
  }

  // ─── User Management ──────────────────────────────────────────────

  /**
   * Register a new user.
   *
   * Bootstrap mechanism — does NOT require authentication.
   * Generates a unique token (`tk_` + 8 random alphanumeric chars) for the user.
   * Names are stored lowercase. The name "anonymous" is reserved.
   *
   * @param name - The user name to register (stored lowercase)
   * @returns `{ result: "OK", name, token }` on success, or `AgentrackError` with `USER_ALREADY_EXISTS`
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   *
   * @example
   * ```typescript
   * const result = await tracker.usersRegister("Alice");
   * if ("token" in result) console.log("Token:", result.token);
   * ```
   */
  async usersRegister(name: string): Promise<UsersRegisterResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "usersRegister", async (context) => {
      const trackerDir = context.trackerPath;

      const lowerName = name.toLowerCase();

      // Reject reserved name
      if (lowerName === "anonymous") {
        return new AgentrackError(
          ErrorCodes.USER_ALREADY_EXISTS.result,
          `"anonymous" is a reserved name and cannot be registered.`,
          ErrorCodes.USER_ALREADY_EXISTS.exitCode,
        );
      }

      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));

      // Check uniqueness
      if (users.users.find((u) => u.name === lowerName)) {
        return new AgentrackError(
          ErrorCodes.USER_ALREADY_EXISTS.result,
          `User "${lowerName}" already exists.`,
          ErrorCodes.USER_ALREADY_EXISTS.exitCode,
        );
      }

      const token = generateToken();
      const newUser: UserEntry = {
        name: lowerName,
        token,
        registeredAt: new Date().toISOString(),
      };

      users.users.push(newUser);
      await atomicWriteJSON(join(trackerDir, "users.json"), users);

      return { result: "OK", name: lowerName, token };
    });
  }

  /**
   * List all registered users with tokens stripped.
   *
   * Returns public user info (name and registration date) without exposing tokens.
   * Auth requirements depend on the configured mode (read operation).
   *
   * @returns Array of user info objects (no tokens)
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError TOKEN_REQUIRED if auth mode is strict and no token provided
   *
   * @example
   * ```typescript
   * const users = await tracker.usersList();
   * for (const u of users) console.log(u.name, u.registeredAt);
   * ```
   */
  async usersList(): Promise<UsersListResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "usersList", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: false });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      return users.users.map((u) => ({
        name: u.name,
        registeredAt: u.registeredAt,
      }));
    });
  }

  /**
   * Revoke (remove) a user from the system.
   *
   * Removes the user and their token from the users file.
   * Requires authentication (write operation).
   *
   * @param name - The user name to revoke (case-insensitive)
   * @returns `{ result: "OK" }` on success, or `AgentrackError` with `USER_NOT_FOUND`
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError TOKEN_REQUIRED if no token provided in auth-required mode
   *
   * @example
   * ```typescript
   * const result = await tracker.usersRevoke("alice");
   * if (!("exitCode" in result)) console.log("User revoked.");
   * ```
   */
  async usersRevoke(name: string): Promise<UsersRevokeResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "usersRevoke", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const lowerName = name.toLowerCase();
      const userIndex = users.users.findIndex((u) => u.name === lowerName);
      if (userIndex === -1) {
        return new AgentrackError(
          ErrorCodes.USER_NOT_FOUND.result,
          `User "${lowerName}" not found.`,
          ErrorCodes.USER_NOT_FOUND.exitCode,
        );
      }

      users.users.splice(userIndex, 1);
      await atomicWriteJSON(join(trackerDir, "users.json"), users);

      return { result: "OK" };
    });
  }

  /**
   * Regenerate a user's authentication token.
   *
   * Self-service only — the authenticated caller must be the target user.
   * Generates a new token and replaces the old one in the users file.
   *
   * In open-auth mode the ambient `AGT_USER_TOKEN` env var is typically absent,
   * so the caller should pass an explicit `token` to prove identity and avoid
   * the self-service check failing against the default ("anonymous") user.
   *
   * @param name - The user name whose token to regenerate (case-insensitive)
   * @param params - Optional parameters
   * @param params.token - Explicit token to authenticate the caller (overrides `AGT_USER_TOKEN`)
   * @returns `{ result: "OK", name, token }` with the new token, or an `AgentrackError`
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError TOKEN_REQUIRED if no token provided
   *
   * @example
   * ```typescript
   * const result = await tracker.usersRegenerate("alice", { token: "tk_abc12345" });
   * if ("token" in result) console.log("New token:", result.token);
   * ```
   */
  async usersRegenerate(
    name: string,
    params?: UsersRegenerateParams,
  ): Promise<UsersRegenerateResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "usersRegenerate", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({
        config,
        users,
        requiresWrite: true,
        ...(params?.token !== undefined ? { token: params.token } : {}),
      });
      if (authResult instanceof AgentrackError) {
        throw authResult;
      }

      const callerName = authResult.author;
      const lowerName = name.toLowerCase();

      // Self-service check: caller must be the target user
      if (callerName !== lowerName) {
        return new AgentrackError(
          ErrorCodes.INVALID_TOKEN.result,
          "You can only regenerate your own token.",
          ErrorCodes.INVALID_TOKEN.exitCode,
        );
      }

      const user = users.users.find((u) => u.name === lowerName);
      if (!user) {
        return new AgentrackError(
          ErrorCodes.USER_NOT_FOUND.result,
          `User "${lowerName}" not found.`,
          ErrorCodes.USER_NOT_FOUND.exitCode,
        );
      }

      const newToken = generateToken();
      user.token = newToken;
      await atomicWriteJSON(join(trackerDir, "users.json"), users);

      return { result: "OK", name: lowerName, token: newToken };
    });
  }

  // ─── Mentions ─────────────────────────────────────────────────────

  /**
   * List mentions for a given user.
   *
   * Returns mentions sorted by `createdAt` descending (newest first).
   *
   * @param userName - The user name whose mentions to list
   * @param options - Optional flags
   * @param options.includeReads - Include read mentions alongside unread
   * @returns Array of mention results, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError USER_NOT_FOUND if the user is not registered
   */
  async mentionsList(
    userName: string,
    options?: { includeReads?: boolean },
  ): Promise<MentionsListResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "mentionsList", async (context) => {
      const trackerDir = context.trackerPath;

      const lowerName = userName.toLowerCase();

      // Validate user is registered
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      if (!users.users.find((u) => u.name === lowerName)) {
        return new AgentrackError(
          ErrorCodes.USER_NOT_FOUND.result,
          `User "${lowerName}" not found.`,
          ErrorCodes.USER_NOT_FOUND.exitCode,
        );
      }

      const mentions = await readMentionsFileWithContext(trackerDir, context);
      const entries = mentions[lowerName] ?? [];

      // Filter by read status unless includeReads is set
      const filtered = options?.includeReads ? entries : entries.filter((e) => !e.isRead);

      return filtered
        .map((entry) => ({
          id: entry.id,
          mentionedBy: entry.mentionedBy,
          issueId: entry.issueId,
          commentId: entry.commentId,
          createdAt: entry.createdAt,
          isRead: entry.isRead,
        }))
        .sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
    });
  }

  /**
   * View a single mention with full context.
   *
   * Resolves the mention to the actual comment content and issue title.
   *
   * @param mentionId - The mention ID to look up
   * @returns The mention with comment and issue context, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError MENTION_NOT_FOUND if the mention ID doesn't exist
   * @remarks Returns an AgentrackError COMMENT_NOT_FOUND if the source comment was deleted
   */
  async mentionsView(mentionId: string): Promise<MentionsViewResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "mentionsView", async (context) => {
      const trackerDir = context.trackerPath;

      const found = await findMentionByIdWithContext(trackerDir, mentionId, context);
      if (!found) {
        return new AgentrackError(
          ErrorCodes.MENTION_NOT_FOUND.result,
          `Mention \`${mentionId}\` not found.`,
          ErrorCodes.MENTION_NOT_FOUND.exitCode,
        );
      }

      const { entry } = found;

      // Resolve issue title
      const index = await readIndex(trackerDir);
      const issueEntry = findEntry(index, entry.issueId);

      // Resolve comment content by replaying events
      if (!issueEntry) {
        return new AgentrackError(
          ErrorCodes.NOT_FOUND.result,
          `Issue \`${entry.issueId}\` not found.`,
          ErrorCodes.NOT_FOUND.exitCode,
        );
      }

      const issueFilePath = join(trackerDir, issueEntry.path);
      if (!existsSync(issueFilePath)) {
        return new AgentrackError(
          ErrorCodes.ISSUE_MISSING.result,
          `Issue file for \`${entry.issueId}\` is missing.`,
          ErrorCodes.ISSUE_MISSING.exitCode,
        );
      }

      const events = await replayEvents(issueFilePath);
      const comments = computeComments(events);
      const comment = comments.find((c) => c.id === entry.commentId);

      if (!comment) {
        return new AgentrackError(
          ErrorCodes.COMMENT_NOT_FOUND.result,
          `Comment \`${entry.commentId}\` not found (may have been deleted).`,
          ErrorCodes.COMMENT_NOT_FOUND.exitCode,
        );
      }

      return {
        mention: entry,
        comment: {
          id: comment.id,
          author: comment.author,
          content: comment.content,
          timestamp: comment.timestamp,
          ...(comment.editedAt ? { editedAt: comment.editedAt } : {}),
        },
        issue: {
          id: entry.issueId,
          title: issueEntry.title,
        },
      };
    });
  }

  /**
   * Mark a mention as read.
   *
   * Auth constraint: only the mentionedUser can mark a mention as read.
   *
   * @param mentionId - The mention ID to mark as read
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError MENTION_NOT_FOUND if the mention ID doesn't exist
   * @remarks Returns an AgentrackError MENTION_ACCESS_DENIED if the authenticated user is not the mentioned user
   * @remarks Returns an AgentrackError TOKEN_REQUIRED if no token provided in auth-required mode
   */
  async mentionsRead(mentionId: string): Promise<MentionsReadResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "mentionsRead", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const callerName = authResult.author;

      const found = await findMentionByIdWithContext(trackerDir, mentionId, context);
      if (!found) {
        return new AgentrackError(
          ErrorCodes.MENTION_NOT_FOUND.result,
          `Mention \`${mentionId}\` not found.`,
          ErrorCodes.MENTION_NOT_FOUND.exitCode,
        );
      }

      if (found.entry.mentionedUser !== callerName) {
        return new AgentrackError(
          ErrorCodes.MENTION_ACCESS_DENIED.result,
          `Only the mentioned user (${found.entry.mentionedUser}) can mark this mention as read.`,
          ErrorCodes.MENTION_ACCESS_DENIED.exitCode,
        );
      }

      // Update the mention
      const mentions = await readMentionsFileWithContext(trackerDir, context);
      const userEntries = mentions[found.user];
      if (userEntries) {
        mentions[found.user] = userEntries.map((e) =>
          e.id === mentionId ? { ...e, isRead: true } : e,
        );
        await writeMentionsFile(trackerDir, mentions);
      }

      return { result: "OK" };
    });
  }

  /**
   * Mark a mention as unread.
   *
   * Auth constraint: only the mentionedUser can mark a mention as unread.
   *
   * @param mentionId - The mention ID to mark as unread
   * @returns `{ result: "OK" }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   * @remarks Returns an AgentrackError MENTION_NOT_FOUND if the mention ID doesn't exist
   * @remarks Returns an AgentrackError MENTION_ACCESS_DENIED if the authenticated user is not the mentioned user
   * @remarks Returns an AgentrackError TOKEN_REQUIRED if no token provided in auth-required mode
   */
  async mentionsUnread(mentionId: string): Promise<MentionsUnreadResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "mentionsUnread", async (context) => {
      const trackerDir = context.trackerPath;

      const config = await readJSON<ConfigFile>(join(trackerDir, "config.json"));
      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const authResult = resolveAuthor({ config, users, requiresWrite: true });
      if (authResult instanceof AgentrackError) return authResult;
      const callerName = authResult.author;

      const found = await findMentionByIdWithContext(trackerDir, mentionId, context);
      if (!found) {
        return new AgentrackError(
          ErrorCodes.MENTION_NOT_FOUND.result,
          `Mention \`${mentionId}\` not found.`,
          ErrorCodes.MENTION_NOT_FOUND.exitCode,
        );
      }

      if (found.entry.mentionedUser !== callerName) {
        return new AgentrackError(
          ErrorCodes.MENTION_ACCESS_DENIED.result,
          `Only the mentioned user (${found.entry.mentionedUser}) can mark this mention as unread.`,
          ErrorCodes.MENTION_ACCESS_DENIED.exitCode,
        );
      }

      // Update the mention
      const mentions = await readMentionsFileWithContext(trackerDir, context);
      const userEntries = mentions[found.user];
      if (userEntries) {
        mentions[found.user] = userEntries.map((e) =>
          e.id === mentionId ? { ...e, isRead: false } : e,
        );
        await writeMentionsFile(trackerDir, mentions);
      }

      return { result: "OK" };
    });
  }

  /**
   * Rebuild the entire mentions index from scratch.
   *
   * Scans all issue event files and re-extracts mentions from all
   * non-deleted comments. Useful for fixing index corruption.
   * Requires no auth (system operation).
   *
   * @returns `{ result: "OK", mentionCount }` on success, or a AgentrackError
   * @remarks Returns an AgentrackError NOT_INITIALIZED if no `.agentrack/` directory
   */
  async mentionsRebuild(): Promise<MentionsRebuildResult> {
    const trackerDir = resolveTrackerDir(this.cwd);
    if (!trackerDir) {
      throw new AgentrackError(
        ErrorCodes.NOT_INITIALIZED.result,
        "No .agentrack/ directory found. Run `agt init` first.",
        ErrorCodes.NOT_INITIALIZED.exitCode,
      );
    }

    return runTrackerOperation(trackerDir, "mentionsRebuild", async (context) => {
      const trackerDir = context.trackerPath;

      const index = await readIndex(trackerDir);
      const allIssues = [...index.open, ...index.closed];

      const users = await readJSON<UsersFile>(join(trackerDir, "users.json"));
      const mentionCount = await rebuildMentionsIndex(trackerDir, allIssues, () => {
        return users.users.map((u) => u.name);
      });

      return { result: "OK", mentionCount };
    });
  }
}
