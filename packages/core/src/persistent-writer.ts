/** Lets a write reuse state that an earlier write verified on the same connection. */
import { sql } from "drizzle-orm";
import type { Tx } from "./database.js";

/** Offered by an adapter only when it keeps one connection for consecutive writes. */
export interface PersistentWriter {
  /** Stable identity of the connection. Offer another object after replacing the connection. */
  readonly connection: object;
  /** Run a synchronous callback after this transaction commits. Never run it after a failure. */
  afterCommit(callback: () => void): void;
}
interface OwnedWriter extends PersistentWriter {
  /** The connection's mark when the transaction began. */
  readonly mark: string;
}
const writers = new WeakMap<Tx, OwnedWriter>();

/**
 * `data_version` moves when another connection commits, `total_changes()` counts every row this
 * connection writes, and `schema_version` moves on every schema change. Equal marks inside two
 * immediate transactions on one connection therefore mean equal database contents.
 */
export async function readConnectionMark(tx: Tx): Promise<string> {
  const row = (
    await tx.values(sql`SELECT (SELECT CAST(data_version AS TEXT) FROM pragma_data_version),
      CAST(total_changes() AS TEXT),
      (SELECT CAST(schema_version AS TEXT) FROM pragma_schema_version)`)
  )[0];
  const values = Array.from(row ?? []);
  if (values.length !== 3 || values.some((value) => typeof value !== "string"))
    throw new Error("The connection change mark is unreadable");
  return values.join(":");
}
/** Observe the mark before any caller statement can move it. */
export async function registerPersistentWriter(tx: Tx, writer: PersistentWriter): Promise<void> {
  const { connection } = writer;
  if (!connection || typeof connection !== "object" || typeof writer.afterCommit !== "function")
    throw new TypeError("A persistent writer requires a connection and an afterCommit hook");
  writers.set(
    tx,
    Object.freeze({
      connection,
      afterCommit: writer.afterCommit.bind(writer),
      mark: await readConnectionMark(tx),
    }),
  );
}
export function persistentWriter(tx: Tx): OwnedWriter | undefined {
  return writers.get(tx);
}
