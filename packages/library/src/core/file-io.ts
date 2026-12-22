import { existsSync, mkdirSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { TransactionContext } from "./transaction";
import { currentTransactionContext } from "./transaction-context";

/**
 * Read and parse a JSON file.
 */
export async function readJSON<T>(filePath: string, context?: TransactionContext): Promise<T> {
  context ??= currentTransactionContext();
  const contents = context
    ? await context.read(relative(context.trackerPath, filePath))
    : await readFile(filePath);
  if (contents === undefined)
    throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: "ENOENT" });
  return JSON.parse(Buffer.from(contents).toString("utf-8")) as T;
}

/**
 * Write JSON to a file atomically using write-to-temp-then-rename.
 * Creates parent directories if they don't exist.
 */
export async function atomicWriteJSON(
  filePath: string,
  data: unknown,
  context?: TransactionContext,
): Promise<void> {
  context ??= currentTransactionContext();
  if (context) {
    context.write(relative(context.trackerPath, filePath), `${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const tmpPath = join(dir, `.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf-8");
    await rename(tmpPath, filePath);
  } catch (err) {
    // Clean up temp file if rename fails
    try {
      const { unlinkSync } = await import("node:fs");
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}
