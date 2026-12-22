import { useEffect, useState, type FormEvent } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCreateMilestone, useCreateRoadmap, useDeleteMilestone, useDeleteRoadmap, useMilestones, useRemainingWork, useRoadmaps, useUpdateMilestone, useUpdateRoadmap } from "@/hooks/use-roadmaps";
import type { MilestoneRecord, RoadmapRecord } from "@/api/roadmaps";

function errorText(error: unknown): string | null {
  return error instanceof Error ? error.message : error ? String(error) : null;
}

export function RoadmapsPage() {
  const roadmapsQuery = useRoadmaps();
  const [selectedId, setSelectedId] = useState<string>();
  const [roadmapTitle, setRoadmapTitle] = useState("");
  const [editingRoadmapId, setEditingRoadmapId] = useState<string | null>(null);
  const [milestoneEdit, setMilestoneEdit] = useState<MilestoneRecord | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState("");
  const [triggerId, setTriggerId] = useState("");
  const [assignee, setAssignee] = useState("");
  const [error, setError] = useState<string | null>(null);

  const selected: RoadmapRecord | undefined = roadmapsQuery.data?.find((r) => r.id === selectedId) ?? roadmapsQuery.data?.[0];
  const roadmapId = selected?.id;
  const milestonesQuery = useMilestones(roadmapId);
  const createRoadmap = useCreateRoadmap();
  const updateRoadmap = useUpdateRoadmap();
  const deleteRoadmap = useDeleteRoadmap();
  const createMilestone = useCreateMilestone();
  const updateMilestone = useUpdateMilestone();
  const deleteMilestone = useDeleteMilestone();
  const [activeMilestone, setActiveMilestone] = useState<string>();
  const remainingQuery = useRemainingWork(activeMilestone);

  useEffect(() => {
    if (selected) setSelectedId(selected.id);
  }, [selected]);

  function resetMilestoneForm() {
    setMilestoneEdit(null); setTitle(""); setDescription(""); setDate(""); setTriggerId(""); setAssignee("");
  }
  function editMilestone(m: MilestoneRecord) {
    setMilestoneEdit(m); setTitle(m.title); setDescription(m.description); setDate(m.targetCompletionDate ?? ""); setTriggerId(m.triggerIssueId ?? ""); setAssignee(m.assignee ?? ""); setError(null);
  }
  async function submitRoadmap(event: FormEvent) {
    event.preventDefault(); setError(null);
    try {
      if (editingRoadmapId) await updateRoadmap.mutateAsync({ id: editingRoadmapId, title: roadmapTitle.trim() });
      else { const result = await createRoadmap.mutateAsync(roadmapTitle.trim()); setSelectedId(result.id); }
      setRoadmapTitle(""); setEditingRoadmapId(null);
    } catch (e) { setError(errorText(e)); }
  }
  async function submitMilestone(event: FormEvent) {
    event.preventDefault(); if (!roadmapId) return; setError(null);
    const data = { title: title.trim(), description, roadmapId, targetCompletionDate: date || null, triggerIssueId: triggerId.trim() || null, assignee: assignee.trim() || null };
    try {
      if (milestoneEdit) await updateMilestone.mutateAsync({ id: milestoneEdit.id, data });
      else await createMilestone.mutateAsync(data);
      resetMilestoneForm();
    } catch (e) { setError(errorText(e)); }
  }
  async function removeRoadmap() {
    if (!selected || !window.confirm(`Delete roadmap “${selected.title}”?`)) return;
    setError(null); try { await deleteRoadmap.mutateAsync(selected.id); setSelectedId(undefined); } catch (e) { setError(errorText(e)); }
  }
  async function removeMilestone(m: MilestoneRecord) {
    if (!window.confirm(`Delete milestone “${m.title}”?`)) return;
    setError(null); try { await deleteMilestone.mutateAsync(m.id); if (activeMilestone === m.id) setActiveMilestone(undefined); } catch (e) { setError(errorText(e)); }
  }

  return <AppLayout pageTitle="Roadmaps" breadcrumbs={[{ label: "Dashboard", href: "/" }, { label: "Roadmaps" }]}>
    <main className="mx-auto max-w-5xl space-y-6 p-1">
      <h1 className="text-2xl font-semibold">Roadmaps and milestones</h1>
      {error && <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
      {roadmapsQuery.isError && <div role="alert" className="rounded border border-red-300 bg-red-50 p-3">Could not load roadmaps: {errorText(roadmapsQuery.error)}</div>}
      <section aria-labelledby="roadmap-heading" className="space-y-3 rounded-lg border bg-white p-4">
        <h2 id="roadmap-heading" className="text-lg font-medium">Roadmap</h2>
        <label className="block text-sm font-medium" htmlFor="roadmap-select">Choose roadmap</label>
        <select id="roadmap-select" className="h-9 w-full max-w-xl rounded-md border bg-background px-3 text-sm" value={selected?.id ?? ""} onChange={(e) => { setSelectedId(e.target.value || undefined); setActiveMilestone(undefined); setEditingRoadmapId(null); setRoadmapTitle(""); resetMilestoneForm(); }}>
          <option value="">{roadmapsQuery.isLoading ? "Loading…" : "Select a roadmap"}</option>
          {roadmapsQuery.data?.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
        </select>
        <form onSubmit={submitRoadmap} className="flex flex-wrap gap-2">
          <label htmlFor="roadmap-title" className="sr-only">Roadmap title</label>
          <Input id="roadmap-title" required value={roadmapTitle} onChange={(e) => setRoadmapTitle(e.target.value)} placeholder="New roadmap title" className="max-w-md" />
          <Button type="submit" disabled={!roadmapTitle.trim() || createRoadmap.isPending || updateRoadmap.isPending}>{editingRoadmapId ? "Save roadmap" : "Create roadmap"}</Button>
          {selected && <><Button type="button" variant="outline" onClick={() => { setRoadmapTitle(selected.title); setEditingRoadmapId(selected.id); }}>Edit selected</Button><Button type="button" variant="destructive" onClick={() => void removeRoadmap()} disabled={deleteRoadmap.isPending}>Delete selected</Button></>}
          {editingRoadmapId && <Button type="button" variant="outline" onClick={() => { setEditingRoadmapId(null); setRoadmapTitle(""); }}>Cancel</Button>}
        </form>
      </section>

      {selected && <section aria-labelledby="milestones-heading" className="space-y-4 rounded-lg border bg-white p-4">
        <h2 id="milestones-heading" className="text-lg font-medium">Milestones in {selected.title}</h2>
        {milestonesQuery.isError && <p role="alert" className="text-sm text-red-700">Could not load milestones: {errorText(milestonesQuery.error)}</p>}
        {milestonesQuery.isLoading ? <p>Loading milestones…</p> : milestonesQuery.data?.length ? <ul className="divide-y rounded border">
          {milestonesQuery.data.map((m) => <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="min-w-0"><h3 className="font-medium">{m.title}</h3><p className="text-sm text-muted-foreground">Status: <strong>{m.status}</strong> · {m.targetCompletionDate ? `Target ${m.targetCompletionDate}` : "No target date"} · {m.triggerIssueId ? `Trigger ${m.triggerIssueId}` : "No trigger issue"}</p>{m.description && <p className="mt-1 whitespace-pre-wrap text-sm">{m.description}</p>}</div>
            <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => setActiveMilestone(activeMilestone === m.id ? undefined : m.id)} aria-pressed={activeMilestone === m.id}>Remaining work</Button><Button size="sm" variant="outline" onClick={() => editMilestone(m)}>Edit</Button><Button size="sm" variant="destructive" onClick={() => void removeMilestone(m)}>Delete</Button></div>
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">No milestones yet.</p>}

        <form onSubmit={submitMilestone} className="space-y-3 border-t pt-4">
          <h3 className="font-medium">{milestoneEdit ? `Edit milestone: ${milestoneEdit.title}` : "Create milestone"}</h3>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-sm">Title<Input required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="space-y-1 text-sm">Target completion date (optional)<Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="space-y-1 text-sm">Trigger issue ID (optional)<Input value={triggerId} onChange={(e) => setTriggerId(e.target.value)} placeholder="10-character issue ID" /></label>
            <label className="space-y-1 text-sm">Assignee (optional)<Input value={assignee} onChange={(e) => setAssignee(e.target.value)} /></label>
          </div>
          <label className="block space-y-1 text-sm">Description<Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} /></label>
          <div className="flex gap-2"><Button type="submit" disabled={!title.trim() || createMilestone.isPending || updateMilestone.isPending}>{milestoneEdit ? "Save milestone" : "Create milestone"}</Button>{milestoneEdit && <Button type="button" variant="outline" onClick={resetMilestoneForm}>Cancel edit</Button>}</div>
        </form>
      </section>}

      {activeMilestone && <section aria-labelledby="remaining-heading" className="space-y-3 rounded-lg border bg-white p-4">
        <h2 id="remaining-heading" className="text-lg font-medium">Remaining work</h2>
        {remainingQuery.isLoading && <p>Loading work graph…</p>}
        {remainingQuery.isError && <p role="alert" className="text-sm text-red-700">Could not load remaining work: {errorText(remainingQuery.error)}</p>}
        {remainingQuery.data && <>
          {remainingQuery.data.graph.reason === "NO_TRIGGER" ? <p>This milestone has no trigger issue; there is no remaining-work graph to show.</p> : <>
            <p>{remainingQuery.data.graph.nonClosedIssues.length} open and {remainingQuery.data.graph.closedIssues.length} closed issue(s) in the blocker graph.</p>
            <ul className="list-disc space-y-1 pl-5">{remainingQuery.data.graph.issues.map((issue) => <li key={issue.id}><span className="font-medium">{issue.title}</span> <code className="text-xs">{issue.id}</code> — {issue.status}{issue.id === remainingQuery.data.graph.triggerIssueId ? " (trigger)" : ""}</li>)}</ul>
            <h3 className="font-medium">Blocker relationships</h3>
            {remainingQuery.data.graph.edges.length ? <ul className="list-disc space-y-1 pl-5">{remainingQuery.data.graph.edges.map((edge, i) => <li key={`${edge.blockedId}-${edge.blockerId}-${i}`}><code>{edge.blockerId}</code> blocks <code>{edge.blockedId}</code> ({edge.resolution})</li>)}</ul> : <p>No blockers are recorded for these issues.</p>}
          </>}
        </>}
      </section>}
    </main>
  </AppLayout>;
}
