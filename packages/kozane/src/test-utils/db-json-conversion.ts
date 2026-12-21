/** Materialize conversion fixtures. Production imports use the managed host and preserve local rows. */
import { sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  runActionGroup,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createServiceContext } from "../db/database.js";
import { openDb } from "../db/client.js";
import { serviceWorkspaceFile } from "../db/service-action-host.js";
import { prepareDbJsonActionImport } from "../cli/lib/db-json/action-import.js";
import { parseDump } from "../cli/lib/db-json/parse.js";
import { chunked } from "../lib/constants.js";
import type { ImportDbJsonOptions } from "../cli/lib/db-json/import.js";

export async function importFixtureDbJson(
  url: string,
  input: unknown,
  options: ImportDbJsonOptions = {},
) {
  const prepared = prepareDbJsonActionImport(parseDump(input), options);
  const recover = async () => {
    throw Error("Conversion fixtures do not perform filesystem recovery");
  };
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const value = createServiceContext();
  const opened = await openDb(url);
  try {
    // This unbound fixture exercises format conversion, not managed capture or enrollment.
    await runActionGroup({
      db: opened.db,
      registry,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id: uuidv7(),
        kind: "system.import",
        contractVersion: 3,
        input: prepared.input,
      },
      bindings: createActionBindings({
        mode: "record",
        allocateId: uuidv7,
        now: () => Math.floor(Date.now() / 1000),
      }),
      createContext: (actions, db) => ({ actions, db, value }),
      enter: async (tx) => {
        if (serviceWorkspaceFile(opened.db))
          throw Error("Conversion fixtures require an unbound database");
        if ((await tx.values(sql`SELECT 1 FROM action_workspace_enrollment LIMIT 1`)).length)
          throw Error("Conversion fixtures require an unenrolled database");
      },
      complete: async (tx) => {
        for (const table of [...prepared.localTables].reverse())
          await tx.run(sql`DELETE FROM ${sql.identifier(table.name)}`);
        for (const table of prepared.localTables) {
          const columns = sql.join(
            table.columns.map((column) => sql.identifier(column)),
            sql`, `,
          );
          for (const batch of chunked([...table.rows], { columnsPerRow: table.columns.length })) {
            const rows = batch.map(
              (row) =>
                sql`(${sql.join(
                  table.columns.map((column) => sql`${row[column]}`),
                  sql`, `,
                )})`,
            );
            await tx.run(
              sql`INSERT INTO ${sql.identifier(table.name)} (${columns}) VALUES ${sql.join(rows, sql`, `)}`,
            );
          }
        }
      },
    });
    return { ...prepared.counts };
  } finally {
    opened.close();
  }
}
