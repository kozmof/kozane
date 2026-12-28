/** Independent native validation copies for subprocess recovery checks. */
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import { join } from "node:path";
import { openDb } from "../db/client.js";
import { fileDbUrl } from "../lib/db-url.js";

/** Reuse only pristine migrated bytes. Every request opens an independent writable copy. */
export function createNativeValidationDatabaseFactory(root: string) {
  let template: Promise<string> | undefined;
  async function prepare() {
    const directory = await fs.mkdtemp(join(root, "validation-template-"));
    const path = join(directory, "empty.sqlite");
    try {
      const source = await openDb(":memory:");
      try {
        await source.db.run(sql`VACUUM INTO ${path}`);
      } finally {
        source.close();
      }
      return path;
    } catch (error) {
      await fs.rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
  return async () => {
    const pristine = await (template ??= prepare());
    const directory = await fs.mkdtemp(join(root, "validation-"));
    try {
      const path = join(directory, "db.sqlite");
      await fs.copyFile(pristine, path);
      return await openDb(fileDbUrl(path));
    } catch (error) {
      await fs.rm(directory, { recursive: true, force: true });
      throw error;
    }
  };
}
