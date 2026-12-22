# Hierarchy and blockages

Agentrack supports two mechanisms for organizing and constraining issues: **hierarchy** (parent-child relationships) and **blockages** (dependency tracking). These work together to help you model complex projects where tasks depend on each other.

## Issue hierarchy

Issues can form a tree structure through the `parentId` property. A parent issue can have multiple children, and children can themselves have children. Configured nesting levels can impose a maximum depth.

### Creating parent-child relationships

Use `--parentId` when creating or updating an issue:

```bash
# Create an epic
agt create "User authentication feature" --status todo
# { "id": "abc123" }

# Create a sub-task under the epic
agt create "Implement login endpoint" --status todo --parentId abc123
# { "id": "def456" }

# Create a sub-sub-task
agt create "Write unit tests for login" --status idea --parentId def456
# { "id": "ghi789" }
```

In JavaScript:

```javascript
const { id: epicId } = await tracker.create({
  title: "User authentication feature",
  status: "todo",
});

const { id: taskId } = await tracker.create({
  title: "Implement login endpoint",
  status: "todo",
  parentId: epicId,
});

// Reparent an existing issue
await tracker.update("ghi789", { parentId: taskId });
```

### Detaching from a parent and moving issues

To remove an issue from a hierarchy, set `parentId` to null only when detaching preserves its current level:

```bash
agt update ghi789 --parentId null
```

Reparenting also must preserve the issue's existing level. Moving beneath a parent at another depth is rejected; descendants are not recursively re-leveled. Plan same-depth moves rather than expecting an implicit subtree move. See the [migration and compatibility guide](../migration-guide.md#statuses-categories-and-nesting-levels).

### Listing children

Filter by `parentId` to see children of a specific issue:

```bash
agt list --parentId abc123
```

### Hierarchy structure

The index file maintains a `childrenOf` map for efficient parent-to-children lookups:

```json
{
  "childrenOf": {
    "abc123": ["def456"],
    "def456": ["ghi789"]
  }
}
```

This map is updated when issues are created or reparented. Deleting an issue with children is rejected, so reparent or separately delete children before deleting their parent.

## Explicit issue mutations

Hierarchy is structural: each issue has at most one parent, and parent-child links are reflected in the index. Creating an issue or changing its parent does not change the status or other fields of any other issue.

Status updates are explicit and apply only to the issue named in the update. A parent may be set to `done` or `closed` even when its children have other statuses; a child changing status does not promote its parent. Closing a parent does not close its children. Creating a child under, or reparenting a child to, a `closed` parent is allowed.

```bash
# These updates affect only the named issue; neither one changes the other.
agt update def456 --status in-progress
agt update abc123 --status done
```

### Example: Epic with stories

```bash
agt create "Search feature" --status todo
# { "id": "epic1" }
agt create "Design search API" --status todo --parentId epic1
agt update story1id --status in-progress
# Only story1id changes status; epic1 remains todo.
```

## Blockages

Blockages record dependencies between issues: an issue can be **blocked by** one or more other issues. They do not prevent an issue from being manually updated or worked on. The removed `agt next` command is not available to automatically screen blocked issues.

### Adding a blockage

```bash
agt blockages add <blocked-id> --by <blocker-id> [<blocker-id> ...]
```

You can specify multiple blockers in a single command for atomic dependency creation:

```bash
agt blockages add feature-x --by infra-setup db-migration
```

In JavaScript:

```javascript
await tracker.blockagesAdd("feature-x", {
  blockerIds: ["infra-setup", "db-migration"],
});
```

The operation is **atomic**: if adding any of the blockers would create a circular dependency, the entire operation is rejected and no changes are written.

### Bidirectional tracking

Blockages are tracked in both directions in `dependencies.json`:

- **`blockedBy`** -- "What blocks this issue?" (looking up from the blocked issue)
- **`blocks`** -- "What does this issue block?" (looking up from the blocker)

```json
{
  "blockedBy": {
    "feature-x": [
      { "blockerId": "infra-setup", "status": "active" },
      { "blockerId": "db-migration", "status": "active" }
    ]
  },
  "blocks": {
    "infra-setup": [
      { "blockedId": "feature-x", "status": "active" }
    ],
    "db-migration": [
      { "blockedId": "feature-x", "status": "active" }
    ]
  }
}
```

### Listing blockages

```bash
agt blockages list <issue-id>
```

Output:

```json
{
  "issueId": "feature-x",
  "blockedBy": [
    { "blockerId": "infra-setup", "status": "active" },
    { "blockerId": "db-migration", "status": "resolved" }
  ],
  "blocks": [
    { "blockedId": "feature-y", "status": "active" }
  ]
}
```

In JavaScript:

```javascript
const blockages = await tracker.blockagesList("feature-x");
// blockages.blockedBy -- what blocks this issue
// blockages.blocks -- what this issue blocks
```

### Resolving a blockage

Manually mark a blockage as resolved:

```bash
agt blockages resolve feature-x --by infra-setup
```

In JavaScript:

```javascript
await tracker.blockagesResolve("feature-x", {
  blockerIds: ["infra-setup"],
});
```

Resolved blockages remain in the index for historical visibility but no longer prevent the issue from being worked on.

### Deleting a blockage

Remove a blockage entirely (use when it was added by mistake):

```bash
agt blockages delete feature-x --by wrong-id
```

Unlike resolving, deleting removes the entry from the index entirely. A `blockage-deleted` event is appended to the blocked issue's event file; event files are ordinary local data, not tamper-proof audit logs.

### Blockage lifecycle

```
added (active) --> resolved
                --> deleted
```

| Action | Effect on index | Effect on event log |
|--------|----------------|---------------------|
| Add | Creates entry in `blockedBy` and `blocks` | `blockage-added` event on blocked issue |
| Resolve | Changes status to `resolved` (keeps entry) | `blockage-resolved` event on blocked issue |
| Delete | Removes entry entirely | `blockage-deleted` event on blocked issue |

### Explicit blockage resolution

Changing an issue's status to `done` or `closed` does not resolve any blockage. Use `agt blockages resolve` (or `tracker.blockagesResolve`) to resolve a dependency explicitly. Active blockages remain active until resolved or deleted.

### Cycle detection

Agentrack prevents circular dependencies. When adding a blockage, the system walks the `blockedBy` graph transitively from the proposed blocker. If the walk reaches the blocked issue, a cycle exists and the operation is rejected.

When adding multiple blockages at once (`--by id1 id2 id3`), cycle detection runs against the projected state that includes earlier blockages in the same batch. If any pair introduces a cycle, the **entire batch** is rejected.

Only `active` entries participate in cycle detection. Resolved blockages do not.

### Impact score

When two unblocked issues have the same priority, the one that unblocks more downstream work should be picked first. The **impact score** of an issue is the count of active entries in `blocks[issueId]` -- how many issues are waiting on it.

The default sort order for listing issues:

1. **Priority ascending** (1 first)
2. **Impact score descending** (most unblocking first)
3. **`createdAt` ascending** (oldest first)

The list ordering can help consumers compare impact and priority, but current Agentrack does not implement a `next` recommendation or assignment policy.

### Example: Feature blocked by infrastructure

```bash
# Create the infrastructure task
agt create "Set up CI pipeline" --status todo --priority 1
# { "id": "infra1" }

# Create the feature that depends on it
agt create "Add automated tests" --status todo --priority 2
# { "id": "feat1" }

# Block the feature by the infrastructure task
agt blockages add feat1 --by infra1

# The feature is now blocked
agt blockages list feat1
# { "blockedBy": [{ "blockerId": "infra1", "status": "active" }], "blocks": [] }

# Completing the infrastructure task does not change the blockage.
agt update infra1 --status done
agt blockages list feat1
# { "blockedBy": [{ "blockerId": "infra1", "status": "active" }], "blocks": [] }

# Resolve it explicitly when appropriate.
agt blockages resolve feat1 --by infra1
```

## See also

- [The issue object](./issue-object.md) -- Issue properties and the status lifecycle
- [CLI reference](./cli-reference.md) -- Commands for managing hierarchy and blockages
- [JavaScript reference](./javascript-reference.md) -- API methods for blockages and hierarchy
- [Storing issues in git](./storing-issues-in-git.md) -- How the dependency index is persisted
