import type { ConfigFile, LevelStatusConfig, StatusCategory } from "../types";

export const DEFAULT_LEVEL_STATUS: LevelStatusConfig = {
  pending: ["idea"],
  ready: ["todo", "in-progress", "done"],
  closed: ["closed"],
};

/** A missing config is unknown; defaults apply only after config was fetched. */
export function statusesAt(config: ConfigFile | undefined, level: number): LevelStatusConfig | null {
  if (!config) return null;
  const configured = config.levelStatuses;
  if (!configured?.length) return DEFAULT_LEVEL_STATUS;
  return config.nestingLevels ? (configured[level] ?? null) : configured[0];
}

export function statusCategory(config: ConfigFile | undefined, level: number, status: string): StatusCategory | null {
  const statuses = statusesAt(config, level);
  if (!statuses) return null;
  return (["pending", "ready", "closed"] as const).find((category) => statuses[category].includes(status)) ?? null;
}

export function isNonClosedStatus(config: ConfigFile | undefined, level: number, status: string): boolean {
  const category = statusCategory(config, level, status);
  return category === "pending" || category === "ready";
}
