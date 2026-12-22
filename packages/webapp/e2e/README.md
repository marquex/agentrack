# Webapp E2E Tests

The Playwright suite starts its own backend and frontend and uses a unique
tracker fixture under the operating system temp directory. The project tracker
and `validation/` are not used or modified.

## Isolation and ports

The backend receives `AGENTRACK_CWD=<run-temp-root>` and resolves its tracker
from `<run-temp-root>/.agentrack`. Global setup verifies that the tracker is
initialized, confirms `/api/status` reports the same temp root, and exercises
`Tracker.create()`/`Tracker.list()` against the fixture before resetting it.
The fixture is removed only after validating its ownership marker and directory
structure.

Default ports are backend **5001** and frontend **5000**. Override either when
occupied; both web servers and all E2E API requests use the configured ports:

```bash
E2E_BACKEND_PORT=5101 E2E_FRONTEND_PORT=5100 bun --filter ./packages/webapp test:e2e
```

Playwright intentionally does not set `reuseExistingServer: true`. If a port is
already in use, the run fails rather than attaching to an unknown server. Choose
unused ports; do not stop another process to make room.

## Running

```bash
# from repository root
bun --filter ./packages/webapp test:e2e

# list tests without starting servers
cd packages/webapp && npx playwright test --list
```

Tests run serially (`workers: 1`) because the file-backed store performs
read-modify-write cycles; re-enabling parallelism requires per-worker fixtures.
