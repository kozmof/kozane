/** Fresh native validation databases copied from one pristine migrated template. */
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { afterAll } from "vitest";
import { openDb, type OpenedDb } from "../db/client.js";
import { fileDbUrl } from "../lib/db-url.js";

// Durable recovery fixtures publish and verify several files under V8 coverage.
// Setup needs more headroom than an individual assertion; passing tests do not wait.
export const recoveryTestTimeouts = Object.freeze({ testTimeout: 30_000, hookTimeout: 60_000 });

export function createRecoveryValidationFactory() {
  let root: string | undefined;
  let template: Promise<string> | undefined;
  async function prepare() {
    root = mkdtempSync(join(tmpdir(), "kozane-validation-template-"));
    const path = join(root, "empty.sqlite");
    const source = await openDb(":memory:");
    try {
      await source.db.run(sql`VACUUM INTO ${path}`);
      return path;
    } finally {
      source.close();
    }
  }
  afterAll(async () => {
    try {
      await template;
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
    }
  });
  return async (): Promise<OpenedDb> => {
    const path = await (template ??= prepare());
    const directory = mkdtempSync(join(tmpdir(), "kozane-validation-copy-"));
    try {
      const destination = join(directory, "db.sqlite");
      copyFileSync(path, destination);
      const opened = await openDb(fileDbUrl(destination));
      let closed = false;
      return {
        db: opened.db,
        close() {
          if (closed) return;
          closed = true;
          try {
            opened.close();
          } finally {
            rmSync(directory, { recursive: true, force: true });
          }
        },
      };
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  };
}
