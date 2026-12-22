import { AgentrackError } from "../../core/errors";
import { Tracker } from "../../core/tracker";
import type { ConfigFile } from "../../types";
import { writeStderr, writeStdout } from "../output";

const CONFIG_KEYS = new Set(["nestingLevels", "levelStatuses"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidParams(message: string): never {
  writeStderr({ result: "INVALID_PARAMS", message });
  process.exit(10);
  throw new Error(message);
}

function writeAgentrackError(error: AgentrackError): never {
  writeStderr({ result: error.result, message: error.message });
  process.exit(error.exitCode);
  throw error;
}

/** Print the validated tracker configuration as machine-readable JSON. */
export async function configurationViewAction(): Promise<void> {
  try {
    const result = await new Tracker().configurationView();
    if (result instanceof AgentrackError) writeAgentrackError(result);
    writeStdout(result);
    process.exit(0);
  } catch (error) {
    if (error instanceof AgentrackError) writeAgentrackError(error);
    writeStderr({ result: "INTERNAL_ERROR", message: (error as Error).message });
    process.exit(1);
  }
}

/**
 * Apply a JSON object containing only nestingLevels and/or levelStatuses.
 * Authentication and branch settings are deliberately not writable here.
 */
export async function configurationUpdateAction(json: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json) as unknown;
  } catch {
    invalidParams("Configuration input must be valid JSON.");
  }
  if (!isPlainObject(parsed)) {
    invalidParams("Configuration input must be a JSON object.");
  }
  const keys = Object.keys(parsed);
  if (keys.length === 0 || keys.some((key) => !CONFIG_KEYS.has(key))) {
    invalidParams("Provide nestingLevels and/or levelStatuses; no other keys are accepted.");
  }

  try {
    const changes = parsed as Pick<ConfigFile, "nestingLevels" | "levelStatuses">;
    const result = await new Tracker().configurationUpdate(changes);
    if (result instanceof AgentrackError) writeAgentrackError(result);
    writeStdout(result);
    process.exit(0);
  } catch (error) {
    if (error instanceof AgentrackError) writeAgentrackError(error);
    writeStderr({ result: "INTERNAL_ERROR", message: (error as Error).message });
    process.exit(1);
  }
}
