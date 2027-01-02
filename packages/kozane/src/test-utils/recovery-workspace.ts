import { sql } from "drizzle-orm";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { createTestDB } from "./db.js";
import { createTestWorkspace } from "./workspace.js";

/** Save the prerequisite publications once, before any test can change them. */
export function recoveryWorkspace<T>(
  prefix: string,
  prepare: (root: string, db: Awaited<ReturnType<typeof createTestDB>>) => Promise<T>,
  databaseName = "db.sqlite",
) {
  let template: { directory: string; data: T } | undefined;
  afterAll(() => {
    if (template) rmSync(template.directory, { recursive: true, force: true });
  });
  return async () => {
    const root = createTestWorkspace(prefix);
    if (template) cpSync(template.directory, root, { recursive: true });
    const db = await createTestDB(join(root, databaseName));
    if (template) return { root, db, ...structuredClone(template.data) };

    const data = await prepare(root, db);
    const directory = mkdtempSync(join(tmpdir(), prefix + "template-"));
    try {
      // VACUUM includes committed WAL pages without copying an open SQLite file.
      await db.run(sql`VACUUM INTO ${join(directory, databaseName)}`);
      cpSync(join(root, ".kozane"), join(directory, ".kozane"), { recursive: true });
      template = { directory, data: structuredClone(data) };
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
    return { root, db, ...data };
  };
}
