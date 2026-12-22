# Agentrack

Agentrack is a local-first issue tracker designed for developers and agents. Tracker data is stored as files and can be shared through Git; local writes and recorded sync observations do not guarantee that data has been published or is fresh on a remote.

## Why agentrack?

Traditional issue trackers (Jira, GitHub Issues, Linear) are built around web interfaces and human workflows. Agentrack is different:

- **File-backed** -- All data lives in JSON files. No database, no server, no infrastructure.
- **Event-based history** -- Issue state is computed by replaying its event log. Files can be edited or deleted, so history is not tamper-proof.
- **Git-friendly** -- In Git repositories, tracker data can live on a dedicated worktree branch (`_agentrack`) separate from code. Push and pull are explicit Git operations; this separation avoids mixing tracker files into the ordinary code checkout, but does not guarantee conflict-free concurrent sync. Use `--branch` for independent tracker instances.
- **Designed for AI agents** -- The CLI outputs JSON by default, making it easy for agents and scripts to parse. The JavaScript API gives full programmatic access.
- **Zero infrastructure** -- `npm install agentrack` and you're done. No accounts, no hosting, no configuration servers.
- **Multi-agent ready** -- Token-based authentication lets multiple agents (and humans) attribute their actions. Choose from open, read-only, or strict auth modes.

## Key features

### Event sourcing

Issue state is computed by replaying its event log. Ordinary updates and comment operations append events, but files can be edited or hard-deleted; this history is not immutable or tamper-proof.

### Hierarchy and dependencies

Issues can form parent-child trees via the `parentId` property, and they can declare dependencies via blockages. Status changes affect only the named issue; hierarchy status is not cascaded. Blockages record dependencies but do not prevent manual status updates, and are resolved explicitly. Deletion is a hard delete and is rejected while children or blockage edges reference the issue. See [Hierarchy and blockages](./hierarchy-and-blockages.md).

### Git-native storage

Instead of a database, agentrack stores tracker data in files. Git worktree storage can separate tracker files from code and can be pushed/pulled explicitly, but it does not provide distributed coordination or guarantee freshness. See [Storing issues in git](./storing-issues-in-git.md).

### Token-based auth

Multiple agents can register as users and attribute their actions via lightweight tokens. Three auth modes (open, read-only, strict) let you balance convenience and accountability. See [Authentication](./authentication.md).

### Priority and impact scoring

Issues have a priority from 1 (critical) to 5 (trivial). The current `list` command supports issue filters; it does not offer a `next` recommendation command or reserve work. See [The issue object](./issue-object.md).

## Two ways to use it

Agentrack provides two interfaces for the same underlying tracker:

1. **CLI** -- The `agt` command-line tool. Ideal for quick interactions, scripting, and agent tool use.

   ```bash
   agt create "Fix login bug" --status todo --assignee "alice" --priority 2
   ```

2. **JavaScript API** -- The `Tracker` class. Ideal for application integration, custom workflows, and batch operations.

   ```javascript
   import { Tracker } from "agentrack";

   const tracker = new Tracker();
   const { id } = await tracker.create({
     title: "Fix login bug",
     status: "todo",
     assignee: "alice",
     priority: 2,
   });
   ```

## Quick example

Here's a complete workflow in three steps:

```bash
# 1. Initialize the tracker in your repository
agt init

# 2. Create an issue
agt create "Set up CI pipeline" --status todo --tags "devops,infra"

# 3. View all open issues
agt list --status-category ready
```

The equivalent in JavaScript:

```javascript
import { Tracker } from "agentrack";
const tracker = new Tracker();

await tracker.init();
const { id } = await tracker.create({
  title: "Set up CI pipeline",
  status: "todo",
  tags: ["devops", "infra"],
});
const issues = await tracker.list({ statusCategory: "ready" });
```

## Status lifecycle

Statuses are configurable names at each nesting level, grouped into `pending`, `ready`, and `closed` categories. Categories do not enforce transitions. `list --status` filters by an exact name and `list --status-category` filters by category; there is no special `open` status filter. See the [migration and compatibility guide](../migration-guide.md) for configuration examples.

## What's next?

- [Getting started](./getting-started.md) -- Install agentrack and run through your first session
- [Authentication](./authentication.md) -- Set up users and tokens for multi-agent workflows
- [The issue object](./issue-object.md) -- Properties, status lifecycle, and the event sourcing model
- [Hierarchy and blockages](./hierarchy-and-blockages.md) -- Parent-child relationships and dependency tracking
- [Storing issues in git](./storing-issues-in-git.md) -- How agentrack uses git branches to store tracker data
- [CLI reference](./cli-reference.md) -- Complete command documentation
- [JavaScript reference](./javascript-reference.md) -- Tracker class methods and exported types
- [Migration and compatibility guide](../migration-guide.md) -- Current compatibility and operational limits
