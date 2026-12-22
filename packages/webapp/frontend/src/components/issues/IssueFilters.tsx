import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUsers } from "@/hooks/use-users";
import { statusesAt, useConfig } from "@/hooks/use-config";
import type { IssueFilters as Filters, StatusCategory } from "@/types";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface IssueFiltersProps {
  filters: Filters;
  searchInput: string;
  onSetFilters: (partial: Filters) => void;
  onSearchChange: (value: string) => void;
  onClearFilters: () => void;
}

export function IssueFilters({ filters, searchInput, onSetFilters, onSearchChange, onClearFilters }: IssueFiltersProps) {
  const { data: users } = useUsers();
  const configQuery = useConfig();
  const { data: config } = configQuery;
  const levelStatuses = statusesAt(config, 0);
  const statuses = levelStatuses ? [...levelStatuses.pending, ...levelStatuses.ready, ...levelStatuses.closed] : [];
  const statusOptions = [{ value: "open", label: "Open" }, { value: "all", label: "All statuses" }, ...statuses.map((value) => ({ value, label: value === "in-progress" ? "In Progress" : value }))];
  const hasActiveFilters = !!filters.search || !!filters.assignee || (!!filters.status && filters.status !== "open") || !!filters.statusCategory;

  return <div className="flex flex-wrap items-center gap-3">
    <div className="relative"><label htmlFor="search-filter" className="sr-only">Search issues</label><Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><Input id="search-filter" placeholder="Search issues..." value={searchInput} onChange={(e) => onSearchChange(e.target.value)} aria-label="Search issues" className="h-8 w-56 pl-8" /></div>
    <div className="flex items-center gap-2"><label htmlFor="status-filter" className="text-sm font-medium text-slate-700">Status</label><Select id="status-filter" disabled={!config} value={filters.statusCategory ? "all" : filters.status ?? "open"} onValueChange={(value) => onSetFilters({ statusCategory: undefined, status: !value || value === "open" ? undefined : value })}><SelectTrigger className="w-40"><SelectValue>{(value: string) => statusOptions.find((option) => option.value === value)?.label ?? value}</SelectValue></SelectTrigger><SelectContent>{statusOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select></div>
    <div className="flex items-center gap-2"><label htmlFor="status-category-filter" className="text-sm font-medium text-slate-700">Category</label><Select id="status-category-filter" disabled={!config} value={filters.statusCategory ?? "all"} onValueChange={(value) => onSetFilters({ status: "all", statusCategory: value === "all" ? undefined : value as StatusCategory })}><SelectTrigger className="w-36"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All categories</SelectItem><SelectItem value="pending">Pending</SelectItem><SelectItem value="ready">Ready</SelectItem><SelectItem value="closed">Closed</SelectItem></SelectContent></Select></div>
    <div className="flex items-center gap-2"><label htmlFor="assignee-filter" className="text-sm font-medium text-slate-700">Assignee</label><Select id="assignee-filter" value={filters.assignee ?? "all"} onValueChange={(value) => onSetFilters({ assignee: !value || value === "all" ? undefined : value })}><SelectTrigger className="w-40"><SelectValue>{(value: string) => value === "all" ? "All assignees" : value}</SelectValue></SelectTrigger><SelectContent><SelectItem value="all">All assignees</SelectItem>{users?.map((user) => <SelectItem key={user.name} value={user.name}>{user.name}</SelectItem>)}</SelectContent></Select></div>
    {!config && <span role="alert" className="text-sm text-red-600">{configQuery.isError ? `Unable to load issue configuration: ${configQuery.error.message}` : "Loading issue configuration…"}</span>}
    {config && !levelStatuses && <span role="alert" className="text-sm text-red-600">No status configuration is available for level 0.</span>}
    {hasActiveFilters && <Button variant="ghost" size="sm" onClick={onClearFilters}><X className="mr-1 h-3 w-3" />Clear</Button>}
  </div>;
}
