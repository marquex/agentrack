import { join } from "node:path";
import type { IndexEntry, IndexFile, IssueId } from "../types";
import { atomicWriteJSON, readJSON } from "./file-io";
import type { TransactionContext } from "./transaction";

const INDEX_FILE = "index.json";

/**
 * Read the index file from the tracker directory.
 */
export async function readIndex(
  trackerDir: string,
  context?: TransactionContext,
): Promise<IndexFile> {
  return readJSON<IndexFile>(join(trackerDir, INDEX_FILE), context);
}

/**
 * Write the index file to the tracker directory atomically.
 */
export async function writeIndex(
  trackerDir: string,
  index: IndexFile,
  context?: TransactionContext,
): Promise<void> {
  await atomicWriteJSON(join(trackerDir, INDEX_FILE), index, context);
}

/**
 * Binary search for an entry by id in a sorted array.
 * Returns the index of the entry, or -1 if not found.
 */
function binarySearchIndex(entries: IndexEntry[], id: IssueId): number {
  let lo = 0;
  let hi = entries.length - 1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const midEntry = entries[mid];
    if (!midEntry) break; // Safety check for noUncheckedIndexedAccess
    const cmp = midEntry.id.localeCompare(id);
    if (cmp === 0) return mid;
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }

  return -1;
}

/**
 * Insert entry into the correct array (open or closed) maintaining sort by id.
 * Returns a new IndexFile (immutable — original is not mutated).
 */
export function insertEntry(
  index: IndexFile,
  entry: IndexEntry,
  isClosed = entry.status === "closed",
): IndexFile {
  const isOpen = !isClosed;
  const arr = isOpen ? index.open : index.closed;

  // Find insertion point via binary search
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const midEntry = arr[mid];
    if (midEntry && midEntry.id.localeCompare(entry.id) < 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const newArr = [...arr.slice(0, lo), entry, ...arr.slice(lo)];

  // Update childrenOf if entry has a parentId
  const childrenOf = { ...index.childrenOf };
  if (entry.parentId) {
    const existing = childrenOf[entry.parentId] ?? [];
    if (!existing.includes(entry.id)) childrenOf[entry.parentId] = [...existing, entry.id];
  }

  return isOpen ? { ...index, open: newArr, childrenOf } : { ...index, closed: newArr, childrenOf };
}

/**
 * Update an existing entry (find by id, replace).
 * Handles open <-> closed array moves if status changed.
 * Returns a new IndexFile (immutable — original is not mutated).
 */
export function updateEntry(
  index: IndexFile,
  id: IssueId,
  updates: Partial<IndexEntry>,
  isClosed = (updates.status ?? findEntry(index, id)?.status) === "closed",
): IndexFile {
  const openIdx = binarySearchIndex(index.open, id);
  const closedIdx = openIdx === -1 ? binarySearchIndex(index.closed, id) : -1;
  const wasClosed = openIdx === -1 && closedIdx !== -1;
  const oldEntry = openIdx !== -1 ? index.open[openIdx] : index.closed[closedIdx];
  if (!oldEntry) return index;
  const newEntry: IndexEntry = { ...oldEntry, ...updates };

  if (wasClosed === isClosed) {
    const entries = wasClosed ? [...index.closed] : [...index.open];
    entries[wasClosed ? closedIdx : openIdx] = newEntry;
    return wasClosed ? { ...index, closed: entries } : { ...index, open: entries };
  }

  const withoutEntry = wasClosed
    ? { ...index, closed: [...index.closed.slice(0, closedIdx), ...index.closed.slice(closedIdx + 1)] }
    : { ...index, open: [...index.open.slice(0, openIdx), ...index.open.slice(openIdx + 1)] };
  return insertEntry(withoutEntry, newEntry, isClosed);
}

/** Rebuild only the derived open/closed buckets while preserving hierarchy metadata. */
export function reclassifyIndex(
  index: IndexFile,
  isClosed: (entry: IndexEntry) => boolean,
): IndexFile {
  const open: IndexEntry[] = [];
  const closed: IndexEntry[] = [];
  for (const entry of [...index.open, ...index.closed]) {
    (isClosed(entry) ? closed : open).push(entry);
  }
  open.sort((a, b) => a.id.localeCompare(b.id));
  closed.sort((a, b) => a.id.localeCompare(b.id));
  return { ...index, open, closed };
}

/**
 * Binary search by id in both open and closed arrays.
 * Returns null if not found.
 */
export function findEntry(index: IndexFile, id: IssueId): IndexEntry | null {
  const openIdx = binarySearchIndex(index.open, id);
  if (openIdx !== -1) return index.open[openIdx] ?? null;

  const closedIdx = binarySearchIndex(index.closed, id);
  if (closedIdx !== -1) return index.closed[closedIdx] ?? null;

  return null;
}

/**
 * Add childId to parentId's children array in childrenOf map.
 * If the key doesn't exist, creates it. Ignores duplicates.
 * Returns a new IndexFile (immutable — original is not mutated).
 */
export function addChild(index: IndexFile, parentId: IssueId, childId: IssueId): IndexFile {
  const existing = index.childrenOf[parentId];
  if (existing && existing.includes(childId)) {
    return index; // Already present — no change
  }
  const childrenOf = { ...index.childrenOf };
  childrenOf[parentId] = existing ? [...existing, childId] : [childId];
  return { ...index, childrenOf };
}

/**
 * Remove childId from parentId's children array in childrenOf map.
 * Deletes the key from the map if the resulting array is empty.
 * Returns a new IndexFile (immutable — original is not mutated).
 */
export function removeChild(index: IndexFile, parentId: IssueId, childId: IssueId): IndexFile {
  const existing = index.childrenOf[parentId];
  if (!existing) return index;
  const filtered = existing.filter((id) => id !== childId);
  if (filtered.length === existing.length) return index; // Not found — no change
  const childrenOf = { ...index.childrenOf };
  if (filtered.length === 0) {
    delete childrenOf[parentId];
  } else {
    childrenOf[parentId] = filtered;
  }
  return { ...index, childrenOf };
}

/**
 * Get all child IDs for a given parent. Returns empty array if no children.
 */
export function getChildren(index: IndexFile, parentId: IssueId): IssueId[] {
  return index.childrenOf[parentId] ?? [];
}

/**
 * Remove entry from whichever array it's in.
 * Returns unchanged index if not found.
 * Returns a new IndexFile (immutable — original is not mutated).
 */
export function removeEntry(index: IndexFile, id: IssueId): IndexFile {
  const openIdx = binarySearchIndex(index.open, id);
  if (openIdx !== -1) {
    return { ...index, open: [...index.open.slice(0, openIdx), ...index.open.slice(openIdx + 1)] };
  }

  const closedIdx = binarySearchIndex(index.closed, id);
  if (closedIdx !== -1) {
    return {
      ...index,
      closed: [...index.closed.slice(0, closedIdx), ...index.closed.slice(closedIdx + 1)],
    };
  }

  return index;
}
