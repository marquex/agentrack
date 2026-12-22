import { AgentrackError } from "../core/errors";

/**
 * Write a JSON result to stdout, routing returned public errors to stderr.
 */
export function writeStdout(data: unknown): void {
  if (data instanceof AgentrackError) {
    writeStderr({ result: data.result, message: data.message });
    process.exit(data.exitCode);
  }
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

/**
 * Write a JSON error to stderr.
 */
export function writeStderr(data: unknown): void {
  process.stderr.write(`${JSON.stringify(data, null, 2)}\n`);
}
