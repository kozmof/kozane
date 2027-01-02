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

/** Values that describe the database as it was at one mark, for each connection. */
const committed = new WeakMap<object, Map<object, { mark: string; value: unknown }>>();

/**
 * Keep a value that describes committed contents for later writes on this connection. `read` runs
 * only when the adapter keeps its connection. The value becomes available after this transaction
 * commits, and only while nothing else is written.
 */
export async function rememberCommitted<T>(
  tx: Tx,
  key: object,
  read: () => T | Promise<T>,
): Promise<void> {
  const writer = writers.get(tx);
  if (!writer) return;
  // Observe the mark first. A write during or after the read moves it, and the value is ignored.
  const mark = await readConnectionMark(tx);
  const value = await read();
  writer.afterCommit(() => {
    let values = committed.get(writer.connection);
    if (!values) committed.set(writer.connection, (values = new Map()));
    values.set(key, { mark, value });
  });
}
/** Whether this transaction began with the contents that a remembered value describes. */
export function remembersCommitted(tx: Tx, key: object): boolean {
  const writer = writers.get(tx);
  return !!writer && committed.get(writer.connection)?.get(key)?.mark === writer.mark;
}
/**
 * Remove and return the value that describes the contents when this transaction began. The
 * transaction may have written other rows since then.
 */
export function takeCommitted<T>(tx: Tx, key: object): T | undefined {
  const writer = writers.get(tx);
  if (!writer) return undefined;
  const values = committed.get(writer.connection);
  const known = values?.get(key);
  values?.delete(key);
  return known?.mark === writer.mark ? (known.value as T) : undefined;
}
/** Return a remembered value only if nothing was written since, including by this transaction. */
export async function recallCommitted<T>(tx: Tx, key: object): Promise<T | undefined> {
  const writer = writers.get(tx);
  const known = writer && committed.get(writer.connection)?.get(key);
  return known && (await readConnectionMark(tx)) === known.mark ? (known.value as T) : undefined;
}
/**
 * Keep every remembered value across a transaction that changed only `rows` rows which none of
 * them describes. Call this last, after reading those rows back. SQLite counts every row that a
 * transaction writes, so any other change gives another count and the values are discarded.
 */
export async function keepCommitted(tx: Tx, rows: number): Promise<void> {
  const writer = writers.get(tx);
  if (!writer) return;
  const values = committed.get(writer.connection);
  if (!values) return;
  const [data, changes, schema] = writer.mark.split(":");
  const mark = [data, String(BigInt(changes) + BigInt(rows)), schema].join(":");
  if ((await readConnectionMark(tx)) !== mark) return;
  writer.afterCommit(() => {
    for (const [key, known] of values)
      if (known.mark === writer.mark) values.set(key, { mark, value: known.value });
  });
}
