/** Fresh native validation databases copied from one pristine migrated template. */
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, onTestFinished } from "vitest";
import { openDb, type OpenedDb } from "../db/client.js";
import { fileDbUrl } from "../lib/db-url.js";

export { recoveryTestTimeouts } from "./recovery-test-timeouts.js";

export function createRecoveryValidationFactory() {
  // libsql detaches a native connection on every transaction. Its prepared statements
  // keep native handles until GC, even after clients close (libsql-client-ts#350).
  // Register before the test so onTestFinished's stack closes test-owned handles first.
  let allocations = 0;
  beforeEach(() => {
    allocations = 0;
    onTestFinished(async () => {
      await globalThis.gc?.({ type: "major", execution: "async" });
    });
  });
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
    // Bundle publication can open over a hundred databases in one test. Collect
    // detached transaction handles periodically without closing any live clients.
    if (allocations > 0 && allocations % 16 === 0)
      await globalThis.gc?.({ type: "major", execution: "async" });
    allocations++;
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

/** For suites that keep validation handles until the test finishes. */
export function testValidationDatabaseFactory() {
  const open = createRecoveryValidationFactory();
  return async () => {
    const opened = await open();
    onTestFinished(opened.close);
    return opened.db;
  };
}
