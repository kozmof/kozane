import { AsyncLocalStorage } from "node:async_hooks";

interface ActiveWrite {
  readonly queue: WriteQueue;
  readonly parent: ActiveWrite | undefined;
  open: boolean;
}
/** Writes that enclose the current asynchronous call chain, across every handle. */
const activeWrites = new AsyncLocalStorage<ActiveWrite>();

/**
 * Run whole writes one at a time in request order. libsql waits for a lock synchronously, so an
 * overlapping `BEGIN IMMEDIATE` stops the process until the busy timeout expires. The write that
 * holds the lock cannot finish during that wait.
 */
export class WriteQueue {
  #last: Promise<unknown> = Promise.resolve();

  /** Whether the caller already runs inside an unfinished write on this queue. */
  get entered(): boolean {
    for (let write = activeWrites.getStore(); write; write = write.parent)
      if (write.open && write.queue === this) return true;
    return false;
  }

  run<T>(operation: () => Promise<T>): Promise<T> {
    // Waiting here for the enclosing write would never end.
    if (this.entered)
      return Promise.reject(
        new Error("A database write cannot start inside another write. Use its transaction."),
      );
    const result = this.#last.then(async () => {
      const write: ActiveWrite = { queue: this, parent: activeWrites.getStore(), open: true };
      try {
        return await activeWrites.run(write, operation);
      } finally {
        write.open = false;
      }
    });
    this.#last = result.catch(() => {});
    return result;
  }
}
