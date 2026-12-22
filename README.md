# agentrack

Agentrack is a local-first library for organizing project work. Create issues, describe their relationships, and keep project data in your filesystem and Git repository. Use it through the TypeScript API, the CLI, or the web application; it does not require an agent workflow.

The library is intended to be flexible about what issues and their hierarchy represent. People and external tools can build their own processes around it.

## Current features

- **Local files and Git** — tracker data lives in JSON files. In a Git repository, the CLI can mount the data as a worktree on a separate tracker branch in the same repository.
- **Library and CLI** — manage issues programmatically or with the `agt` command.
- **Web application** — visualize and manage issues through a web interface.
- **Hierarchy and dependencies** — organize issues as parent and child, and record blockages between them.
- **Comments and history** — discuss work on issues and inspect events used to compute their current state.
- **Attribution** — associate changes with users through configurable token-based API access modes.

Agentrack stores event-based history, but the files can be modified or deleted; it is not an immutable or tamper-proof audit log. Its user and token features are cooperative attribution and API access controls, not a security boundary against someone with access to the tracker files.

## Install

```bash
npm install agentrack
```

The package requires Node.js 20 or later. The CLI is installed as `agt`.

## Quick start

From the root of a project:

```bash
# Initialize a tracker
npx agt init

# Create and list issues
npx agt create "Fix login bug" --priority 2 --tags bug,auth
npx agt list --status-category ready

# Inspect and update an issue
npx agt view <issueId>
npx agt update <issueId> --status in-progress --assignee alice
npx agt events list <issueId>

# Add context and dependencies
npx agt comments add <issueId> --content "Reproduced on staging"
npx agt blockages add <blockedId> --by <blockerId>
npx agt blockages list <blockedId>
```

CLI output is JSON. Run `npx agt --help` or `npx agt <command> --help` for available commands and options.

### Programmatic API

```typescript
import { AgentrackError, Tracker } from "agentrack";

const tracker = new Tracker(); // resolves tracker data from the current directory
const initialized = await tracker.init();
if (initialized instanceof AgentrackError) throw initialized;

const created = await tracker.create({
  title: "Fix login bug",
  priority: 2,
  tags: ["bug", "auth"],
});

if (created instanceof AgentrackError) {
  console.error(created.message);
} else {
  const issue = await tracker.view(created.id);
  if (issue instanceof AgentrackError) console.error(issue.message);
  else console.log(issue);
}
```

Public `Tracker` operations return an `AgentrackError` value on operational failure; check the declared return type before using a result. `Tracker.init()` creates local data and returns `{ result: "OK", path }` on success or an error value on failure. It does not set up a Git worktree, unlike the CLI's Git-aware `agt init`. Cooperating initializers avoid overwriting an existing destination; see the [initialization race limitation](docs/migration-guide.md#initialization-and-races) and [API error guidance](docs/migration-guide.md#javascript-api-errors).

### Web application

To run the web application from a checkout of this repository, install the workspace dependencies with Bun and start the development servers:

```bash
bun install
bun run webapp
```

The web application is a way to inspect and manage tracker data manually. It uses the library and does not require an agent runner.

## Storage and Git sync

Inside a Git repository, `agt init` normally sets up `.agentrack/` as a worktree on the `_agentrack` branch. The data is accessible in the project filesystem but is stored on a separate branch from the code. Outside a Git repository, initialization creates a plain local tracker directory instead.

```text
repo/
├── .git/
├── src/                   # code on the current code branch
└── .agentrack/            # tracker files; Git worktree when initialized in a repo
    ├── config.json
    ├── index.json
    ├── dependencies.json
    ├── users.json
    └── issues/
```

Git-aware `agt init` reports whether it created a fresh tracker or joined an existing tracker branch; a fresh setup may commit `.gitignore` and tracker data locally, and reports whether it was published. It does not overwrite an existing initialized destination. Review its output and Git state when initializing an existing project; see [initialization limits](docs/migration-guide.md#initialization-and-races).

In a Git-backed tracker, use the sync commands to exchange changes with collaborators:

```bash
npx agt pull  # fetch and integrate tracker data from the remote
npx agt push  # commit local tracker changes and push them to the remote
```

Pull and push are explicit operations; ordinary `Tracker` methods do not automatically sync. `agt push` reports a no-op when there is nothing to publish, reports local-only success when no remote is configured, and marks publication only after a configured remote push succeeds. `agt pull` reports whether it updated the local worktree; failures are reported as errors. A local change is not necessarily published until a push succeeds, and collaborators do not automatically see one another's latest changes. Concurrent changes may require Git conflict resolution. A pull before working reduces staleness but cannot guarantee that another machine has not changed the tracker in the meantime. See [local writes, publication, and freshness](docs/migration-guide.md#local-writes-git-publication-and-freshness).

Issues are stored as arrays of events, and their current state is computed from those events. Supporting files hold indexes and relationships. History is useful for understanding changes, but hard-deleting an issue removes its local issue file, and the tracker files themselves remain editable.

## Current issue behavior

Statuses are configurable names per nesting level, classified as `pending`, `ready`, or `closed`; these categories do not enforce transitions. The default names are `idea` (pending), `todo`, `in-progress`, and `done` (ready), and `closed` (closed). Without configured nesting labels, levels are numeric and unbounded. Mutations do not automatically change other issues; hierarchy and blockage relationships are changed explicitly. Deleting an issue is rejected while it has children, blockage references, or milestone references; remove those references first. See the [migration and compatibility guide](docs/migration-guide.md#statuses-categories-and-nesting-levels) for configuration and compatibility details.

## Direction

The project is a general-purpose library for describing project work, with a web application that makes that data useful to manage manually. Roadmaps, milestones, and references to external agent sessions are supported; they do not provide agent scheduling or orchestration. Existing agent workflows and runners in this repository are experiments, not part of the library's required usage model.

## Documentation and development

User documentation is in [`docs/markdown/`](docs/markdown/). The CLI reference, JavaScript reference, storage guide, and hierarchy guide describe the existing implementation; check the current code where documentation and behavior differ.

For library development:

```bash
cd packages/library
bun run typecheck
bun test
bun run build
```

## License

[MIT](LICENSE)
