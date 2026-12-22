import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { roadmapsApi, type MilestoneInput, type MilestoneUpdate } from "@/api/roadmaps";

const roadmapsKey = ["roadmaps"] as const;
const milestonesKey = ["milestones"] as const;

export function useRoadmaps() {
  return useQuery({ queryKey: roadmapsKey, queryFn: roadmapsApi.list });
}
export function useMilestones(roadmapId?: string) {
  return useQuery({ queryKey: [...milestonesKey, roadmapId], queryFn: () => roadmapsApi.listMilestones(roadmapId), enabled: !!roadmapId });
}
export function useRemainingWork(id?: string) {
  return useQuery({ queryKey: ["remaining-work", id], queryFn: () => roadmapsApi.remainingWork(id!), enabled: !!id });
}
function useInvalidateRoadmaps() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: roadmapsKey });
    void client.invalidateQueries({ queryKey: milestonesKey });
    void client.invalidateQueries({ queryKey: ["remaining-work"] });
  };
}
export function useCreateRoadmap() {
  const invalidate = useInvalidateRoadmaps();
  return useMutation({ mutationFn: roadmapsApi.create, onSuccess: invalidate });
}
export function useUpdateRoadmap() {
  const invalidate = useInvalidateRoadmaps();
  return useMutation({ mutationFn: ({ id, title }: { id: string; title: string }) => roadmapsApi.update(id, title), onSuccess: invalidate });
}
export function useDeleteRoadmap() {
  const invalidate = useInvalidateRoadmaps();
  return useMutation({ mutationFn: roadmapsApi.delete, onSuccess: invalidate });
}
export function useCreateMilestone() {
  const invalidate = useInvalidateRoadmaps();
  return useMutation({ mutationFn: (data: MilestoneInput) => roadmapsApi.createMilestone(data), onSuccess: invalidate });
}
export function useUpdateMilestone() {
  const invalidate = useInvalidateRoadmaps();
  return useMutation({ mutationFn: ({ id, data }: { id: string; data: MilestoneUpdate }) => roadmapsApi.updateMilestone(id, data), onSuccess: invalidate });
}
export function useDeleteMilestone() {
  const invalidate = useInvalidateRoadmaps();
  return useMutation({ mutationFn: roadmapsApi.deleteMilestone, onSuccess: invalidate });
}
