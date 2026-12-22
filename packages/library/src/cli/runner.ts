import { Command } from "commander";
import pkg from "../../package.json";
import {
  blockagesAddAction,
  blockagesDeleteAction,
  blockagesListAction,
  blockagesResolveAction,
} from "./commands/blockages";
import {
  commentsAddAction,
  commentsDeleteAction,
  commentsListAction,
  commentsUpdateAction,
} from "./commands/comments";
import { createAction } from "./commands/create";
import { configurationUpdateAction, configurationViewAction } from "./commands/config";
import { deleteAction } from "./commands/delete";
import { eventsAddAction, eventsListAction } from "./commands/events";
import { initAction } from "./commands/init";
import { listAction } from "./commands/list";
import { migrationAction } from "./commands/migrate";
import {
  mentionsListAction,
  mentionsReadAction,
  mentionsRebuildAction,
  mentionsUnreadAction,
  mentionsViewAction,
} from "./commands/mentions";
import {
  milestonesCreateAction,
  milestonesDeleteAction,
  milestonesListAction,
  milestonesRemainingWorkAction,
  milestonesUpdateAction,
  milestonesViewAction,
} from "./commands/milestones";
import {
  roadmapsCreateAction,
  roadmapsDeleteAction,
  roadmapsListAction,
  roadmapsUpdateAction,
  roadmapsViewAction,
} from "./commands/roadmaps";
import { sessionsAddAction, sessionsListAction, sessionsRemoveAction } from "./commands/sessions";
import { pullAction } from "./commands/pull";
import { pushAction } from "./commands/push";
import { syncStatusAction } from "./commands/sync-status";
import { updateAction } from "./commands/update";
import {
  usersListAction,
  usersRegenerateAction,
  usersRegisterAction,
  usersRevokeAction,
} from "./commands/users";
import { viewAction } from "./commands/view";

/**
 * Create and configure the Commander program.
 */
export function createProgram(): Command {
  const program = new Command();

  program
    .name("agt")
    .description("Local-first issue tracking — file-backed, event-based, git-friendly")
    .version(pkg.version);

  // ─── init ─────────────────────────────────────────────────────────
  program
    .command("init")
    .description("Initialize a new .agentrack/ directory")
    .option("--branch <name>", "Branch name for agentrack data (default: _agentrack)")
    .action(initAction);

  // ─── create ───────────────────────────────────────────────────────
  program
    .command("create <title>")
    .description("Create a new issue")
    .option("--description <string>", "Issue description")
    .option("--assignee <string>", "Assignee name")
    .option("--tags <comma-separated>", "Comma-separated tags")
    .option("--status <status>", 'Exact status name (default: "idea")')
    .option("--priority <number>", "Priority 1-5 (default: 3)")
    .option("--parentId <id>", "Parent issue ID")
    .option("--path <string>", "Custom file path for the issue")
    .action(createAction);

  // ─── list ─────────────────────────────────────────────────────────
  program
    .command("list")
    .description("List issues")
    .option("--status <status>", "Filter by exact status name")
    .option("--status-category <category>", "Filter by status category (pending|ready|closed)")
    .option("--assignee <string>", "Filter by assignee")
    .option("--tags <comma-separated>", "Comma-separated tags (AND filter)")
    .option("--parentId <id>", 'Filter by parent ID (use "null" for top-level)')
    .action(listAction);

  // ─── configuration ────────────────────────────────────────────────
  const configCmd = program
    .command("config")
    .description("View or update level/status configuration");
  configCmd
    .command("view")
    .description("Print current configuration as JSON")
    .action(configurationViewAction);
  configCmd
    .command("update")
    .description("Update level/status configuration from a JSON argument")
    .requiredOption("--json <object>", 'JSON object, e.g. \'{"nestingLevels":["epic","task"]}\'')
    .action((options: { json: string }) => configurationUpdateAction(options.json));

  // ─── migration ────────────────────────────────────────────────────
  program
    .command("migrate")
    .description("Validate legacy tracker data; use --apply to migrate with a verified backup")
    .option("--apply", "Apply a valid migration and print the local backup path")
    .action(migrationAction);

  // ─── roadmaps ──────────────────────────────────────────────────────
  const roadmapsCmd = program.command("roadmaps").description("Manage roadmaps");
  roadmapsCmd
    .command("create")
    .requiredOption("--title <title>", "Roadmap title")
    .action(roadmapsCreateAction);
  roadmapsCmd.command("list").action(roadmapsListAction);
  roadmapsCmd.command("view <roadmapId>").action(roadmapsViewAction);
  roadmapsCmd
    .command("update <roadmapId>")
    .requiredOption("--title <title>", "New title")
    .action(roadmapsUpdateAction);
  roadmapsCmd
    .command("delete <roadmapId>")
    .description("Explicitly delete an empty roadmap")
    .action(roadmapsDeleteAction);

  // ─── milestones ────────────────────────────────────────────────────
  const milestonesCmd = program.command("milestones").description("Manage milestones");
  milestonesCmd
    .command("create")
    .requiredOption("--title <title>")
    .requiredOption("--roadmap-id <id>")
    .option("--description <text>")
    .option("--target-completion-date <date|null>", "Calendar date YYYY-MM-DD or null")
    .option("--trigger-issue-id <id|null>", "Trigger issue ID or null")
    .option("--assignee <name|null>", "Assignee or null")
    .action(milestonesCreateAction);
  milestonesCmd.command("list").option("--roadmap-id <id>").action(milestonesListAction);
  milestonesCmd.command("view <milestoneId>").action(milestonesViewAction);
  milestonesCmd
    .command("update <milestoneId>")
    .option("--title <title>")
    .option("--description <text>")
    .option("--roadmap-id <id>")
    .option("--target-completion-date <date|null>")
    .option("--trigger-issue-id <id|null>")
    .option("--assignee <name|null>")
    .action(milestonesUpdateAction);
  milestonesCmd.command("delete <milestoneId>").action(milestonesDeleteAction);
  milestonesCmd.command("remaining-work <milestoneId>").action(milestonesRemainingWorkAction);

  // ─── sessions ──────────────────────────────────────────────────────
  const sessionsCmd = program
    .command("sessions")
    .description("Manage external session references; URIs are never fetched");
  sessionsCmd
    .command("add <issueId>")
    .requiredOption("--provider <name>")
    .requiredOption("--external-session-id <id>")
    .option("--uri <uri>")
    .option("--description <text>")
    .action(sessionsAddAction);
  sessionsCmd.command("list <issueId>").action(sessionsListAction);
  sessionsCmd.command("remove <issueId> <referenceId>").action(sessionsRemoveAction);

  // ─── push ──────────────────────────────────────────────────────────
  program
    .command("push")
    .description("Sync agentrack data to remote")
    .option("--message <string>", "Override auto-generated commit message")
    .action(pushAction);

  // ─── pull ──────────────────────────────────────────────────────────
  program.command("pull").description("Sync agentrack data from remote").action(pullAction);
  program.command("sync-status").description("Show locally recorded sync evidence (no network access)").action(syncStatusAction);

  // ─── view ─────────────────────────────────────────────────────────
  program
    .command("view <issueId>")
    .description("View an issue's full computed state")
    .action(viewAction);

  // ─── update ───────────────────────────────────────────────────────
  program
    .command("update <issueId>")
    .description("Update an existing issue")
    .option("--title <string>", "New title")
    .option("--description <string>", "New description")
    .option("--status <status>", "New exact status name")
    .option("--assignee <string>", "New assignee")
    .option("--tags <comma-separated>", "New tags (replaces existing)")
    .option("--priority <number>", "New priority (1-5)")
    .option(
      "--parentId <id>",
      'New parent ID (use "null" to detach only when preserving the current level)',
    )
    .action(updateAction);

  // ─── events ──────────────────────────────────────────────────────
  const eventsCmd = program.command("events").description("View and record issue events");

  eventsCmd
    .command("list <issueId>")
    .description("List an issue's raw events")
    .option("--type <event-type>", "Filter events by exact type match")
    .action(eventsListAction);

  eventsCmd
    .command("add <issueId> <event-json>")
    .description(
      "Append a custom event. Event JSON must have a non-reserved `type` and a `content` object",
    )
    .action(eventsAddAction);

  // ─── delete ────────────────────────────────────────────────────────
  program
    .command("delete <issueId>")
    .description("Hard-delete an unreferenced issue")
    .action(deleteAction);

  // ─── comments ─────────────────────────────────────────────────────
  const commentsCmd = program.command("comments").description("Manage comments on issues");

  commentsCmd
    .command("add <issueId>")
    .description("Add a comment to an issue")
    .requiredOption("--content <content>", "Comment content")
    .action(commentsAddAction);

  commentsCmd
    .command("update <issueId> <commentId>")
    .description("Update an existing comment")
    .requiredOption("--content <content>", "New comment content")
    .action(commentsUpdateAction);

  commentsCmd
    .command("delete <issueId> <commentId>")
    .description("Delete a comment")
    .action(commentsDeleteAction);

  commentsCmd
    .command("list <issueId>")
    .description("List comments on an issue")
    .action(commentsListAction);

  // ─── users ────────────────────────────────────────────────────────
  const usersCmd = program.command("users").description("Manage users");

  usersCmd
    .command("register <name>")
    .description("Register a new user")
    .action(usersRegisterAction);

  usersCmd.command("list").description("List registered users").action(usersListAction);

  usersCmd.command("revoke <name>").description("Revoke (remove) a user").action(usersRevokeAction);

  usersCmd
    .command("regenerate <name>")
    .description("Regenerate a user's token (self-service only)")
    .action(usersRegenerateAction);

  // ─── blockages ─────────────────────────────────────────────────────
  const blockagesCmd = program.command("blockages").description("Manage issue blockages");

  blockagesCmd
    .command("add <blockedId>")
    .description("Add blockage dependencies to an issue")
    .requiredOption("--by <ids...>", "Blocker issue IDs")
    .action(blockagesAddAction);

  blockagesCmd
    .command("resolve <blockedId>")
    .description("Resolve blockage dependencies")
    .requiredOption("--by <ids...>", "Blocker issue IDs to resolve")
    .action(blockagesResolveAction);

  blockagesCmd
    .command("delete <blockedId>")
    .description("Delete blockage dependencies")
    .requiredOption("--by <ids...>", "Blocker issue IDs to delete")
    .action(blockagesDeleteAction);

  blockagesCmd
    .command("list <issueId>")
    .description("List blockage info for an issue")
    .action(blockagesListAction);

  // ─── mentions ──────────────────────────────────────────────────────
  const mentionsCmd = program.command("mentions").description("Manage @mentions in comments");

  mentionsCmd
    .command("list <agent-name>")
    .description("List mentions for a user")
    .option("--include-reads", "Include read mentions")
    .action(mentionsListAction);

  mentionsCmd
    .command("view <mention-id>")
    .description("View a mention with full context")
    .action(mentionsViewAction);

  mentionsCmd
    .command("read <mention-id>")
    .description("Mark a mention as read")
    .action(mentionsReadAction);

  mentionsCmd
    .command("unread <mention-id>")
    .description("Mark a mention as unread")
    .action(mentionsUnreadAction);

  mentionsCmd
    .command("rebuild")
    .description("Rebuild the mentions index from scratch")
    .action(mentionsRebuildAction);

  return program;
}
