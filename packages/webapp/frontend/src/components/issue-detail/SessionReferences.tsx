import { useState, type FormEvent } from "react";
import { Link2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAddSessionReference, useRemoveSessionReference, useSessionReferences } from "@/hooks/use-sessions";

interface SessionReferencesProps {
  issueId: string;
}

/** Session URIs and external identifiers may be sensitive and are shared through Git. */
export function SessionReferences({ issueId }: SessionReferencesProps) {
  const { data: references, isLoading, error: loadError } = useSessionReferences(issueId);
  const addReference = useAddSessionReference(issueId);
  const removeReference = useRemoveSessionReference(issueId);
  const [provider, setProvider] = useState("");
  const [externalSessionId, setExternalSessionId] = useState("");
  const [uri, setUri] = useState("");
  const [description, setDescription] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      provider: provider.trim(),
      externalSessionId: externalSessionId.trim(),
      ...(uri.trim() ? { uri: uri.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
    };
    if (!input.provider || !input.externalSessionId) return;
    addReference.mutate(input, {
      onSuccess: () => {
        setProvider("");
        setExternalSessionId("");
        setUri("");
        setDescription("");
      },
    });
  }

  return (
    <section className="border-t pt-4" aria-labelledby="session-references-heading">
      <div className="mb-3 flex items-center gap-2">
        <Link2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
        <h3 id="session-references-heading" className="text-sm font-medium text-slate-700">
          Session references {references ? `(${references.length})` : ""}
        </h3>
      </div>

      <p className="mb-3 text-xs text-amber-800" role="note">
        Session URIs and external session IDs may be sensitive. They are stored with this project and shared via Git. This section does not open or fetch external URIs, and changes do not sync automatically.
      </p>

      {loadError && <p className="mb-3 text-sm text-destructive" role="alert">Could not load session references: {loadError.message}</p>}
      {addReference.error && <p className="mb-3 text-sm text-destructive" role="alert">Could not add session reference: {addReference.error.message}</p>}
      {removeReference.error && <p className="mb-3 text-sm text-destructive" role="alert">Could not remove session reference: {removeReference.error.message}</p>}

      {isLoading ? (
        <p className="py-3 text-sm text-slate-500" role="status">Loading session references…</p>
      ) : references?.length ? (
        <ul className="mb-4 space-y-2" aria-label="Session references">
          {references.map((reference) => (
            <li key={reference.id} className="flex items-start justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0 space-y-1 text-sm">
                <p className="font-medium text-slate-800">{reference.provider} <span className="font-normal text-slate-600">· {reference.externalSessionId}</span></p>
                {reference.uri && <p className="break-all text-xs text-slate-600">URI: <code>{reference.uri}</code></p>}
                {reference.description && <p className="whitespace-pre-wrap text-slate-600">{reference.description}</p>}
                <p className="text-xs text-slate-500">Added by {reference.author} · {new Date(reference.createdAt).toLocaleString()}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 text-slate-500 hover:text-red-600"
                aria-label={`Remove session reference for ${reference.provider} ${reference.externalSessionId}`}
                disabled={removeReference.isPending}
                onClick={() => removeReference.mutate(reference.id)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">Remove</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-slate-500">No session references yet.</p>
      )}

      <form className="space-y-2" onSubmit={handleSubmit} aria-label="Add session reference">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-slate-600">
            Provider <span aria-hidden="true">*</span>
            <Input required value={provider} onChange={(event) => setProvider(event.target.value)} placeholder="e.g. pi" autoComplete="off" />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-600">
            External session ID <span aria-hidden="true">*</span>
            <Input required value={externalSessionId} onChange={(event) => setExternalSessionId(event.target.value)} autoComplete="off" />
          </label>
        </div>
        <label className="block space-y-1 text-xs font-medium text-slate-600">
          URI (optional)
          <Input type="url" value={uri} onChange={(event) => setUri(event.target.value)} placeholder="https://…" autoComplete="off" />
        </label>
        <label className="block space-y-1 text-xs font-medium text-slate-600">
          Description (optional)
          <Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} />
        </label>
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={addReference.isPending || !provider.trim() || !externalSessionId.trim()}>
            <Plus className="mr-1 h-3 w-3" aria-hidden="true" />
            {addReference.isPending ? "Adding…" : "Add reference"}
          </Button>
        </div>
      </form>
    </section>
  );
}
