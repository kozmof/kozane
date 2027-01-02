/** Attach imported taskspaces to the directories recorded in the same dump. */
import { sql } from "drizzle-orm";
import type { Tx } from "../../../db/database.js";
import type { JsonObject } from "./format.js";

/** Incoming attachments that belong to an imported taskspace. Other local rows are never read. */
export function importedAttachments(
  taskspaces: readonly Readonly<JsonObject>[],
  locals: readonly Readonly<JsonObject>[],
): readonly Readonly<JsonObject>[] {
  const imported = new Set(taskspaces.map((row) => row.id));
  return locals.filter((row) => imported.has(row.taskspace_id) && typeof row.path === "string");
}

/**
 * Insert an attachment only where this device has nothing to lose. An existing local row, another
 * taskspace in the same directory and unfinished directory work all keep precedence.
 */
export async function attachImportedTaskspacesInTx(
  tx: Tx,
  rows: readonly Readonly<JsonObject>[],
): Promise<number> {
  let attached = 0;
  for (const row of rows) {
    const inserted = await tx.values(
      sql`INSERT INTO taskspace_local(taskspace_id,path,path_kind,last_seen_at)
        SELECT ${row.taskspace_id},${row.path},${row.path_kind},${row.last_seen_at}
        WHERE EXISTS(SELECT 1 FROM taskspace WHERE id=${row.taskspace_id})
        AND NOT EXISTS(SELECT 1 FROM taskspace_local
          WHERE taskspace_id=${row.taskspace_id} OR (path=${row.path} AND path_kind=${row.path_kind}))
        AND NOT EXISTS(SELECT 1 FROM local_file_operation
          WHERE taskspace_id=${row.taskspace_id} AND state='pending')
        RETURNING taskspace_id`,
    );
    attached += inserted.length;
  }
  return attached;
}
