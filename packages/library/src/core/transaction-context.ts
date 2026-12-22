import { AsyncLocalStorage } from "node:async_hooks";
import type { TransactionContext } from "./transaction";

const storage = new AsyncLocalStorage<TransactionContext>();

export function currentTransactionContext(): TransactionContext | undefined {
  return storage.getStore();
}

export function withTransactionContext<T>(context: TransactionContext, callback: () => T): T {
  return storage.run(context, callback);
}
