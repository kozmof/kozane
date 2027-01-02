/** Read committed contents for the writing connection without holding the write lock. */
import { withReadTx, withTx, type DB, type ReadTx, type Tx } from "./database.js";
import { persistentWriter } from "./persistent-writer.js";

/** A commit can land during each read. Stop after a few, since a busy workspace verifies anyway. */
const ATTEMPTS = 3;

export interface WriterRead<T> {
  /** Called in a short write transaction before each attempt. Return false to stop. */
  readonly needed: (tx: Tx) => boolean | Promise<boolean>;
  /** Called in a read transaction, so that other writes can commit meanwhile. */
  readonly read: (tx: ReadTx) => Promise<T>;
  /** Called in a short write transaction whose contents equal those that were read. */
  readonly keep: (tx: Tx, value: T) => Promise<void>;
}

/**
 * Return whether `keep` ran. Nothing is read when the adapter keeps no connection.
 *
 * The writing connection's mark moves with every commit, including those of other connections. The
 * same mark before and after the read therefore proves that the snapshot between them is current.
 */
export async function readForWriter<T>(db: DB, steps: WriterRead<T>): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const before = await withTx(db, async (tx) => {
      const writer = persistentWriter(tx);
      return writer && (await steps.needed(tx)) ? writer : undefined;
    });
    if (!before) return false;
    const value = await withReadTx(db, steps.read);
    const kept = await withTx(db, async (tx) => {
      const writer = persistentWriter(tx);
      if (writer?.connection !== before.connection || writer.mark !== before.mark) return false;
      await steps.keep(tx, value);
      return true;
    });
    if (kept) return true;
  }
  return false;
}
