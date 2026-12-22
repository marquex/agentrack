# Agentrack

Agentrack is a local-first TypeScript library for representing project work. It helps people organize issues and their relationships without imposing a particular development process or controlling how agents work. The CLI and web application are consumers of the library; the web application should make issues easy to visualize and manage manually.

## Project structure

- `packages/library/` — core library and `agt` CLI.
- `packages/webapp/` — web interface and server for managing tracker data.
- `docs/` — official user documentation. Keep development specifications and internal planning documents out of this directory.
- `.agentic/specs/` — development specifications, including the proposed library vision and model, explicit mutation rules, and local concurrency and sync improvements.

The repository contains agent workflows and orchestration experiments. These are proof-of-concept consumers, not the product's required workflow or a model the library should enforce.

## Design direction

- Store project data on the local filesystem and share it through Git in the same repository as the code. The usual Git setup mounts the tracker branch as a worktree. Do not introduce a required external service or database server.
- Keep issues and their hierarchy semantically flexible. Workflows, including agent workflows, belong outside the library.
- Keep mutations explicit: changing an issue should not automatically change other issues. Statuses are configurable; do not introduce workflow rules that block a valid status change based on other issues.
- Treat users and tokens as attribution and cooperative API access control, not a security boundary. Describe event history accurately, without claiming it is immutable or tamper-proof.
- Harden local concurrency and recovery while preserving the existing Git pull/push behavior. Surface stale or unknown sync state when possible; do not assume a local write was successfully published.
- Planned features include roadmaps, milestones, and agent-session references. Configurable nesting levels and statuses are implemented; consult `.agentic/specs/` for proposed behavior before extending these areas.

The specifications describe the target direction, not necessarily the current implementation. Preserve and document existing behavior accurately until it is changed; update tests, CLI, web app, and user documentation together when public behavior changes.

## Development

The project uses Agentrack to track its own issues in `.agentrack/`. The `validation/` directory can contain separate tracker instances for end-to-end validation. Avoid changing tracker data or starting agent workflows unless the task calls for it.

Useful commands:

```bash
cd packages/library
bun run typecheck
bun test
bun run build

# From the repository root
bun run webapp
```
