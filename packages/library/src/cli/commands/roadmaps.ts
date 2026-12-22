import { AgentrackError } from "../../core/errors";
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

export const roadmapsCreateAction = (options: { title: string }) =>
  run((tracker) => tracker.roadmapsCreate({ title: options.title }));
export const roadmapsListAction = () => run((tracker) => tracker.roadmapsList());
export const roadmapsViewAction = (id: string) => run((tracker) => tracker.roadmapsView(id));
export const roadmapsUpdateAction = (id: string, options: { title: string }) =>
  run((tracker) => tracker.roadmapsUpdate(id, { title: options.title }));
export const roadmapsDeleteAction = (id: string) =>
  run(async (tracker) => {
    const result = await tracker.roadmapsDelete(id);
    if (result instanceof AgentrackError) return result;
    return { result: "OK" };
  });
