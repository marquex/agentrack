import { assertAuthoritativeRecordsValid } from "./authoritative-validation";
import { runTransaction, type TransactionContext } from "./transaction";
import { withTransactionContext } from "./transaction-context";
import { AgentrackError } from "./errors";

const READ_ONLY_OPERATIONS = new Set([
  "list",
  "view",
  "next",
  "eventsList",
  "commentsList",
  "blockagesList",
  "usersList",
  "mentionsList",
  "mentionsView",
  "session-reference-list",
  "configuration-view",
]);

export function runTrackerOperation<T>(
  trackerPath: string,
  operation: string,
  prepare: (context: TransactionContext) => Promise<T> | T,
): Promise<T> {
  return runTransaction(trackerPath, operation, async (context) => {
    if (!READ_ONLY_OPERATIONS.has(operation)) await assertAuthoritativeRecordsValid(context);
    const result = await withTransactionContext(context, () => prepare(context));
    // An error returned by a nested operation is still a failed transaction;
    // never commit its staged writes and then return the error as success.
    if (result instanceof AgentrackError) throw result;
    return result;
  });
}
