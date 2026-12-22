/** Pure domain helpers for configurable nesting levels and per-level statuses. */

export const STATUS_CATEGORIES = ["pending", "ready", "closed"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export interface LevelStatusConfig {
  pending: string[];
  ready: string[];
  closed: string[];
}

/** Fields are optional to distinguish absent configuration from an explicit empty value. */
export interface LevelConfiguration {
  nestingLevels?: string[];
  levelStatuses?: LevelStatusConfig[];
}

export interface LevelStatusRecord {
  level: number;
  status: string;
}

export const DEFAULT_LEVEL_STATUS: Readonly<LevelStatusConfig> = Object.freeze({
  pending: Object.freeze(["idea"]) as unknown as string[],
  ready: Object.freeze(["todo", "in-progress", "done"]) as unknown as string[],
  closed: Object.freeze(["closed"]) as unknown as string[],
});

function isNonNegativeInteger(level: number): boolean {
  return Number.isInteger(level) && level >= 0;
}

/** Returns all configuration errors; an empty list means the configuration is valid. */
export function validateLevelConfiguration(config: LevelConfiguration): string[] {
  const errors: string[] = [];
  const rawConfig: { nestingLevels?: unknown; levelStatuses?: unknown } = config;
  const rawNamedLevels = rawConfig.nestingLevels;
  const rawLevelStatuses = rawConfig.levelStatuses;
  const namedLevels = Array.isArray(rawNamedLevels) ? rawNamedLevels : undefined;
  const levelStatuses = Array.isArray(rawLevelStatuses) ? rawLevelStatuses : undefined;

  if (rawNamedLevels !== undefined && !Array.isArray(rawNamedLevels)) {
    errors.push("nestingLevels must be an array when configured.");
  } else if (namedLevels !== undefined) {
    if (namedLevels.length === 0) errors.push("nestingLevels must not be empty when configured.");
    const seen = new Set<string>();
    namedLevels.forEach((name, index) => {
      if (!isValidConfigurationName(name))
        errors.push(`nestingLevels[${index}] must be a non-empty name.`);
      else if (seen.has(name)) errors.push(`nestingLevels contains duplicate name '${name}'.`);
      else seen.add(name);
    });
  }

  if (rawLevelStatuses !== undefined && !Array.isArray(rawLevelStatuses)) {
    errors.push("levelStatuses must be an array when configured.");
  } else if (levelStatuses !== undefined) {
    const expectedCount = namedLevels === undefined ? 1 : namedLevels.length;
    if (levelStatuses.length !== expectedCount) {
      errors.push(
        rawNamedLevels === undefined
          ? "levelStatuses must contain exactly one entry when nestingLevels is absent."
          : `levelStatuses must contain exactly ${expectedCount} entries to match nestingLevels.`,
      );
    }
    levelStatuses.forEach((statuses, index) => {
      const levelLabel = `levelStatuses[${index}]`;
      if (!statuses || typeof statuses !== "object") {
        errors.push(`${levelLabel} must define pending, ready, and closed arrays.`);
        return;
      }
      for (const category of STATUS_CATEGORIES) {
        const names = statuses[category];
        if (!Array.isArray(names)) {
          errors.push(`${levelLabel}.${category} must be an array.`);
          continue;
        }
        if ((category === "pending" || category === "closed") && names.length === 0) {
          errors.push(`${levelLabel}.${category} must contain at least one status.`);
        }
        names.forEach((name, nameIndex) => {
          if (!isValidConfigurationName(name)) {
            errors.push(`${levelLabel}.${category}[${nameIndex}] must be a non-empty name.`);
          }
        });
      }
      const seen = new Set<string>();
      for (const category of STATUS_CATEGORIES) {
        const names = statuses[category];
        if (!Array.isArray(names)) continue;
        for (const name of names) {
          if (typeof name !== "string" || name.trim().length === 0) continue;
          if (seen.has(name))
            errors.push(`${levelLabel} contains duplicate status '${name}' across categories.`);
          seen.add(name);
        }
      }
    });
  }
  return errors;
}

/** Configuration names are trimmed for emptiness but otherwise preserved exactly. */
export function isValidConfigurationName(name: unknown): name is string {
  return typeof name === "string" && name.trim().length > 0;
}

/** Check that a stored depth is legal; unconfigured levels have no upper bound. */
export function validateLevel(level: number, config: LevelConfiguration): string | null {
  if (!isNonNegativeInteger(level)) return "Level must be a non-negative integer.";
  if (config.nestingLevels !== undefined && level >= config.nestingLevels.length) {
    return `Level ${level} is outside the configured nesting levels (0-${config.nestingLevels.length - 1}).`;
  }
  return null;
}

/** Resolve a display label, falling back to the numeric depth without named levels. */
export function getLevelName(level: number, config: LevelConfiguration): string | number {
  if (!isNonNegativeInteger(level)) throw new RangeError("Level must be a non-negative integer.");
  return config.nestingLevels?.[level] ?? level;
}

/** Status configuration at a depth; absent named levels use the sole entry as fallback. */
export function getLevelStatuses(
  level: number,
  config: LevelConfiguration,
): Readonly<LevelStatusConfig> {
  if (!isNonNegativeInteger(level)) throw new RangeError("Level must be a non-negative integer.");
  if (config.nestingLevels !== undefined) {
    if (!Array.isArray(config.nestingLevels))
      throw new TypeError("nestingLevels must be an array when configured.");
    if (level >= config.nestingLevels.length)
      throw new RangeError(`Level ${level} is outside the configured nesting levels.`);
  }
  if (config.levelStatuses === undefined) return DEFAULT_LEVEL_STATUS;
  if (!Array.isArray(config.levelStatuses))
    throw new TypeError("levelStatuses must be an array when configured.");
  const statuses =
    config.nestingLevels === undefined ? config.levelStatuses[0] : config.levelStatuses[level];
  if (statuses === undefined)
    throw new RangeError(`No status configuration exists for level ${level}.`);
  return statuses;
}

export function getStatusCategory(
  level: number,
  status: string,
  config: LevelConfiguration,
): StatusCategory | null {
  const statuses = getLevelStatuses(level, config);
  return STATUS_CATEGORIES.find((category) => statuses[category].includes(status)) ?? null;
}

export function isValidStatus(level: number, status: string, config: LevelConfiguration): boolean {
  return getStatusCategory(level, status, config) !== null;
}

/** Exact status and category filters are deliberately separate, never overloaded. */
export function matchesStatusFilter(
  level: number,
  issueStatus: string,
  filter: { status?: string; statusCategory?: StatusCategory },
  config: LevelConfiguration,
): boolean {
  if (filter.status !== undefined && issueStatus !== filter.status) return false;
  if (
    filter.statusCategory !== undefined &&
    getStatusCategory(level, issueStatus, config) !== filter.statusCategory
  )
    return false;
  return true;
}

/** Validate that a proposed config preserves existing issue depths and statuses. */
export function validateConfigurationCompatibility(
  config: LevelConfiguration,
  existingIssues: readonly LevelStatusRecord[],
  previousConfig?: LevelConfiguration,
): string[] {
  const errors = validateLevelConfiguration(config);
  if (errors.length > 0) return errors;
  for (const issue of existingIssues) {
    const levelError = validateLevel(issue.level, config);
    if (levelError) {
      errors.push(`Issue at level ${issue.level}: ${levelError}`);
      continue;
    }
    const nextCategory = getStatusCategory(issue.level, issue.status, config);
    if (nextCategory === null) {
      errors.push(`Status '${issue.status}' is not configured for level ${issue.level}.`);
      continue;
    }
    if (previousConfig !== undefined) {
      const previousCategory = getStatusCategory(issue.level, issue.status, previousConfig);
      if (previousCategory !== null && previousCategory !== nextCategory) {
        errors.push(
          `Status '${issue.status}' changes category from '${previousCategory}' to '${nextCategory}' at level ${issue.level}.`,
        );
      }
    }
  }
  return errors;
}
