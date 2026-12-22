import { AgentrackError } from "../../core/errors";
import type { MilestoneCreateInput, MilestoneUpdateInput } from "../../core/roadmaps";
import { Tracker } from "../../core/tracker";
import { writeStderr, writeStdout } from "../output";

async function run(action: (tracker: Tracker) => Promise<unknown>): Promise<void> {
  try {
    const result = await action(new Tracker());
    if (result instanceof AgentrackError) {
      writeStderr({ result: result.result, message: result.message });
      process.exit(result.exitCode);
    }
    writeStdout(result);
    process.exit(0);
  } catch (error) {
    const result = error instanceof AgentrackError ? error.result : "INTERNAL_ERROR";
    const message = error instanceof Error ? error.message : "Unknown error.";
    writeStderr({ result, message });
    process.exit(error instanceof AgentrackError ? error.exitCode : 1);
  }
}
function nullable(value: string): string | null {
  return value === "null" ? null : value;
}
export function milestonesCreateAction(options: {
  title: string;
  roadmapId: string;
  description?: string;
  targetCompletionDate?: string;
  triggerIssueId?: string;
  assignee?: string;
}): Promise<void> {
  const input: MilestoneCreateInput = {
    title: options.title,
    roadmapId: options.roadmapId,
    ...(options.description !== undefined && { description: options.description }),
    ...(options.targetCompletionDate !== undefined && {
      targetCompletionDate: nullable(options.targetCompletionDate),
    }),
    ...(options.triggerIssueId !== undefined && {
      triggerIssueId: nullable(options.triggerIssueId),
    }),
    ...(options.assignee !== undefined && { assignee: nullable(options.assignee) }),
  };
  return run((tracker) => tracker.milestonesCreate(input));
}
export const milestonesListAction = (options: { roadmapId?: string }) =>
  run((tracker) =>
    tracker.milestonesList(options.roadmapId ? { roadmapId: options.roadmapId } : {}),
  );
export const milestonesViewAction = (id: string) => run((tracker) => tracker.milestonesView(id));
export function milestonesUpdateAction(
  id: string,
  options: {
    title?: string;
    description?: string;
    roadmapId?: string;
    targetCompletionDate?: string;
    triggerIssueId?: string;
    assignee?: string;
  },
): Promise<void> {
  const changes: MilestoneUpdateInput = {};
  if (options.title !== undefined) changes.title = options.title;
  if (options.description !== undefined) changes.description = options.description;
  if (options.roadmapId !== undefined) changes.roadmapId = options.roadmapId;
  if (options.targetCompletionDate !== undefined)
    changes.targetCompletionDate = nullable(options.targetCompletionDate);
  if (options.triggerIssueId !== undefined)
    changes.triggerIssueId = nullable(options.triggerIssueId);
  if (options.assignee !== undefined) changes.assignee = nullable(options.assignee);
  if (Object.keys(changes).length === 0) {
    writeStderr({
      result: "INVALID_PARAMS",
      message: "At least one milestone field must be provided.",
    });
    process.exit(10);
  }
  return run((tracker) => tracker.milestonesUpdate(id, changes));
}
export const milestonesDeleteAction = (id: string) =>
  run(async (tracker) => {
    const result = await tracker.milestonesDelete(id);
    if (result instanceof AgentrackError) return result;
    return { result: "OK" };
  });
export const milestonesRemainingWorkAction = (id: string) =>
  run((tracker) => tracker.milestonesRemainingWork(id));
