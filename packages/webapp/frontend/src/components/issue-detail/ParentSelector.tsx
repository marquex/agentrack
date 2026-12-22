import { useState, useRef, useEffect } from "react";
import { Link } from "react-router";
import { useIssue, useIssues, useUpdateIssue } from "@/hooks/use-issues";
import { Button } from "@/components/ui/button";
import { ExternalLink, X } from "lucide-react";

interface ParentSelectorProps {
  issueId: string;
  parentId: string | null;
}

export function ParentSelector({ issueId, parentId }: ParentSelectorProps) {
  const [editing, setEditing] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const updateIssue = useUpdateIssue();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const { data: existingParent, isLoading: parentLoading, error: parentError } = useIssue(parentId ?? "");
  const { data: searchResults } = useIssues(
    { search: searchTerm },
    { enabled: editing && !!searchTerm }
  );

  function handleClearParent() {
    updateIssue.mutate({ id: issueId, data: { parentId: null } });
  }

  function handleSetParent(newParentId: string) {
    updateIssue.mutate(
      { id: issueId, data: { parentId: newParentId } },
      {
        onSuccess: () => {
          setEditing(false);
          setSearchTerm("");
        },
      }
    );
  }

  useEffect(() => {
    if (editing && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [editing]);

  return (
    <div className="space-y-2">
      <label htmlFor="parent-selector" className="block text-sm font-medium text-slate-700">
        Parent
      </label>
      {editing ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              id="parent-selector"
              ref={searchInputRef}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search for parent issue..."
              className="flex-1 rounded-md border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-blue-400"
              autoFocus
              aria-label="Search for parent issue"
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setEditing(false);
                setSearchTerm("");
              }}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
          {parentLoading && parentId && <p role="status" className="text-xs text-slate-500">Loading current parent depth…</p>}
          {parentError && <p role="alert" className="text-sm text-red-600">Could not load current parent: {parentError.message}</p>}
          {updateIssue.error && <p role="alert" className="text-sm text-red-600">{updateIssue.error.message}</p>}
          {searchTerm && searchResults && (
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-slate-200 bg-white p-1">
              {searchResults
                .filter((candidate) => candidate.id !== issueId && !!parentId && !!existingParent && candidate.parentId === existingParent.parentId)
                .map((issue) => (
                  <button
                    key={issue.id}
                    onClick={() => handleSetParent(issue.id)}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50"
                    aria-label={`Select parent issue ${issue.id}: ${issue.title}`}
                  >
                    <span className="font-mono text-xs text-slate-400">
                      {issue.id}
                    </span>
                    <span className="truncate text-slate-700">
                      {issue.title}
                    </span>
                  </button>
                ))}
              {searchResults.filter((candidate) => candidate.id !== issueId && !!parentId && !!existingParent && candidate.parentId === existingParent.parentId).length === 0 && (
                <p className="px-2 py-1 text-sm text-slate-400">
                  No issues found.
                </p>
              )}
            </div>
          )}
        </div>
      ) : parentId ? (
        <div className="flex items-center gap-2">
          <Link
            to={`/issues/${parentId}`}
            className="flex items-center gap-1 font-mono text-sm text-blue-600 hover:underline"
            aria-label={`View parent issue ${parentId}`}
          >
            {parentId}
            <ExternalLink className="h-3 w-3" />
          </Link>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setEditing(true)}
          >
            Change
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-red-600"
            onClick={handleClearParent}
            disabled={updateIssue.isPending}
            aria-describedby="clear-parent-explanation"
          >
            Clear parent
          </Button>
          <p id="clear-parent-explanation" className="text-xs text-slate-500">Clearing a parent would move this issue to a different hierarchy depth, so the library will reject it. Choose a sibling parent instead.</p>
          {updateIssue.error && <p role="alert" className="text-sm text-red-600">Could not clear parent: {updateIssue.error.message}</p>}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-sm text-slate-400">none</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setEditing(true)}
          >
            Set parent
          </Button>
        </div>
      )}
    </div>
  );
}
