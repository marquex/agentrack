# P3 standalone migration review note

## Scope and status

- Updated only `packages/library/src/core/migration.ts`, its dedicated test, and this note.
- The service remains standalone and unexported. It does not provide API/CLI integration.
- Format 0 is absent marker or `{ "formatVersion": 0 }`; format 1 is `{ "formatVersion": 1 }`.
- Tests cover full pre-migration snapshot backup contents and SHA-256 manifest entries, level append behavior, malformed v0/v1 data, invalid graph and relationship mirrors, failure-path byte preservation, and recovery of an interrupted uncommitted transaction before a new locked snapshot.

## Backup inspection

Apply creates a unique directory at the sibling local transaction location:

```text
<localTransactionDirectory>/backup/<uuid>/
```

The backup contains regular tracker files as relative paths, excluding the worktree's root `.git` entry, plus `backup-manifest.json`. The manifest currently has `version: 1` and a `files` map of relative path to SHA-256. User data such as `users.json` (including tokens) may be present; treat the backup as sensitive local data.

To inspect without changing either copy:

1. Stop tracker writers and identify the returned backup path; do not assume a newest directory is the right backup.
2. Read `backup-manifest.json` and confirm each listed relative path exists under that backup directory.
3. Recompute each file's SHA-256 (`shasum -a 256 <file>` on macOS) and compare it with the corresponding manifest value. Do not interpret a missing or mismatched entry as a valid backup.
4. Review the files as data only. The manifest is integrity evidence, not an authenticity guarantee.

## Manual restore guidance (no automatic restore)

There is intentionally no restore function. Never copy a backup over a live tracker as an automatic response to an error.

1. Stop all tracker processes and preserve the current tracker directory and transaction artifacts as a separate copy before deciding to restore.
2. Verify the selected backup manifest and hashes as above. Work from a copy of the backup in a scratch directory, not the only retained backup.
3. Compare the manifest against the current tracker and decide explicitly which paths to restore. Copy only listed tracker data paths; do not copy `backup-manifest.json` into the tracker. The root `.git` entry was excluded and is not restored by this backup.
4. Preserve any current files not present in the selected backup. Resolve conflicting/current state manually; do not merge event arrays by guesswork.
5. After an explicitly approved restore, validate the restored tracker before reopening it. Keep the original backup and pre-restore copy until validation is complete.

This procedure is guidance for human inspection only, not a tested restore implementation. Full migration fault-injection at every transaction phase, committed-journal restart recovery, cross-platform durability, and integration behavior remain unverified. The transaction foundation's recovery implementation is exercised here with an uncommitted-journal restart fixture only.

## Validation evidence

- `cd packages/library && bun test tests/core/migration.test.ts`: 8 passed, 0 failed.
- `cd packages/library && bun run typecheck`: passed.
- `cd packages/library && bunx eslint src/core/migration.ts tests/core/migration.test.ts`: passed.
- Full library suite and public integration are not claimed by this note.
