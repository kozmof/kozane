import { withActionService } from "../actions/service-frame.js";
import { boundEntityId } from "../actions/allocations.js";
import { layerTable } from "../schema.js";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type {
  ReadsNamespace,
  NeedsNamespace,
  NeedsNamespaceLayer,
  NeedsTx,
  Layer,
} from "../database-types.js";
import { assertFound, assertNameWithinLimit } from "./utils.js";
import { withTx, type DB, type Tx } from "../database.js";

/** Choose the lowest position, using the ID to break ties. */
export async function getAllLayers({ db, namespaceId }: ReadsNamespace): Promise<Layer[]> {
  return db
    .select()
    .from(layerTable)
    .where(eq(layerTable.namespaceId, namespaceId))
    .orderBy(asc(layerTable.position), asc(layerTable.id));
}

type GetLayer = NeedsNamespaceLayer;
export async function getLayer({ db, namespaceId, layerId }: GetLayer): Promise<Layer | undefined> {
  // Check namespace ownership even though the layer ID is unique.
  return db
    .select()
    .from(layerTable)
    .where(and(eq(layerTable.namespaceId, namespaceId), eq(layerTable.id, layerId)))
    .get();
}

export async function getDefaultLayer({
  db,
  namespaceId,
}: NeedsNamespace): Promise<Layer | undefined> {
  return db
    .select()
    .from(layerTable)
    .where(and(eq(layerTable.namespaceId, namespaceId), eq(layerTable.isDefault, true)))
    .get();
}

type AddLayer = NeedsNamespace & {
  name: string;
  isDefault?: boolean;
  allocationPath?: readonly string[];
};

/** Appends the layer on top of the namespace's existing ones (position = current max + 1). */
export async function addLayer({
  db,
  namespaceId,
  name,
  isDefault = false,
  allocationPath = [],
}: AddLayer): Promise<{ id: string; position: number }> {
  const path = [...allocationPath];
  return withActionService<{ id: string; position: number }>(db, async () => {
    assertNameWithinLimit(name, "Layer name");
    // Compute the next position inside INSERT so concurrent creates cannot claim the same
    // position. `addLayer` can already run inside a transaction.
    const [row] = await db
      .insert(layerTable)
      .values({
        id: boundEntityId(db, "layer", ...path),
        namespaceId,
        name,
        isDefault,
        position: sql`(SELECT COALESCE(MAX(${layerTable.position}), -1) + 1 FROM ${layerTable} WHERE ${layerTable.namespaceId} = ${namespaceId})`,
      })
      .returning({ id: layerTable.id, position: layerTable.position });
    return { id: row.id, position: row.position };
  });
}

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
 * Reason a reorder was refused. `stale` means the layer count changed since the caller loaded
 * it and can be resolved by reloading.
 */
export type ReorderRejection = "duplicate" | "stale" | "foreign";
export type ReorderResult = { ok: true } | { ok: false; reason: ReorderRejection };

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

type UpdateLayerName = NeedsNamespaceLayer & { name: string };
export async function updateLayerName({
  db,
  namespaceId,
  layerId,
  name,
}: UpdateLayerName): Promise<void> {
  return withActionService<void>(db, async () => {
    assertNameWithinLimit(name, "Layer name");
    const updated = await db
      .update(layerTable)
      .set({ name })
      .where(and(eq(layerTable.namespaceId, namespaceId), eq(layerTable.id, layerId)))
      .returning({ id: layerTable.id });
    assertFound(updated, `Layer namespaceId=${namespaceId} layerId=${layerId}`);
  });
}
