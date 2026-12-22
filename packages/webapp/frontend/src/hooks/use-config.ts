import { useQuery } from "@tanstack/react-query";
import { configApi } from "@/api/config";
import type { ConfigFile } from "@/types";
export { DEFAULT_LEVEL_STATUS, isNonClosedStatus, statusCategory, statusesAt } from "@/lib/issue-workflow";

export function useConfig() {
  return useQuery({ queryKey: ["config"], queryFn: () => configApi.get() });
}

export function levelName(config: ConfigFile | undefined, level: number): string {
  return config?.nestingLevels?.[level] ?? `Level ${level}`;
}

export function issueDepths(issues: Array<{ id: string; parentId: string | null }>): Map<string, number> {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const cache = new Map<string, number>();
  function depth(id: string, visiting = new Set<string>()): number {
    if (cache.has(id)) return cache.get(id)!;
    const issue = byId.get(id);
    if (!issue?.parentId || visiting.has(id)) return 0;
    visiting.add(id);
    const value = depth(issue.parentId, visiting) + 1;
    cache.set(id, value);
    return value;
  }
  for (const issue of issues) depth(issue.id);
  return cache;
}
