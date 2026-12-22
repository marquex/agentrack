import { useState } from "react";
import { Link } from "react-router";
import { useIssues } from "@/hooks/use-issues";
import { ChevronRight, ChevronDown } from "lucide-react";
import { StatusBadge } from "@/components/shared/StatusBadge";
import type { Issue } from "@/types";
import { levelName, useConfig } from "@/hooks/use-config";

interface IssueTreeProps {
  issues: Issue[];
}

export function IssueTree({ issues }: IssueTreeProps) {
  const { data: config } = useConfig();
  return (
    <div className="divide-y rounded-lg border bg-white">
      {issues.map((issue) => (
        <IssueTreeRow key={issue.id} issue={issue} depth={0} config={config} />
      ))}
    </div>
  );
}

interface IssueTreeRowProps {
  issue: Issue;
  depth: number;
  config?: import("@/types").ConfigFile;
}

function IssueTreeRow({ issue, depth, config }: IssueTreeRowProps) {
  const [expanded, setExpanded] = useState(false);

  // Always query children by parentId, but keep the query disabled while
  // collapsed so collapsed rows never trigger an all-issues fetch.
  const { data: children } = useIssues(
    { parentId: issue.id },
    { enabled: expanded }
  );
  const hasChildren = expanded && children && children.length > 0;

  return (
    <>
      <div
        className="flex items-center hover:bg-slate-50 transition-colors"
        style={{ paddingLeft: `${depth * 24 + 16}px` }}
      >
        {/* Expand/collapse chevron */}
        <button
          className="flex h-9 w-6 shrink-0 items-center justify-center text-slate-400 hover:text-slate-600"
          onClick={() => setExpanded(!expanded)}
          aria-label={expanded ? "Collapse" : "Expand"}
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </button>

        {/* Issue row content (link) */}
        <Link
          to={`/issues/${issue.id}`}
          className="flex flex-1 items-center gap-4 py-3 pr-4"
        >
          {/* ID */}
          <span className="shrink-0 font-mono text-xs text-slate-400 w-20">
            {issue.id}
          </span>

          {/* Title */}
          <span className="flex-1 truncate text-sm text-slate-900 font-medium">
            {issue.title}
            <span className="ml-2 text-xs font-normal text-slate-400">{levelName(config, depth)}</span>
          </span>

          {/* Status */}
          <span className="shrink-0" onClick={(e) => e.preventDefault()}>
            <StatusBadge status={issue.status} />
          </span>

          {/* Priority */}
          <span className="shrink-0 w-14 text-sm text-slate-600">
            P{issue.priority}
          </span>

          {/* Assignee */}
          <span className="shrink-0 w-20 text-sm text-slate-500 truncate">
            {issue.assignee || "—"}
          </span>

          {/* Tags */}
          <span className="shrink-0 flex gap-1 max-w-32">
            {issue.tags.slice(0, 2).map((tag) => (
              <span
                key={tag}
                className="inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500"
              >
                {tag}
              </span>
            ))}
            {issue.tags.length > 2 && (
              <span className="text-xs text-slate-400">
                +{issue.tags.length - 2}
              </span>
            )}
          </span>
        </Link>
      </div>

      {/* Children */}
      {hasChildren &&
        children.map((child) => (
          <IssueTreeRow key={child.id} issue={child} depth={depth + 1} config={config} />
        ))}
    </>
  );
}
