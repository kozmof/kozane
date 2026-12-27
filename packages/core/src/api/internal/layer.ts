/** Private record handlers for recorded structural writes and DB-level helpers. */
import { withActionService } from "../../actions/service-frame.js";
import { layerTable } from "../../schema.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NeedsTx } from "../../database-types.js";
import { assertFound } from "../utils.js";
import { withTx, type DB, type Tx } from "../../database.js";
import { getAllLayers, type ReorderResult } from "../layer.js";

type DeleteLayerCascading = NeedsTx & { namespaceId: string; layerId: string };

/**
 * Delete a layer and, through the foreign-key cascade, every card still on it. Move the cards
 * off first in the same transaction, as `deleteLayerWithReassign` in `composite.ts` does. The
 * name and the transaction requirement keep this from being called as a plain delete.
 */
export async function deleteLayerCascadingInTx({
  db,
  namespaceId,
  layerId,
}: DeleteLayerCascading): Promise<void> {
  return withActionService<void>(db, async () => {
    const deleted = await db
      .delete(layerTable)
      .where(and(eq(layerTable.namespaceId, namespaceId), eq(layerTable.id, layerId)))
      .returning({ id: layerTable.id });
    assertFound(deleted, `Layer namespaceId=${namespaceId} layerId=${layerId}`);
  });
}

type ReorderLayers = { db: DB; namespaceId: string; layerIds: string[] };

/**
 * Reorder layers from bottom to top. Require every namespace layer exactly once in
 * `layerIds`. Reject mismatched lists with a reason and leave the order unchanged.
 */
export async function reorderLayers(args: ReorderLayers): Promise<ReorderResult> {
  const { db, namespaceId } = args;
  const layerIds = [...args.layerIds];
  return withActionService<ReorderResult>(db, async () => {
    return withTx(db, (tx) => reorderLayersInTx({ db: tx, namespaceId, layerIds }));
  });
}

export async function reorderLayersInTx({
  db: tx,
  namespaceId,
  layerIds,
}: Omit<ReorderLayers, "db"> & { db: Tx }): Promise<ReorderResult> {
  return withActionService<ReorderResult>(tx, async () => {
    const existing = await getAllLayers({ db: tx, namespaceId });
    const requested = new Set(layerIds);
    if (requested.size !== layerIds.length) return { ok: false, reason: "duplicate" };
    if (requested.size !== existing.length) return { ok: false, reason: "stale" };
    if (!existing.every(({ id }) => requested.has(id))) return { ok: false, reason: "foreign" };

    // Reorder layers in one CASE statement. The validated list includes every layer, and ELSE
    // preserves unmatched positions.
    const whens = layerIds.map((layerId, position) => sql`WHEN ${layerId} THEN ${position}`);
    await tx
      .update(layerTable)
      .set({
        position: sql`CASE ${layerTable.id} ${sql.join(whens, sql` `)} ELSE ${layerTable.position} END`,
      })
      .where(and(eq(layerTable.namespaceId, namespaceId), inArray(layerTable.id, layerIds)));
    return { ok: true };
  });
}
