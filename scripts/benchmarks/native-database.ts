import { createClient, type Client, type Transaction } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import * as schema from "../../packages/kozane/src/db/schema.js";
import { brandDb, migrateNodeDatabase } from "../../packages/kozane/src/db/tx.js";

/** Native production adapter with execute/batch statement counters. */
export async function benchmarkDatabase(observe?: (statement: string, resultRows: number) => void) {
  const root = mkdtempSync(join(tmpdir(), "kozane-operation-benchmark-"));
  const client = createClient({ url: `file:${join(root, "db.sqlite")}` });
  const counters = { statements: 0 };
  function counted<T extends Client | Transaction>(target: T): T {
    return new Proxy(target, {
      get(object, property) {
        const value: unknown = Reflect.get(object, property, object);
        if (typeof value !== "function") return value;
        if (property === "execute" || property === "batch")
          return async (...args: unknown[]) => {
            counters.statements += property === "batch" ? (args[0] as unknown[]).length : 1;
            const result = await Reflect.apply(value, object, args);
            if (observe && property === "execute") {
              const statement = args[0] as string | { sql: string };
              observe(
                typeof statement === "string" ? statement : statement.sql,
                result.rows.length,
              );
            }
            return result;
          };
        if (property === "transaction")
          return async (...args: unknown[]) => {
            const tx = (await Reflect.apply(value, object, args)) as Transaction;
            return counted(tx);
          };
        return value.bind(object);
      },
    });
  }
  try {
    const db = brandDb(drizzle(counted(client), { schema }));
    await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
    return {
      db,
      client,
      counters,
      reset() {
        counters.statements = 0;
      },
      close() {
        client.close();
        globalThis.gc?.();
        rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      },
    };
  } catch (error) {
    client.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    throw error;
  }
}
