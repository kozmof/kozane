import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrateNodeDatabase as migrate } from "../db/tx.js";
import * as schema from "../db/schema.js";
import { brandDb, type DB } from "../db/tx.js";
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
 * temporary path.
 */
export async function createTestDB(dbPath?: string): Promise<DB> {
  const temporary = dbPath === undefined;
  dbPath ??= temporaryPath();
  if (temporary) writeFileSync(dbPath, await (template ??= migrateTemplate()), { flag: "wx" });
  const client = createClient({ url: `file:${dbPath}` });
  const db = brandDb(drizzle(client, { schema }));
  if (!temporary) {
    try {
      await migrate(db, { migrationsFolder: resolve("drizzle") });
    } catch (error) {
      client.close();
      throw error;
    }
  }
  onTestFinished(() => {
    try {
      client.close();
    } finally {
      if (existsSync(dbPath)) unlinkSync(dbPath);
    }
  });
  return db;
}

export * from "./db-common.js";
