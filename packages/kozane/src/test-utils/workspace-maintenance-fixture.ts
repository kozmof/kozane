/** Shared adapter setup for production workspace maintenance checks. */
import { sql } from "drizzle-orm";
import {
  createDatabaseAdapter,
  withTx,
  withReadTx,
  type DB,
  type DatabaseHandle,
} from "../../../core/src/database.js";
import { createTestDB } from "../test-utils/db.js";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import type { Tx } from "../../../core/src/database.js";
export { exactState } from "./action-restoration-fixture.js";
export const database = async () => (await createTestDB()) as unknown as DB;
export const identity = { workspaceId: "workspace", deviceId: "device", epochId: "initial" };
export const rows = async (db: DB, query: string) =>
  (await db.values(sql.raw(query))).map((row) => Array.from(row));
export function failedCommit(db: DB, failure = Error("Commit refused")) {
  return createDatabaseAdapter(new Proxy(db, {}) as unknown as DatabaseHandle, {
    write: (operation) =>
      withTx(db, async (tx) => {
        await operation(tx as unknown as DatabaseHandle);
        throw failure;
      }),
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
  });
}
/** Inject a host fault inside the owning transaction after an actual SQL write. */
export function afterStatement(db: DB, fault: (statement: string, tx: Tx) => Promise<void>) {
  const dialect = new SQLiteAsyncDialect();
  const handle = (tx: Tx) =>
    new Proxy(tx, {
      get(target, key) {
        if (key === "run")
          return async (query: Parameters<Tx["run"]>[0]) => {
            const result = await target.run(query);
            await fault(
              typeof query === "string" ? query : dialect.sqlToQuery(query.getSQL()).sql,
              target,
            );
            return result;
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return createDatabaseAdapter(new Proxy(db, {}) as unknown as DatabaseHandle, {
    write: (operation) => withTx(db, (tx) => operation(handle(tx) as unknown as DatabaseHandle)),
    read: (operation) => withReadTx(db, (tx) => operation(tx as unknown as DatabaseHandle)),
  });
}
export async function populated() {
  const db = await database();
  await db.run(sql`INSERT INTO namespace VALUES('n','Before',0)`);
  await db.run(
    sql`INSERT INTO partition(id,namespace_id,name,is_default) VALUES('p','n','Inbox',1)`,
  );
  await db.run(sql`INSERT INTO layer(id,namespace_id,name,is_default) VALUES('l','n','Base',1)`);
  await db.run(
    sql`INSERT INTO card(id,partition_id,layer_id,content,created_at,updated_at) VALUES('c','p','l','Exact',9007199254740993,-9223372036854775808)`,
  );
  await db.run(
    sql`INSERT INTO taskspace_local VALUES('absent','retained','workspace_relative',9007199254740993)`,
  );
  return db;
}
