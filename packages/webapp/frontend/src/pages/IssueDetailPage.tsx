import { useParams, Link } from "react-router";
import { useIssue, useUpdateIssue } from "@/hooks/use-issues";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { PriorityIndicator } from "@/components/shared/PriorityIndicator";
import { TagInput } from "@/components/issue-detail/TagInput";
import { ParentSelector } from "@/components/issue-detail/ParentSelector";
import { CommentsSection } from "@/components/issue-detail/CommentsSection";
import { BlockagesSection } from "@/components/issue-detail/BlockagesSection";
import { SubIssuesSection } from "@/components/issue-detail/SubIssuesSection";
import { HistorySection } from "@/components/issue-detail/HistorySection";
import { SessionReferences } from "@/components/issue-detail/SessionReferences";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useUsers } from "@/hooks/use-users";
import { useState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AppLayout } from "@/components/layout/AppLayout";
import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import { issueDepths, levelName, statusesAt, useConfig } from "@/hooks/use-config";
import { useIssues } from "@/hooks/use-issues";
const PRIORITY_OPTIONS = [1, 2, 3, 4, 5] as const;

export function IssueDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: issue, isLoading, error } = useIssue(id!);
  const { data: users } = useUsers();
  const configQuery = useConfig();
  const { data: config } = configQuery;
  const { data: allIssues } = useIssues({});
  const updateIssue = useUpdateIssue();

  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionValue, setDescriptionValue] = useState("");

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleValue, setTitleValue] = useState("");
  const [sessionReferencesOpen, setSessionReferencesOpen] = useState(false);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (error || !issue) {
    return (
      <div className="py-10 text-center">
        <p className="text-slate-500">Issue not found or failed to load.</p>
        <Link to="/" className="mt-2 inline-block text-sm text-blue-600 hover:underline">
          Back to issues
        </Link>
      </div>
    );
  }

  const depthMap = issueDepths(allIssues ?? []);
  const level = depthMap.get(issue.id) ?? 0;
  const configuredStatuses = statusesAt(config, level);
  const statusOptions = configuredStatuses ? [...configuredStatuses.pending, ...configuredStatuses.ready, ...configuredStatuses.closed] : [];
  if (config && !statusOptions.includes(issue.status)) statusOptions.unshift(issue.status);

  function handleStatusChange(value: string | number | null) {
    if (value !== null) updateIssue.mutate({ id: id!, data: { status: String(value) } });
  }

  function handlePriorityChange(value: string | number | null) {
    updateIssue.mutate({ id: id!, data: { priority: Number(value) } });
  }

  function handleAssigneeChange(value: string | number | null) {
    updateIssue.mutate({
      id: id!,
      data: { assignee: value === "__none__" ? null : String(value) },
    });
  }

  function handleDescriptionSave() {
    if (issue && descriptionValue !== issue.description) {
      updateIssue.mutate({ id: id!, data: { description: descriptionValue } });
    }
    setEditingDescription(false);
  }

  function handleTitleSave() {
    if (issue && titleValue.trim() && titleValue !== issue.title) {
      updateIssue.mutate({ id: id!, data: { title: titleValue.trim() } });
    }
    setEditingTitle(false);
  }

  function handleTitleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      handleTitleSave();
    } else if (e.key === "Escape") {
      setEditingTitle(false);
    }
  }

  function handleTagsChange(tags: string[]) {
    updateIssue.mutate({ id: id!, data: { tags } });
  }

  return (
    <AppLayout
      titleContent={
        <div>
          {editingTitle ? (
            <Input
              className="text-xl h-auto py-1 font-bold text-slate-900"
              value={titleValue}
              onChange={(e) => setTitleValue(e.target.value)}
              onKeyDown={handleTitleKeyDown}
              onBlur={() => setEditingTitle(false)}
              autoFocus
            />
          ) : (
            <h1
              className="cursor-text text-2xl font-bold text-slate-900"
              title="Click to edit title"
              onClick={() => {
                setTitleValue(issue.title);
                setEditingTitle(true);
              }}
            >
              {issue.title}
            </h1>
          )}
          <p className="mt-1 font-mono text-xs text-slate-400">{issue.id}</p>
        </div>
      }
      breadcrumbs={[
        { label: "Dashboard", href: "/" },
        { label: "Issues", href: "/issues" },
      ]}
    >
      <div className="space-y-6">
        {/* Back to issues link */}
        <div>
          <Link
            to="/"
            className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to issues
          </Link>
        </div>

        {/* Properties row */}
        <div className="flex flex-wrap items-center gap-4">
          <span className="text-sm text-slate-500">Level: {levelName(config, level)}</span>
          {/* Status */}
          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-500">Status:</span>
            <Select value={issue.status} onValueChange={handleStatusChange} disabled={!configuredStatuses}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {statusOptions.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s === "in-progress" ? "In Progress" : s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {!config && <span role="alert" className="text-sm text-red-600">{configQuery.isError ? `Unable to load issue configuration: ${configQuery.error.message}` : "Loading issue configuration…"}</span>}
          {config && !configuredStatuses && <span role="alert" className="text-sm text-red-600">No status configuration is available for this hierarchy level.</span>}
          {/* Priority */}
          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-500">Priority:</span>
            <Select value={String(issue.priority)} onValueChange={handlePriorityChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRIORITY_OPTIONS.map((p) => (
                  <SelectItem key={p} value={String(p)}>
                    <PriorityIndicator priority={p} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Assignee */}
          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-500">Assignee:</span>
            <Select
              value={issue.assignee ?? "__none__"}
              onValueChange={handleAssigneeChange}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">
                  <span className="text-slate-400">Unassigned</span>
                </SelectItem>
                {users?.map((u) => (
                  <SelectItem key={u.name} value={u.name}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Status & Priority display */}
        <div className="flex items-center gap-3">
          <StatusBadge status={issue.status} />
          <PriorityIndicator priority={issue.priority} />
        </div>

        {/* Tags */}
        <div className="flex items-center gap-2">
          <span className="text-sm text-slate-500">Tags:</span>
          <TagInput tags={issue.tags} onTagsChange={handleTagsChange} />
        </div>

        {/* Parent */}
        <ParentSelector issueId={id!} parentId={issue.parentId} />
        {updateIssue.error && <p role="alert" className="text-sm text-red-600">{updateIssue.error.message}</p>}

        {/* Timestamps */}
        <div className="flex gap-4 text-sm text-slate-400">
          <span>
            Created {new Date(issue.createdAt).toLocaleDateString()} by{" "}
            {issue.createdBy}
          </span>
          <span>
            Updated {new Date(issue.updatedAt).toLocaleDateString()}
          </span>
        </div>

        {/* Description */}
        <div className="border-t pt-4">
          <h3 className="mb-2 text-sm font-medium text-slate-700">Description</h3>
          {editingDescription ? (
            <div className="space-y-2">
              <Textarea
                value={descriptionValue}
                onChange={(e) => setDescriptionValue(e.target.value)}
                rows={6}
                autoFocus
              />
              <div className="flex gap-2">
                <Button size="sm" onClick={handleDescriptionSave}>
                  Save
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingDescription(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div
              className="min-h-[80px] cursor-pointer rounded-md border border-dashed border-slate-200 p-3 text-sm text-slate-600 hover:border-slate-300"
              onClick={() => {
                setDescriptionValue(issue.description);
                setEditingDescription(true);
              }}
            >
              {issue.description || (
                <span className="italic text-slate-400">
                  Click to add a description...
                </span>
              )}
            </div>
          )}
        </div>

        {/* Blockages */}
        <BlockagesSection issueId={id!} />

        {/* Sub-issues */}
        <SubIssuesSection issueId={id!} />

        {/* Comments */}
        <CommentsSection issueId={id!} />

        {/* Session references are loaded only after the user opens this section. */}
        <section className="border-t pt-4" aria-labelledby="session-references-toggle-label">
          <Button
            type="button"
            variant="ghost"
            className="h-auto justify-start gap-2 px-0 text-sm font-medium text-slate-700 hover:bg-transparent"
            aria-expanded={sessionReferencesOpen}
            aria-controls="session-references-panel"
            onClick={() => setSessionReferencesOpen((open) => !open)}
          >
            {sessionReferencesOpen ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
            <span id="session-references-toggle-label">Session references</span>
            <span className="text-xs font-normal text-slate-500">(manual; URIs may be sensitive)</span>
          </Button>
          <div id="session-references-panel">{sessionReferencesOpen && <SessionReferences key={issue.id} issueId={issue.id} />}</div>
        </section>

        {/* History */}
        <HistorySection issueId={id!} />
      </div>
    </AppLayout>
  );
}
