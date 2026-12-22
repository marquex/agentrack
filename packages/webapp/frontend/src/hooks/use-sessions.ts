import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sessionsApi, type SessionReferenceInput } from "@/api/sessions";

export function useSessionReferences(issueId: string) {
  return useQuery({
    queryKey: ["sessions", issueId],
    queryFn: () => sessionsApi.list(issueId),
    enabled: Boolean(issueId),
  });
}

export function useAddSessionReference(issueId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SessionReferenceInput) => sessionsApi.add(issueId, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sessions", issueId] }),
  });
}

export function useRemoveSessionReference(issueId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (referenceId: string) => sessionsApi.remove(issueId, referenceId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sessions", issueId] }),
  });
}
