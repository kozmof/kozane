import { AsyncLocalStorage } from "node:async_hooks";
import { setImmediate } from "node:timers/promises";

const background = new AsyncLocalStorage<true>();

/**
 * Let waiting requests run before each statement of these transactions. libsql runs a statement
 * synchronously, and a long series of them would otherwise stop the server until it ends.
 */
export const inBackground = <T>(operation: () => Promise<T>): Promise<T> =>
  background.run(true, operation);
export async function yieldInBackground(): Promise<void> {
  if (background.getStore()) await setImmediate();
}
