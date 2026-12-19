/** Prepare a host JSON replacement while keeping local rows outside shared replay. */
import { sql } from "drizzle-orm";
import { runActionGroup } from "@kozane/core/actions";
import { createServiceContext, type DB } from "../../../db/database.js";
import { chunked } from "../../../lib/constants.js";
import { prepareCliReferenceAction, type CliActionRecording } from "../reference-action.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import { parseDump } from "./parse.js";
import type { ImportDbJsonOptions } from "./import.js";

/** Prepare before opening the destination. Each attempt requires a fresh prepared action. */
export function prepareDbJsonImportAction(options: {
  readonly input: unknown;
  readonly importOptions?: ImportDbJsonOptions;
  readonly recording?: CliActionRecording;
}) {
  const { input, importOptions, recording } = options;
  // Keep the CLI's required timestamp columns. Zero values resolve through action bindings.
  const permission = { allowAbsolutePaths: importOptions?.allowAbsolutePaths === true };
  const prepared = prepareDbJsonActionImport(parseDump(input), permission);
  const action = prepareCliReferenceAction(createServiceContext(), recording, async (tx) => {
    for (const table of [...prepared.localTables].reverse())
      await tx.run(sql`DELETE FROM main.${sql.identifier(table.name)}`);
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
          sql`INSERT INTO main.${sql.identifier(table.name)} (${columns}) VALUES ${sql.join(rows, sql`, `)}`,
        );
      }
    }
  });
  return async (db: DB) => {
    const { id, registry, schemaVersion, bindings, value, enter, leave, complete } = action;
    const group = await runActionGroup({
      db,
      registry,
      schemaVersion,
      bindings,
      invocation: { id, kind: "system.import", contractVersion: 3, input: prepared.input },
      createContext: (actions, db) => ({ actions, db, value }),
      enter: async (tx, entry) => {
        // Local replacement belongs to the unenrolled compatibility path. Check under
        // the root writer lock, including when a caller supplies trusted capture hooks.
        const schema = await tx.values(
          sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='action_workspace_enrollment'`,
        );
        if (
          schema.length &&
          (await tx.values(sql`SELECT 1 FROM action_workspace_enrollment LIMIT 1`)).length
        )
          throw Error(
            "Legacy JSON replacement is unavailable after enrollment. Use the managed import boundary.",
          );
        await enter?.(tx, entry);
      },
      leave,
      complete,
    });
    return { group, counts: prepared.counts };
  };
}
