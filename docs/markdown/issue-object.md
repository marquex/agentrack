# The issue object

An issue in agentrack is a set of properties that describe a unit of work, plus an event log used to compute its current state. Events are normally appended, but tracker files can be edited or deleted; the log is not tamper-proof.

## Properties

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `id` | string | auto-generated | A unique 10-character identifier, time-sortable and random |
| `title` | string | required | Short description of the issue |
| `description` | string | `""` | Detailed description, supports any text |
| `status` | string | configured default (currently `idea`) | Exact configured status name for the issue's level (see below) |
| `assignee` | string \| null | `null` | User or agent assigned to work on the issue |
| `parentId` | string \| null | `null` | ID of the parent issue for hierarchy (see [Hierarchy and blockages](./hierarchy-and-blockages.md)) |
| `tags` | string[] | `[]` | Arbitrary labels for categorization and filtering |
| `priority` | 1 \| 2 \| 3 \| 4 \| 5 | `3` | Urgency: 1 = critical, 5 = trivial |

### Computed fields

These fields are not stored directly but are derived from the event log:

| Field | Type | Description |
|-------|------|-------------|
| `createdAt` | string (ISO 8601) | Timestamp of the `creation` event |
| `createdBy` | string | Author of the `creation` event (the user who created the issue) |
| `updatedAt` | string (ISO 8601) | Timestamp of the most recent event |

### ID format

Issue IDs are 10-character strings generated from a timestamp plus randomness:

```javascript
Date.now().toString(36).slice(0, 6) + Math.random().toString(36).slice(-4)
```

This produces IDs like `m1x2k9ab3c` that are:
- **Sortable by creation time** -- the first 6 characters encode the timestamp
- **Collision-resistant** -- the last 4 characters add randomness
- **Short enough** to reference in conversations, commit messages, and CLI commands

### Priority guide

| Priority | Label | Use for |
|----------|-------|---------|
| 1 | Critical | Production outages, blocking issues |
| 2 | Important | Must-do tasks for current milestone |
| 3 | Normal | Standard work (default) |
| 4 | Low | Nice-to-have improvements |
| 5 | Trivial | Minor cleanup, documentation typos |

## Status lifecycle

Status names are configurable per nesting level and assigned to one of three categories: `pending`, `ready`, or `closed`. The default configuration uses `idea` (pending), `todo`, `in-progress`, and `done` (ready), and `closed` (closed). Categories classify statuses; they do not enforce ordered transitions. See the [migration and compatibility guide](../migration-guide.md) for configuration and migration notes.

### Status updates and hierarchy

A status update changes only the issue named in the update. A parent may be set to any status regardless of child statuses; changing a child does not promote its parent, and closing a parent does not close its children. See [Hierarchy and blockages](./hierarchy-and-blockages.md).

### Status filters

`--status` matches an exact configured status name. `--status-category` matches `pending`, `ready`, or `closed`; these filters are distinct. There is no special `open` filter.

## Event sourcing model

Agentrack uses an event-sourcing architecture. Instead of storing the current state of an issue, it stores events and computes state by replaying them in order. Mutations normally append events, but event files are ordinary local files: they can be changed or removed, and issue deletion hard-deletes the file. This is not a tamper-proof audit log.

### Event structure

Each event has:

| Field | Type | Description |
|-------|------|-------------|
| `timestamp` | string (ISO 8601) | When the event occurred |
| `type` | string | The kind of event |
| `author` | string | The user who performed the action |
| `content` | object \| string | Event-specific data (varies by type) |

### Event types

| Type | When it occurs |
|------|---------------|
| `creation` | Issue is created (no content -- just a marker) |
| `update` | Issue properties are changed (title, status, assignee, etc.) |
| `comment` | A comment is added |
| `comment-update` | A comment is edited |
| `comment-delete` | A comment is deleted |
| `blockage-added` | The issue is blocked by another issue |
| `blockage-resolved` | A blockage on the issue is resolved |
| `blockage-deleted` | A blockage is removed entirely |

### How state is computed

When you run `agt view <id>`, agentrack:

1. Reads the issue's JSON file (an array of events).
2. Starts with an empty state.
3. Applies each event in order:
   - `creation` sets the initial timestamp and author.
   - `update` events merge their `content` into the current state.
4. Returns the final computed state.

This means:
- `agt events list <id>` shows the events currently present in that issue's event file.
- The event log is used to compute issue state; the index is a derived lookup structure.
- History can be altered or removed by someone with filesystem access, and is not guaranteed immutable.

### Example event log

```json
[
  {
    "timestamp": "2025-01-15T10:00:00.000Z",
    "type": "creation",
    "author": "alice"
  },
  {
    "timestamp": "2025-01-15T10:00:00.000Z",
    "type": "update",
    "author": "alice",
    "content": {
      "title": "Fix login bug",
      "description": "Users cannot log in with SSO",
      "status": "todo",
      "assignee": "bob",
      "tags": ["bug", "auth"],
      "priority": 2
    }
  },
  {
    "timestamp": "2025-01-15T11:00:00.000Z",
    "type": "update",
    "author": "bob",
    "content": { "status": "in-progress" }
  },
  {
    "timestamp": "2025-01-15T14:00:00.000Z",
    "type": "comment",
    "author": "bob",
    "content": { "id": "c1a2b3", "content": "Found the issue: expired SSO certificate" }
  },
  {
    "timestamp": "2025-01-15T15:00:00.000Z",
    "type": "update",
    "author": "bob",
    "content": { "status": "done" }
  }
]
```

## View output example

Running `agt view <id>` on the above event log would return:

```json
{
  "id": "m1x2k9ab",
  "title": "Fix login bug",
  "description": "Users cannot log in with SSO",
  "status": "done",
  "assignee": "bob",
  "tags": ["bug", "auth"],
  "parentId": null,
  "priority": 2,
  "createdAt": "2025-01-15T10:00:00.000Z",
  "createdBy": "alice",
  "updatedAt": "2025-01-15T15:00:00.000Z"
}
```

## See also

- [Hierarchy and blockages](./hierarchy-and-blockages.md) -- How issues relate to each other
- [CLI reference](./cli-reference.md) -- Commands for creating, viewing, and updating issues
- [JavaScript reference](./javascript-reference.md) -- Tracker methods and types
- [Storing issues in git](./storing-issues-in-git.md) -- How event files are persisted on the git branch
- [Migration and compatibility guide](../migration-guide.md) -- Status configuration, API errors, and operational limits
