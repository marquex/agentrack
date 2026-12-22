import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { syncApi } from "@/api/sync";

export const syncStatusQueryKey = ["sync-status"] as const;

/** Reads only locally persisted observations; it never initiates Git sync. */
export function useSyncStatus() {
  return useQuery({
    queryKey: syncStatusQueryKey,
    queryFn: () => syncApi.status(),
  });
}

export function useSyncPush() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => syncApi.push(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["issues"] });
      queryClient.invalidateQueries({ queryKey: syncStatusQueryKey });
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: syncStatusQueryKey });
    },
  });
}

export function useSyncPull() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => syncApi.pull(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["issues"] });
      queryClient.invalidateQueries({ queryKey: ["users"] });
      queryClient.invalidateQueries({ queryKey: syncStatusQueryKey });
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: syncStatusQueryKey });
    },
  });
}
