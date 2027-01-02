import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrateNodeDatabase as migrate } from "../db/tx.js";
import * as schema from "../db/schema.js";
import { brandDb, closeNodeDatabase, type DB } from "../db/tx.js";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { randomUUID } from "crypto";
import { onTestFinished } from "vitest";

// Only the closed, freshly migrated file is shared within this suite. Never
// snapshot a caller-supplied path or a connection already handed to a test.
let template: Promise<Buffer> | undefined;
const temporaryPath = () => join(tmpdir(), `kozane-test-${randomUUID()}.db`);
async function migrateTemplate() {
  const path = temporaryPath();
  const client = createClient({ url: `file:${path}` });
  try {
    try {
      await migrate(brandDb(drizzle(client, { schema })), { migrationsFolder: resolve("drizzle") });
    } finally {
      client.close();
    }
    return readFileSync(path);
  } finally {
    if (existsSync(path)) unlinkSync(path);
  }
}

/**
 * Allow an explicit database path for tests that inspect file signatures. Other tests use a
 * temporary path. Set `sharedConnection` when a test plants connection state, such as temporary
 * tables or pragmas, that its next transaction must see.
 */
export async function createTestDB(
  dbPath?: string,
  { sharedConnection = false } = {},
): Promise<DB> {
  const temporary = dbPath === undefined;
  dbPath ??= temporaryPath();
  if (temporary) writeFileSync(dbPath, await (template ??= migrateTemplate()), { flag: "wx" });
  const client = createClient({ url: `file:${dbPath}` });
  // Keep connections as openDb does, so tests cover the transaction path that ships.
  const source = {
    open: async () => createClient({ url: `file:${dbPath}` }),
    file: () => dbPath,
  };
  const db = brandDb(drizzle(client, { schema }), undefined, sharedConnection ? undefined : source);
  if (!temporary) {
    try {
      await migrate(db, { migrationsFolder: resolve("drizzle") });
    } catch (error) {
      closeNodeDatabase(db);
      throw error;
    }
  }
  onTestFinished(() => {
    try {
      closeNodeDatabase(db);
    } finally {
      if (existsSync(dbPath)) unlinkSync(dbPath);
    }
  });
  return db;
}

export * from "./db-common.js";
