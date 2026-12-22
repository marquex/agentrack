# C6 official-docs and CLI audit

**Scope:** Current library/CLI behavior and the proposed library model/specs were compared with `README.md`, `docs/markdown/*.md`, `docs/migration-guide.md`, package exports, CLI help, and published examples in those docs. No separate `examples/` tree was present. Existing worktree changes were preserved; no tracker data was opened for mutation, and no commits or pushes were made.

## Findings and changes

- Fixed `docs/markdown/authentication.md`: it incorrectly called `read-only` the default. Fresh CLI initialization creates `{ auth: { mode: "open", defaultUser: "anonymous" } }`; documentation now says `read-only` is an explicit choice.
- Fixed `docs/markdown/cli-reference.md`: it incorrectly claimed `agt list` omits `path`. Actual list entries include the relative issue-file path; `view` returns computed issue state without it.
- Coordinator fixed `docs/markdown/javascript-reference.md` to include the required `IndexEntry.path: string` after this review.
- No additional README contradiction was confirmed in this pass. `README.md`, `docs/markdown/storing-issues-in-git.md`, and `docs/markdown/javascript-reference.md` were not edited per task boundaries.

## Evidence / exact commands

Run from repository root unless noted:

```sh
cd packages/library && bun run src/bin.ts --help
cd packages/library && for c in init create update list config migrate roadmaps milestones sessions push pull sync-status view events delete comments users blockages mentions; do bun run src/bin.ts "$c" --help; done
cd packages/library && bun run src/bin.ts config view --help
cd packages/library && bun run src/bin.ts config update --help
cd packages/library && bun run src/bin.ts roadmaps update --help
cd packages/library && bun run src/bin.ts milestones update --help
cd packages/library && bun run src/bin.ts milestones remaining-work --help
cd packages/library && bun run src/bin.ts sessions list --help
cd packages/library && bun run src/bin.ts mentions list --help
```

Root help lists `config`, `migrate`, `roadmaps`, `milestones`, `sessions`, and `sync-status`, plus existing issue/event/user/comment/blockage/mention commands; it has no `next` command. Subcommand help matched the CLI reference for the reviewed options, including `init --branch`, create/update/list fields, and session/milestone/config options.

Isolated smoke tests used a fresh `mktemp -d` outside the repository, invoked `bun /Users/javi/projects/agentrack/packages/library/src/bin.ts ...`, then removed the directory via shell trap. Verified `init`, `config view`, `create`, `list`, `view`, `update`, `events list`, and `sync-status`; output confirmed default `open` auth, `list`'s relative `path`, and local-only sync evidence with unknown freshness. `agt --help` in the same isolated CLI check confirmed `next` is absent. Roadmap creation succeeded; milestone creation without its required `--roadmap-id` was rejected as expected. No smoke test targeted `.agentrack/` in the repository.

Source checks: `packages/library/src/core/tracker-init.ts` initializes auth as `open`/`anonymous`; `packages/library/src/types/index-file.ts` defines `IndexEntry.path`; `packages/library/src/cli/commands/list.ts` writes `tracker.list()` results. Export surface is `packages/library/src/index.ts`; Tracker methods were checked in `packages/library/src/core/tracker.ts`.
