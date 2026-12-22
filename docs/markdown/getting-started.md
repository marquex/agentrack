# Getting started

This guide walks you through installing agentrack and running through a complete first session. By the end, you'll know how to create, update, and inspect issues using both the CLI and the JavaScript API.

## Prerequisites

- **Node.js >= 20** -- Agentrack uses modern JavaScript features and requires Node 20 or later.
- **Git (optional)** -- In a Git repository, the CLI stores tracker data in a separate worktree/branch. Without an `origin`, initialization remains local-only. Outside a Git repository, `agt init` creates a plain `.agentrack/` directory; the JavaScript API also uses plain-directory storage.

## Installation

Install agentrack as a dependency in your project:

```bash
npm install agentrack
```

This gives you access to the JavaScript API (`import { Tracker } from "agentrack"`) and the CLI command.

### Using the CLI

After installation, the `agt` command is available via:

```bash
npx agt <command>
```

For a globally available command, install the package globally:

```bash
npm install --global agentrack
agt <command>
```

Otherwise, run it through `npx agt <command>` from your project.

## Your first session (CLI)

### 1. Initialize the tracker

Initialize in a Git repository:

```bash
npx agt init
```

With no `origin` configured, the CLI initializes locally and reports (the path is machine-specific):

```json
{
  "result": "OK",
  "scenario": "fresh",
  "path": "/path/to/your/project/.agentrack",
  "published": false,
  "remote": "not-configured"
}
```

With an `origin`, a fresh tracker branch is pushed during initialization; `published` is `true` and `remote` is `"configured"` on confirmed success. A repository that already has the tracker branch is joined instead (the output has `"scenario": "join"` and does not include `published` or `remote`). Local issue writes are not published automatically; use the explicit Git sync commands when needed.

Outside a Git repository, the same command falls back to a plain directory and prints `{ "result": "OK", "path": "/path/to/your/project/.agentrack" }`. This storage is local-only and has no Git branch or automatic sharing. The JavaScript API's `Tracker.init()` also initializes a plain directory, including when called inside a Git repository.

See [Storing issues in git](./storing-issues-in-git.md) for details.

**Custom branch:** If you want to run a separate tracker instance (for example, for test results or a different workflow), use `--branch`:

```bash
npx agt init --branch testing
```

In a Git repository, this creates a `_testing` branch and `.testing/` directory instead of the defaults. Outside Git it initializes `.testing/` as a plain directory. See [CLI reference](./cli-reference.md#agt-init) for the full `--branch` documentation.

### 2. Create an issue

```bash
npx agt create "Investigate slow database queries" \
  --description "Users report the dashboard takes 10+ seconds to load. Start by profiling the database queries." \
  --status todo \
  --assignee "alice" \
  --tags "performance,backend" \
  --priority 2
```

Output:

```json
{ "id": "m1x2k9ab" }
```

The issue ID is a short, time-sortable string. Save the generated ID and replace `m1x2k9ab` in the following commands with it.

### 3. List your issues

```bash
npx agt list
```

Output:

```json
[
  {
    "id": "<generated-id>",
    "title": "Investigate slow database queries",
    "path": "issues/<generated-id>.json",
    "status": "todo",
    "assignee": "alice",
    "parentId": null,
    "tags": ["performance", "backend"],
    "priority": 2
  }
]
```

You can filter by exact status name, status category, assignee, tags, or parent. For example, `npx agt list --status-category ready --assignee alice` shows ready-category issues assigned to alice. Statuses and categories are configurable; there is no special `open` filter.

### 4. View an issue's full details

```bash
npx agt view m1x2k9ab
```

Output:

```json
{
  "id": "m1x2k9ab",
  "title": "Investigate slow database queries",
  "description": "Users report the dashboard takes 10+ seconds to load. Start by profiling the database queries.",
  "status": "todo",
  "priority": 2,
  "assignee": "alice",
  "parentId": null,
  "tags": ["performance", "backend"],
  "level": 0,
  "createdAt": "<generated timestamp>",
  "createdBy": "anonymous",
  "updatedAt": "<generated timestamp>"
}
```

### 5. Update the issue

Move the issue to in-progress:

```bash
npx agt update m1x2k9ab --status "in-progress"
```

Output:

```json
{ "result": "OK" }
```

You can update any combination of fields in a single command:

```bash
npx agt update m1x2k9ab --status "done" --description "Found and fixed the N+1 query in the dashboard endpoint."
```

### 6. View the event history

Issue changes are recorded as events. View the events currently present in the issue's history file (including the current level-assignment event):

```bash
npx agt events list m1x2k9ab
```

Output:

```json
[
  { "type": "creation", "timestamp": "<generated timestamp>", "author": "anonymous" },
  {
    "type": "level-assigned",
    "timestamp": "<generated timestamp>",
    "author": "anonymous",
    "content": { "level": 0 }
  },
  {
    "type": "update",
    "timestamp": "<generated timestamp>",
    "author": "anonymous",
    "content": {
      "title": "Investigate slow database queries",
      "description": "Users report the dashboard takes 10+ seconds to load. Start by profiling the database queries.",
      "status": "todo",
      "priority": 2,
      "assignee": "alice",
      "tags": ["performance", "backend"]
    }
  },
  {
    "type": "update",
    "timestamp": "<generated timestamp>",
    "author": "anonymous",
    "content": { "status": "in-progress" }
  }
]
```

The history is the source of truth. The `view` command computes the current state by replaying these events.

## Your first session (JavaScript)

The same workflow using the JavaScript API. Tracker methods can return an `AgentrackError` value instead of the expected result, so check each result; initialization and operations can also reject for unexpected runtime failures. `Tracker.init()` creates plain-directory storage, not a Git worktree.

```javascript
import { AgentrackError, Tracker } from "agentrack";

function unwrap(result) {
  if (result instanceof AgentrackError) throw result;
  return result;
}

try {
  const tracker = new Tracker(); // resolves .agentrack/ from cwd

  // 1. Initialize
  unwrap(await tracker.init());

  // 2. Create an issue
  const { id } = unwrap(await tracker.create({
    title: "Investigate slow database queries",
    description: "Users report the dashboard takes 10+ seconds to load. Start by profiling the database queries.",
    status: "todo",
    assignee: "alice",
    tags: ["performance", "backend"],
    priority: 2,
  }));
  console.log("Created issue:", id);

  // 3. List issues
  const issues = unwrap(await tracker.list({ statusCategory: "ready" }));
  console.log("Ready issues:", issues);

  // 4. View an issue
  const issue = unwrap(await tracker.view(id));
  console.log("Issue details:", issue);

  // 5. Update the issue
  unwrap(await tracker.update(id, { status: "in-progress" }));

  // 6. View history
  const events = unwrap(await tracker.history(id));
  console.log("Event log:", events);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
```

The `Tracker` constructor optionally accepts a `cwd` argument if you need to target a specific project directory:

```javascript
const tracker = new Tracker("/path/to/project");
```

## Where to go next

- [Authentication](./authentication.md) -- Set up users and tokens so multiple agents can attribute their work
- [The issue object](./issue-object.md) -- Understand issue properties, statuses, and the event sourcing model
- [Hierarchy and blockages](./hierarchy-and-blockages.md) -- Organize issues into epics and track dependencies
- [CLI reference](./cli-reference.md) -- Full command documentation with all flags and examples
- [JavaScript reference](./javascript-reference.md) -- Complete API reference for the Tracker class
- [Migration and compatibility guide](../migration-guide.md) -- Current CLI/API changes and operational limits
