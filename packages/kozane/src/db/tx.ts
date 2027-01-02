import { commitRevision, trackedClient, type CommitRevision } from "./internal/commit-revision.js";
import { KeptConnection, type ConnectionSource } from "./internal/kept-connection.js";
import { WriteQueue } from "./internal/write-queue.js";
import { yieldInBackground } from "./internal/background-work.js";
import { runNodeTransaction, type TransactionLifecycle } from "./internal/transaction.js";
import { UnavailableError } from "../services/errors.js";
import type { DatabaseHandle, PersistentWriter } from "./database.js";
import { migrate } from "drizzle-orm/libsql/migrator";
import type { Client, InStatement } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema.js";
import { createDatabaseAdapter, type DB } from "./database.js";
export { withTx, withReadTx } from "./database.js";
export type { DB, Tx, ReadTx, AnyDB } from "./database.js";

const revisions = new WeakMap<DB, CommitRevision>();
export function nodeCommitRevision(db: DB): Readonly<CommitRevision> {
  const state = revisions.get(db);
  if (!state) throw new Error("Expected Node database");
  return Object.freeze({ ...state });
}

const nodeHandles = new WeakMap<DB, LibSQLDatabase<typeof schema>>();
export function migrateNodeDatabase(db: DB, config: Parameters<typeof migrate>[1]): Promise<void> {
  const handle = nodeHandles.get(db);
  if (!handle) throw new Error("Expected a Node libsql database");
  return migrate(handle, config);
}

const closers = new WeakMap<DB, () => void>();
/** Close every connection of a handle. A running transaction keeps its connection until it ends. */
export function closeNodeDatabase(db: DB): void {
  const close = closers.get(db);
  if (!close) throw new Error("Expected Node database");
  close();
}

/**
 * Preserve libsql immediate writes and deferred snapshot reads. Give a connection source to keep
 * one connection for writes and one for read transactions.
 */
export function brandDb(
  original: LibSQLDatabase<typeof schema> & { $client: Client },
  identity?: string,
  source?: ConnectionSource,
): DB {
  const state = commitRevision(identity);
  const queue = new WriteQueue();
  const db = drizzle({ client: trackedClient(original.$client, state, queue), schema });
  const kept = source && {
    write: new KeptConnection(source),
    deferred: new KeptConnection(source),
  };
  const close = () => {
    try {
      kept?.write.close();
      kept?.deferred.close();
    } finally {
      db.$client.close();
    }
  };
  let invalid = false;
  const begin = async (mode: "write" | "deferred") => {
    // Overlapping reads and closed handles use a connection of their own.
    if (!kept?.[mode].available) return { transaction: await db.$client.transaction(mode) };
    const transaction = await kept[mode].begin(
      mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN DEFERRED",
    );
    if (mode === "deferred") return { transaction };
    const committed: (() => void)[] = [];
    // A commit without changes must not make every open board load its data again.
    const changes = async () => {
      const { rows } = await transaction.execute(
        "SELECT total_changes()||':'||(SELECT schema_version FROM pragma_schema_version) AS mark",
      );
      return rows[0].mark;
    };
    let before: unknown;
    try {
      before = await changes();
    } catch (cause) {
      await transaction.rollback().finally(() => transaction.close());
      throw cause;
    }
    const writer: PersistentWriter = {
      connection: transaction.connection,
      afterCommit: (callback) => void committed.push(callback),
    };
    return {
      writer,
      transaction: {
        ...transaction,
        commit: async () => {
          const changed = (await changes()) !== before;
          await transaction.commit();
          if (changed) state.revision++;
          for (const callback of committed) callback();
        },
      },
    };
  };
  const run = <T>(
    mode: "write" | "deferred",
    operation: (handle: DatabaseHandle, writer?: PersistentWriter) => Promise<T>,
  ) => {
    if (invalid) return Promise.reject(new UnavailableError("Database connection is unavailable"));
    return runNodeTransaction(
      async (): Promise<
        TransactionLifecycle<{ db: DatabaseHandle; writer?: PersistentWriter }>
      > => {
        const { transaction, writer } = await begin(mode);
        const client = new Proxy(db.$client, {
          get(target, prop) {
            if (prop === "execute")
              return async (statement: InStatement) => {
                await yieldInBackground();
                return transaction.execute(statement);
              };
            if (prop === "batch") return transaction.batch.bind(transaction);
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        return {
          handle: { db: drizzle({ client, schema }), writer },
          commit: () => transaction.commit(),
          rollback: () => transaction.rollback(),
          close: () => transaction.close(),
        };
      },
      (handle) => operation(handle.db, handle.writer),
      () => {
        invalid = true;
        close();
      },
    );
  };
  const branded = createDatabaseAdapter(db, {
    write: (operation) => queue.run(() => run("write", operation)),
    read: (operation) => run("deferred", operation),
    migrate: async (prepare) => {
      if (invalid) throw new UnavailableError("Database connection is unavailable");
      const statements = await prepare(db);
      await db.$client.migrate(statements.map(({ sql, args }) => ({ sql, args: [...args] })));
    },
  });
  nodeHandles.set(branded, db);
  revisions.set(branded, state);
  closers.set(branded, close);
  return branded;
}
