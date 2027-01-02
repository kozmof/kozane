/** Disposable validation inside the crash fixture, including after process death. */
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { openDb } from "../db/client.js";
import { migrateNodeDatabase } from "../db/tx.js";
import { withTx, withReadTx } from "../db/database.js";
import { createDatabaseAdapter, type DatabaseHandle } from "../../../core/src/database.js";
export async function nativeValidationDatabase(root: string) {
  const directory = await fs.mkdtemp(join(root, "validation-"));
  const opened = await openDb(`file:${join(directory, "db.sqlite")}`);
  try {
    await migrateNodeDatabase(opened.db, { migrationsFolder: resolve("drizzle") });
    const db = createDatabaseAdapter(new Proxy(opened.db, {}) as unknown as DatabaseHandle, {
      write: (work) => withTx(opened.db, (tx) => work(tx as unknown as DatabaseHandle)),
      read: (work) => withReadTx(opened.db, (tx) => work(tx as unknown as DatabaseHandle)),
    });
    return { db, close: opened.close };
  } catch (error) {
    opened.close();
    throw error;
  }
}
