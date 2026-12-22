# R4 — P5 acceptance review: public API, CLI/server/web consumers

**Verdict: FAIL (with substantial passing coverage).** The public Tracker/worktree/migration boundaries are generally error-as-value and tests/builds pass, but acceptance is blocked by a throwing exported constructor, legacy `next` remnants, direct CLI filesystem mutation and unsanitized CLI error paths, incomplete web filtering/auth/freshness presentation, and absolute-path exposure. The server routes generally use the library API and explicit sync routes only.

Scope was read-only except for this requested report. Browser E2E was not run (177 passed per progress handoff).

## 1. Public export classification — PARTIAL

Evidence: `packages/library/src/index.ts:1-123`; Tracker proxy at `packages/library/src/core/tracker.ts:180-228`; boundary tests `packages/library/tests/core/public-api-boundary.test.ts:95-236`.

| Public export(s) | Classification | Evidence / notes |
|---|---|---|
| `AgentrackError` | N/A (class construction only) | `core/errors.ts:5-19`; no I/O. |
| `withPublicErrors`, `withPublicErrorsAsync` | Returns `AgentrackError` for thrown/rejected exceptions | `core/public-errors.ts:23-54`; unexpected details intentionally generic/sanitized. |
| `UNEXPECTED_PUBLIC_ERROR` | N/A (constant) | `core/public-errors.ts:10-15`. |
| `Tracker` | Returns `AgentrackError` for all wrapped public methods | Proxy covers enumerated methods at `core/tracker.ts:180-228`; constructor only stores cwd/service at `208-229`. |
| `dryRunMigration`, `applyMigration` | Returns `AgentrackError` | Migration boundary `core/migration.ts:143-175` and exported functions; tested at public API test `214-219`. |
| `DEFAULT_BRANCH`, `DEFAULT_DIR`, `WORKTREE_BRANCH`, `WORKTREE_DIR` | N/A (constants) | `core/worktree.ts:13-23`, `core/branch-config.ts:6-10`. |
| `normalizeBranchName` | Returns `AgentrackError` | `core/branch-config.ts:32-34`; tested `public-api-boundary.test.ts:121-124`. |
| `defaultWorktreeOptions`, `dirFromBranch` | N/A (pure functions) | `core/branch-config.ts:76-86`. |
| `resolveWorktreeOptions`, `readBranchPointer`, `writeBranchPointer` | Returns `AgentrackError` on operational/validation failures | `core/branch-config.ts:92-94,121-125,136-138`; tests `95-105`. |
| `detectInitScenario`, `initFreshWorktree`, `initJoinWorktree`, `initWorktree`, `isWorktreeInitialized`, `pullWorktree`, `pushWorktree`, `commitGitignoreChange`, `commitWorktreeData` | Returns `AgentrackError` | Public wrappers in `core/worktree.ts:257-266,442-452,481-502,713-719`. |
| `SyncStatusStore` | **PARTIAL / deviation: constructor throws**; methods return `AgentrackError` | `core/sync-status.ts:44-69`; constructor throws ordinary `Error` for invalid `worktreePath`/`branch` at lines 48-52; methods boundary-wrap. Constructors do no I/O, but a public operational/validation failure is not an error value. |
| `resolveTrackerDir` | Returns `AgentrackError` | `core/resolution.ts:20-22`; tested `public-api-boundary.test.ts:95-105`. |
| `RESERVED_EVENT_TYPES`, `isReservedEventType` | N/A (constant/pure type predicate) | `index.ts:78`; no operational work. |
| All `export type` declarations in `index.ts` (roadmap, milestone, session, worktree/config/event/issue/user/mention, and API result/input types) | N/A (types erased at runtime) | `index.ts:7-10,22,39,43-77,80-123`. |

**Unexpected exception translation:** Tracker’s method proxy translates sync throws and async rejections (`core/tracker.ts:219-228`); worktree helpers use the same public boundary. The generic translator deliberately discards diagnostics (`core/public-errors.ts:46-53`), which is safe but weaker than the spec’s “useful diagnostic information without secrets.” The exported `SyncStatusStore` constructor is the concrete exception to the return-error contract.

## 2. Result shapes and sync outcome — PASS (caveat below)

- Tracker list/roadmap/milestone/session array reads include `AgentrackError` in public signatures (`core/tracker.ts:263-303,504`); public Tracker proxy covers operational failures (`180-228`).
- `Tracker.init()` returns `{result:"OK",path}` or `AgentrackError` (`core/tracker.ts:306-318`). Worktree init has typed success scenarios and error unions; sync returns typed result/error shapes (`core/worktree.ts:442-452,713-719`).
- Push distinguishes local commit from publication: success carries `localCommit`, `published`, and remote observation (`core/worktree.ts:600-634`); no remote is `local-only`, `published:false`, not successful publication. Error preserves local commit availability where push failed (`615-621`).
- Caveat: older success result interfaces still coexist; manually validate downstream declarations when changing/using these shapes. P5 tests cover no-remote init and publication failure (`public-api-boundary.test.ts:126-212`).

## 3. CLI — FAIL

**Pass evidence:** the checked CLI suite passed 63 CLI tests (see command results); common success output is JSON and command failures generally emit JSON plus nonzero exit (`cli/output.ts:6-19`; representative `commands/list.ts:32-42`). Commands predominantly invoke `Tracker` or exported worktree/sync functions. `next` is not registered (`cli/runner.ts:225-230`; test `commands.test.ts` “next is not registered”).

**Deviations:**
- `agt init` mutates tracker data directly, bypassing a library API: creates `issues/` and `mentions.json`, and writes `config.json` directly (`cli/commands/init.ts:74-90,153-167`). This violates §6 consumer requirement that commands consume API operations; it also makes config write best-effort while swallowing errors at lines 160-167.
- Unexpected errors are not consistently sanitized: generic catches interpolate `(err as Error).message` into JSON (`cli/commands/init.ts:135-137`, `commands/list.ts:40-41`, and analogous handlers). These exceptions can include absolute paths or sensitive input, contrary to public boundary sanitization. The shared `writeStdout` handles returned `AgentrackError`, but most actions duplicate handling rather than using one top-level translation policy.
- CLI consistency is therefore only partial despite passing command tests. `next.ts` still exports a compatibility handler and prints `agt next` guidance (`cli/commands/next.ts:4-12`); not registered, but not absent from CLI source/help ecosystem.

Spec: `library-vision-and-model.md:140,158` requires consistent JSON/nonzero errors, equivalent machine-readable capabilities, and removal of `next`.

## 4. Web server — PARTIAL

- Routes call Tracker/library operations and pass returned errors through `resultResponse`; response helper maps `AgentrackError` to meaningful status and JSON (`server/utils/responses.ts:6-73`). Global exceptions use stable generic output without logging arbitrary thrown text (`middleware/error-handler.ts:5-17`). Tests: `server/responses.test.ts` confirms translation, failure-shaped result handling and sanitization.
- Direct tracker-file mutation was not found in routes. `rg` found filesystem writes only in tests. No hidden network calls were found in ordinary route handlers. Explicit pull/push only at `server/routes/sync.ts:20-28`; status reads local `SyncStatusStore` only.
- Route validation is inconsistent: `issues` and `users` call `c.req.json()` without local parse handling (`routes/issues.ts:29-39`, `routes/users.ts:7-12`), but Hono’s global handler does return sanitized 500 rather than a useful 400. Thus “meaningful HTTP responses for every route” is not fully met for malformed JSON.
- `/api/status` exposes the absolute server cwd as `agentrackPath` (`routes/status.ts:5-16`); init success returns `result.path` (`routes/tracker-init.ts:14-20`). These are direct absolute-path disclosures.

Spec: `library-vision-and-model.md:162-164`; sync scope §5 `local-storage-concurrency-and-sync.md:56-58`.

## 5. Freshness/sync UI — PARTIAL

- Local evidence persists outside tracked worktree through `localTransactionDirectory` and per-branch hashed file (`core/sync-status.ts:104-107`); store is documented no-Git/no-network (`40-43`). Pull/push explicitly record outcomes and preserve last success across later failure (`72-93`, worktree `590-634,687-709`). Status is always `freshness:"unknown"` (`sync-status.ts:20-27,97-102`), correctly avoiding claims of current freshness.
- Header visibly says remote configured/not configured/unknown and “Freshness unknown”; shows last observed success/failure/no-op/local-only and errors (`frontend/src/components/layout/Header.tsx:17-24,69-110`). Hook queries only status; mutations require explicit user click (`hooks/use-sync.ts:6-42`). No hidden pull/push in page-load or normal operations found.
- Missing evidence/UI: no `dirty` or `unpushed` state is inspected or represented. The only “local-only work observed” condition is `push.lastAttempt.outcome === "local-only"` (`Header.tsx:73,109`); it does not detect dirty worktree or unpushed commits after a failed/no attempt. The contract asks for locally evidenced dirty/unpushed state separately. The API only records sync observations, does not inspect Git (`SyncStatusStore` docs at `40-43`).
- `remote` is a last-operation observation, not current configuration; UI does not timestamp/qualify the remote label. Historical pull success is timestamped and labeled as observed, and freshness remains unknown, which is correct. Failure does not erase prior `lastSuccess` (`sync-status.ts:83-90`).

Spec: `local-storage-concurrency-and-sync.md:58,64`; contract proposal § Public results and consumers (`library-vision-contract-proposal.md:29`).

## 6. Strict-auth UI and local-only initialization — PARTIAL

- Accurate local-only guidance and explicit initialize action are present: `TrackerGate.tsx:47-63` explains directory location, no Git sharing/publishing, and CLI route to Git sharing. Server returns `mode:"local-only",published:false` (`server/routes/tracker-init.ts:6-20`).
- Strict-auth behavior has API/CLI coverage (CLI test “strict auth rejects P4 writes…” in `p4-roadmaps-sessions.test.ts`), but no web UI to configure `auth.mode`, display strict-auth setup/token guidance, or otherwise explain authorization failures was found. The web config route explicitly permits only nesting/status fields (`server/routes/config.ts:7-24,37-45`); `UsersPage` manages users/tokens, not auth mode. This is a UI acceptance gap, not evidence that server authorization is absent.

## 7. `next` / agent dependency — FAIL

- Not registered in the CLI runner and no Tracker `next` method (`runner.ts:60-230`; Tracker proxy operation list at `core/tracker.ts:180-189`). Server `/next` endpoint has been removed and tests assert 404 (`server/responses.test.ts:168-171`). No agent runner is needed by implemented routes/components.
- However, `next` remains as a CLI command implementation file (`cli/commands/next.ts:4-12`) and a frontend API method calling the removed endpoint (`frontend/src/api/issues.ts:54-60`). This violates “next absent from API/CLI/web,” although neither is wired into the visible app/runner. `phase3-validation.spec.ts` still mentions the removed behavior as historical test description, not current help.
- No active UI/help reference to a required agent process found. Frontend e2e manual flow operates through UI/server and temporary fixtures.

Spec: `library-vision-and-model.md:158,162`.

## 8. Manual non-agent flow — PARTIAL

Routes/components exist and are wired for issue CRUD/history, dependency operations, roadmaps/milestones/remaining work, session references and sync status: `server/index.ts:24-36`; route files `issues.ts`, `blockages.ts`, `roadmaps.ts`, `milestones.ts`, `sessions.ts`, `sync.ts`; frontend pages `IssuesPage.tsx`, `IssueDetailPage.tsx`, `RoadmapsPage.tsx`, Header and corresponding hooks.

Progress handoff reports 177 E2E passes and specifically maps `manual-library-flow.spec.ts` to issue creation/hierarchy, dependency addition, roadmap/milestone creation, remaining work, computed completion/reopen, and plain-tracker sync error presentation (`library-vision-progress.md` “Latest verification”; test lines 3-110). The broader E2E set covers filtering and other legacy CRUD paths; E2E was not rerun per instruction.

Gaps relative to spec flow: frontend issues route omits status-category filtering even though CLI supports it (`server/routes/issues.ts:7-18`; CLI `runner.ts:88-97`); strict auth config/setup unavailable in UI (check 6); user UI does not expose roadmap/milestone edit/delete? `RoadmapsPage.tsx` exists but not acceptance-tested from the progress mapping; the manual spec E2E coverage in progress does not say it exercises inspect/edit issue, dependency resolve/remove, milestone edit/delete, or opening an existing Git worktree. Evidence file `manual-library-flow.spec.ts:3-110` confirms only the narrower flow. Therefore cannot award full manual-flow coverage from the supplied 177 count alone.

Spec: `library-vision-and-model.md:162,178`.

## 9. Sanitization and sensitive disclosure — FAIL

- Good generic translation: `core/public-errors.ts:17-53`, public boundary tests assert no secret/path in generic unexpected errors. Server global handler avoids thrown detail logs/responses (`server/middleware/error-handler.ts:11-17`); server test intentionally throws private session/path data and checks it is absent (`server/responses.test.ts:189-194`). Git failures are translated to fixed messages (`core/worktree.ts:607-621,687-702`).
- CLI generic catches expose `Error.message` (`cli/commands/init.ts:135-137`, `list.ts:40-41`, `config.ts:33-34,65-66`), potentially leaking paths, tokens or user-provided URI strings from unexpected failures.
- Server status endpoint returns absolute cwd (`server/routes/status.ts:8-16`), and init success includes absolute tracker path (`server/routes/tracker-init.ts:14-20`). These are concrete absolute-path disclosure points.
- `resolveWorktreeOptions`/branch normalization returns user-controlled branch string in validation error (`core/branch-config.ts:59-64`); errors are not always sanitized if the supplied name is sensitive. Session references are intentionally returned to authorized UI and not fetched; UI warns that identifiers/URIs are Git-shared (`SessionReferences.tsx:12-13,50-52`).

## Commands and counts

| Command | Result |
|---|---|
| `cd packages/library && bun test tests/core/public-api-boundary.test.ts tests/core/public-errors.test.ts tests/cli` | PASS — 85 tests, 0 failures, 387 assertions across 5 files (includes 22 core tests and 63 CLI tests). |
| `cd packages/library && bun run typecheck` | PASS — `tsc --noEmit`. |
| `bun --filter ./packages/webapp build` | PASS — frontend TypeScript/Vite build; warning: minified JS chunk 575.97 kB > 500 kB. |
| `cd packages/webapp && bun test server` | PASS — 13 tests, 0 failures, 47 assertions across 2 files. |
| Browser E2E | NOT RUN — per request; progress handoff records 177 Chromium tests passed. |

## Deviations / open questions

1. `SyncStatusStore` constructor throws ordinary `Error` on invalid arguments (`packages/library/src/core/sync-status.ts:48-52`); public constructor exception to error-as-value contract (§6 spec line 140).
2. CLI init directly mutates tracker records/files and CLI generic exception paths serialize raw `.message` (`packages/library/src/cli/commands/init.ts:74-90,135-167`; `list.ts:40-41`).
3. `next` remnants at `packages/library/src/cli/commands/next.ts:4-12` and `packages/webapp/frontend/src/api/issues.ts:58-60` (§6 spec line 158).
4. Sync UI does not locally inspect/represent dirty or unpushed work; only historical explicit operation outcomes are stored/displayed (§5 freshness lines 58,64; contract proposal line 29).
5. Strict-auth UI configuration/guidance missing; local-only init guidance is present (§7 spec lines 162-164; §8 attribution line 168).
6. `/api/status` exposes absolute cwd and init response an absolute tracker path (`server/routes/status.ts:8-16`, `tracker-init.ts:14-20`); CLI can expose raw exception messages (§8 spec line 168 and contract proposal line 26).
7. Web issue filter API omits `statusCategory` (`server/routes/issues.ts:7-18`) while CLI supports it. How much of the 177 E2E suite covers issue edit/inspect, dependency resolve/remove, milestone update/delete, and opening an existing worktree remains unclear; reported manual E2E flow is narrower than the complete spec list.
8. Server malformed JSON frequently falls through to a generic 500 rather than a meaningful validation 400 (`routes/issues.ts:29-39`, `routes/users.ts:7-12`).
