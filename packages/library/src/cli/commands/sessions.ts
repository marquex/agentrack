import { AgentrackError } from "../../core/errors";
import type { SessionReferenceInput } from "../../core/session-references";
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
export function sessionsAddAction(
  issueId: string,
  options: { provider: string; externalSessionId: string; uri?: string; description?: string },
): Promise<void> {
  const input: SessionReferenceInput = {
    provider: options.provider,
    externalSessionId: options.externalSessionId,
    ...(options.uri !== undefined && { uri: options.uri }),
    ...(options.description !== undefined && { description: options.description }),
  };
  return run((tracker) => tracker.sessionReferencesAdd(issueId, input));
}
export const sessionsListAction = (issueId: string) =>
  run((tracker) => tracker.sessionReferencesList(issueId));
export const sessionsRemoveAction = (issueId: string, referenceId: string) =>
  run(async (tracker) => {
    const result = await tracker.sessionReferencesRemove(issueId, referenceId);
    if (result instanceof AgentrackError) return result;
    return { result: "OK" };
  });
