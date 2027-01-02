/** Private record handlers for recorded structural writes and DB-level helpers. */
import { withActionService } from "../../actions/service-frame.js";
import { partitionTable } from "../../schema.js";
import { and, eq } from "drizzle-orm";
import type { NeedsTx } from "../../database-types.js";
import { assertFound } from "../utils.js";

type DeletePartitionCascading = NeedsTx & { namespaceId: string; partitionId: string };

/**
 * Delete a partition and, through the foreign-key cascade, every card still in it. Move the
 * cards off first in the same transaction, as `deletePartitionWithReassign` in `composite.ts`
 * does. The name and the transaction requirement keep this from being called as a plain
 * delete.
 */
export async function deletePartitionCascadingInTx({
  db,
  namespaceId,
  partitionId,
}: DeletePartitionCascading): Promise<void> {
  return withActionService<void>(db, async () => {
    const deleted = await db
      .delete(partitionTable)
      .where(and(eq(partitionTable.namespaceId, namespaceId), eq(partitionTable.id, partitionId)))
      .returning({ id: partitionTable.id });
    assertFound(deleted, `Partition namespaceId=${namespaceId} partitionId=${partitionId}`);
  });
}
