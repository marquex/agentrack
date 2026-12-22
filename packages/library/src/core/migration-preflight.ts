import {
  getStatusCategory,
  validateLevelConfiguration,
  validateLevel,
  type LevelConfiguration,
} from "./level-config";

/** Read-only projection of an issue and the event fields relevant to migration. */
export interface MigrationIssueSnapshot {
  id: string;
  parentId: string | null;
  status: string;
  events?: readonly MigrationEventSnapshot[];
}

/** Event data is retained as a validation input; preflight never rewrites it. */
export interface MigrationEventSnapshot {
  type: string;
  status?: string;
  parentId?: string | null;
}

export interface MigrationDependencySnapshot {
  blockerId: string;
  blockedId: string;
  status: string;
}

export interface MigrationPreflightInput {
  issues: readonly MigrationIssueSnapshot[];
  dependencies: readonly MigrationDependencySnapshot[];
  configuration?: LevelConfiguration;
}

export type MigrationDiagnosticCode =
  | "DUPLICATE_ISSUE_ID"
  | "INVALID_ISSUE_ID"
  | "MISSING_PARENT"
  | "PARENT_CYCLE"
  | "MALFORMED_PARENT_REFERENCE"
  | "INVALID_STATUS"
  | "MALFORMED_EVENT_REFERENCE"
  | "INVALID_CONFIGURATION"
  | "MALFORMED_DEPENDENCY_REFERENCE"
  | "MISSING_DEPENDENCY_ISSUE"
  | "INVALID_DEPENDENCY_STATUS"
  | "ACTIVE_DEPENDENCY_CYCLE";

export interface MigrationDiagnostic {
  code: MigrationDiagnosticCode;
  message: string;
  issueId?: string;
  referenceId?: string;
}

/** One result per supplied issue, in input order. A null level means it could not be derived safely. */
export interface MigrationComputedLevel {
  issueId: string;
  level: number | null;
}

export interface MigrationPreflightResult {
  levels: MigrationComputedLevel[];
  diagnostics: MigrationDiagnostic[];
  valid: boolean;
}

function validReference(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function diagnosticOrder(a: MigrationDiagnostic, b: MigrationDiagnostic): number {
  return (
    (a.issueId ?? "").localeCompare(b.issueId ?? "") ||
    a.code.localeCompare(b.code) ||
    (a.referenceId ?? "").localeCompare(b.referenceId ?? "") ||
    a.message.localeCompare(b.message)
  );
}

/**
 * Validate a migration snapshot and derive parent-chain levels without changing any input.
 * Invalid and ambiguous records are reported, never filtered from the returned level list.
 */
export function preflightMigration(input: MigrationPreflightInput): MigrationPreflightResult {
  const diagnostics: MigrationDiagnostic[] = [];
  const config = input.configuration ?? {};
  const configurationErrors = validateLevelConfiguration(config);
  for (const message of configurationErrors) {
    diagnostics.push({ code: "INVALID_CONFIGURATION", message });
  }

  const byId = new Map<string, MigrationIssueSnapshot[]>();
  for (const issue of input.issues) {
    if (!validReference(issue.id)) {
      diagnostics.push({
        code: "INVALID_ISSUE_ID",
        issueId: issue.id,
        message: "Issue ID must be a non-empty, trimmed string.",
      });
      continue;
    }
    const matching = byId.get(issue.id) ?? [];
    matching.push(issue);
    byId.set(issue.id, matching);
  }
  for (const [id, matching] of byId) {
    if (matching.length > 1) {
      diagnostics.push({
        code: "DUPLICATE_ISSUE_ID",
        issueId: id,
        message: `Issue ID '${id}' occurs ${matching.length} times.`,
      });
    }
  }

  const levelByIssue = new Map<MigrationIssueSnapshot, number>();
  const visiting = new Set<string>();
  const cyclic = new Set<string>();
  const cycleReported = new Set<string>();
  const deriveLevel = (issue: MigrationIssueSnapshot): number | null => {
    if (!validReference(issue.id) || (byId.get(issue.id)?.length ?? 0) !== 1) return null;
    const cached = levelByIssue.get(issue);
    if (cached !== undefined) return cached;
    if (visiting.has(issue.id)) {
      cyclic.add(issue.id);
      if (!cycleReported.has(issue.id)) {
        cycleReported.add(issue.id);
        diagnostics.push({
          code: "PARENT_CYCLE",
          issueId: issue.id,
          message: `Parent chain contains a cycle at '${issue.id}'.`,
        });
      }
      return null;
    }
    if (issue.parentId === null) {
      levelByIssue.set(issue, 0);
      return 0;
    }
    if (!validReference(issue.parentId)) {
      diagnostics.push({
        code: "MALFORMED_PARENT_REFERENCE",
        issueId: issue.id,
        message: `Issue '${issue.id}' has a malformed parent ID.`,
      });
      return null;
    }
    const parents = byId.get(issue.parentId);
    if (!parents) {
      diagnostics.push({
        code: "MISSING_PARENT",
        issueId: issue.id,
        referenceId: issue.parentId,
        message: `Issue '${issue.id}' refers to missing parent '${issue.parentId}'.`,
      });
      return null;
    }
    if (parents.length !== 1) return null;

    visiting.add(issue.id);
    const parentLevel = deriveLevel(parents[0]!);
    visiting.delete(issue.id);
    if (parentLevel === null) {
      if (cyclic.has(issue.parentId)) cyclic.add(issue.id);
      return null;
    }
    const level = parentLevel + 1;
    levelByIssue.set(issue, level);
    return level;
  };

  for (const issue of input.issues) {
    const level = deriveLevel(issue);
    if (level !== null) {
      const levelError = validateLevel(level, config);
      if (levelError)
        diagnostics.push({
          code: "INVALID_CONFIGURATION",
          issueId: issue.id,
          message: `Issue '${issue.id}': ${levelError}`,
        });
      if (
        levelError === null &&
        configurationErrors.length === 0 &&
        getStatusCategory(level, issue.status, config) === null
      ) {
        diagnostics.push({
          code: "INVALID_STATUS",
          issueId: issue.id,
          message: `Status '${issue.status}' is not configured for level ${level}.`,
        });
      }
    }
    for (const event of issue.events ?? []) {
      if (
        event.parentId !== undefined &&
        event.parentId !== null &&
        !validReference(event.parentId)
      ) {
        diagnostics.push({
          code: "MALFORMED_EVENT_REFERENCE",
          issueId: issue.id,
          message: `Issue '${issue.id}' has an event with a malformed parent ID.`,
        });
      }
      if (
        event.status !== undefined &&
        (typeof event.status !== "string" || event.status.length === 0)
      ) {
        diagnostics.push({
          code: "INVALID_STATUS",
          issueId: issue.id,
          message: `Issue '${issue.id}' has an event with an invalid status value.`,
        });
      }
    }
  }
  // Mark every member of a parent cycle, including members whose DFS entry was earlier in the chain.
  for (const issue of input.issues) {
    if (validReference(issue.id) && cyclic.has(issue.id) && !cycleReported.has(issue.id)) {
      cycleReported.add(issue.id);
      diagnostics.push({
        code: "PARENT_CYCLE",
        issueId: issue.id,
        message: `Parent chain contains a cycle at '${issue.id}'.`,
      });
    }
  }

  const dependencyAdjacency = new Map<string, string[]>();
  for (const edge of input.dependencies) {
    const { blockerId, blockedId, status } = edge;
    if (!validReference(blockerId) || !validReference(blockedId)) {
      diagnostics.push({
        code: "MALFORMED_DEPENDENCY_REFERENCE",
        message: "Dependency contains a malformed issue ID.",
      });
      continue;
    }
    if (!byId.has(blockerId) || !byId.has(blockedId)) {
      diagnostics.push({
        code: "MISSING_DEPENDENCY_ISSUE",
        issueId: !byId.has(blockedId) ? blockedId : blockerId,
        referenceId: !byId.has(blockedId) ? blockedId : blockerId,
        message: `Dependency '${blockerId}' -> '${blockedId}' refers to a missing issue.`,
      });
    }
    if (status !== "active" && status !== "resolved") {
      diagnostics.push({
        code: "INVALID_DEPENDENCY_STATUS",
        issueId: blockedId,
        referenceId: blockerId,
        message: `Dependency status '${status}' is invalid.`,
      });
    }
    if (status === "active") {
      const next = dependencyAdjacency.get(blockedId) ?? [];
      next.push(blockerId);
      dependencyAdjacency.set(blockedId, next);
    }
  }
  const dependencyVisiting = new Set<string>();
  const dependencyVisited = new Set<string>();
  const dependencyCycleNodes = new Set<string>();
  const walkDependency = (id: string, path: string[]): void => {
    if (dependencyVisiting.has(id)) {
      const start = path.indexOf(id);
      for (const member of path.slice(Math.max(start, 0))) dependencyCycleNodes.add(member);
      return;
    }
    if (dependencyVisited.has(id)) return;
    dependencyVisiting.add(id);
    for (const next of dependencyAdjacency.get(id) ?? []) walkDependency(next, [...path, id]);
    dependencyVisiting.delete(id);
    dependencyVisited.add(id);
  };
  for (const id of [...dependencyAdjacency.keys()].sort()) walkDependency(id, []);
  for (const issueId of [...dependencyCycleNodes].sort()) {
    diagnostics.push({
      code: "ACTIVE_DEPENDENCY_CYCLE",
      issueId,
      message: `Active dependency graph contains a cycle involving '${issueId}'.`,
    });
  }

  diagnostics.sort(diagnosticOrder);
  const levels = input.issues.map((issue) => ({
    issueId: issue.id,
    level: levelByIssue.get(issue) ?? null,
  }));
  return { levels, diagnostics, valid: diagnostics.length === 0 };
}
