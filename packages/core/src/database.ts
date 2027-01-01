import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type * as schema from "./schema.js";
import { registerDatabaseHandle } from "./database-handles.js";
import { registerPersistentWriter, type PersistentWriter } from "./persistent-writer.js";

declare const databaseBrand: unique symbol;
declare const transactionBrand: unique symbol;
declare const readTransactionBrand: unique symbol;
export type DatabaseHandle = BaseSQLiteDatabase<"async", unknown, typeof schema>;
export type DB = DatabaseHandle & { readonly [databaseBrand]: true };
export type Tx = DatabaseHandle & { readonly [transactionBrand]: true };
/** Raw SQL readers are trusted and can still execute arbitrary SQL. */
export type ReadHandle = Pick<
  DatabaseHandle,
  "select" | "selectDistinct" | "query" | "all" | "get" | "values"
>;
export type ReadTx = ReadHandle & { readonly [readTransactionBrand]: true };
export type AnyDB = DB | Tx | ReadTx;

export interface MigrationBatchStatement {
  readonly sql: string;
  readonly args: readonly (string | number)[];
}
export type MigrationPreparation = (
  handle: DatabaseHandle,
) => Promise<readonly MigrationBatchStatement[]>;

/**
 * Await commit and cleanup before resolving, and rollback and cleanup before
 * rejecting. Preserve callback errors and reject failed commits. Reads require
 * one consistent snapshot. Serialize operations on shared connections.
 * Never retry callbacks automatically because they may perform external effects.
 */
export interface DatabaseAdapterHooks {
  /**
   * Pass a writer only when consecutive writes keep the same connection. Captured writes then
   * verify their retained history once per connection instead of in every transaction.
   */
  write<T>(
    operation: (handle: DatabaseHandle, writer?: PersistentWriter) => Promise<T>,
  ): Promise<T>;
  read<T>(operation: (handle: DatabaseHandle) => Promise<T>): Promise<T>;
  /** Prepare outside the batch, then atomically execute with foreign keys disabled. */
  migrate?(prepare: MigrationPreparation): Promise<void>;
}
function assertHandle(handle: DatabaseHandle): void {
  if (
    !handle ||
    ["select", "selectDistinct", "all", "get", "values"].some(
      (method) => typeof Reflect.get(handle, method) !== "function",
    ) ||
    !handle.query
  )
    throw new TypeError("Invalid database adapter handle");
}
const adapters = new WeakMap<DB, DatabaseAdapterHooks>();

/** Driver hooks own transaction start, commit and rollback. */
export function createDatabaseAdapter(handle: DatabaseHandle, hooks: DatabaseAdapterHooks): DB {
  assertHandle(handle);
  if (
    typeof hooks?.write !== "function" ||
    typeof hooks?.read !== "function" ||
    (hooks.migrate !== undefined && typeof hooks.migrate !== "function")
  )
    throw new TypeError(
      "Database adapter requires read/write hooks and an optional migration hook",
    );
  if (adapters.has(handle as DB)) throw new Error("Database handle already has an adapter");
  const db = handle as DB;
  adapters.set(db, hooks);
  registerDatabaseHandle(db);
  return db;
}
function adapter(db: DB): DatabaseAdapterHooks {
  const hooks = adapters.get(db);
  if (!hooks) throw new Error("Database handle needs createDatabaseAdapter");
  return hooks;
}
export function withTx<T>(db: DB, operation: (tx: Tx) => Promise<T>): Promise<T> {
  return adapter(db).write(async (handle, writer) => {
    assertHandle(handle);
    // Some adapters reuse the database object for their transaction connection.
    // Give the caller a distinct handle so DB-or-Tx record wrappers can reuse the
    // owning transaction without opening a nested boundary on that adapter.
    const tx = new Proxy(handle, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Tx;
    if (writer) await registerPersistentWriter(tx, writer);
    return operation(tx);
  });
}
export function withReadTx<T>(db: DB, operation: (tx: ReadTx) => Promise<T>): Promise<T> {
  return adapter(db).read((handle) => {
    assertHandle(handle);
    // Expose only reader methods. Raw SQL remains a trusted escape hatch.
    const reader = Object.freeze({
      select: handle.select.bind(handle),
      selectDistinct: handle.selectDistinct.bind(handle),
      query: handle.query,
      all: handle.all.bind(handle),
      get: handle.get.bind(handle),
      values: handle.values.bind(handle),
    });
    return operation(reader as ReadTx);
  });
}
/** Migration batches have a driver-owned boundary distinct from ordinary write transactions. */
export async function withMigration(db: DB, prepare: MigrationPreparation): Promise<void> {
  const hooks = adapter(db);
  if (!hooks.migrate) throw new Error("Database adapter does not support migration batches");
  await hooks.migrate(prepare);
}

export {
  keepCommitted,
  recallCommitted,
  rememberCommitted,
  type PersistentWriter,
} from "./persistent-writer.js";
export { createServiceContext, type ServiceContext } from "./services/context.js";

export {
  normalizeDatabaseFailure,
  databaseFailureKind,
  type DatabaseFailureKind,
  type DatabaseFailure,
  type DatabaseConstraint,
} from "./failures.js";

/**
 * Low-level operations for reference resolution and Node compatibility.
 * These do not provide configured service validation or record action history.
 * Use the actions entry for captured shared writes and caller-owned recording sessions.
 */
export * as records from "./api/index.js";

export {
  configureActionConnection,
  verifyActionConnection,
  ActionConnectionError,
  type ConnectionExecutor,
} from "./actions/connection.js";
