import { withActionService } from "../actions/service-frame.js";
import { boundEntityId } from "../actions/allocations.js";
import { layerTable } from "../schema.js";
import { and, asc, eq, sql } from "drizzle-orm";
import type {
  ReadsNamespace,
  NeedsNamespace,
  NeedsNamespaceLayer,
  Layer,
} from "../database-types.js";
import { assertFound, assertNameWithinLimit } from "./utils.js";
export { reorderLayers } from "./internal/layer.js";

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

/**
 * Reason a reorder was refused. `stale` means the layer count changed since the caller loaded
 * it and can be resolved by reloading.
 */
export type ReorderRejection = "duplicate" | "stale" | "foreign";

export type ReorderResult = { ok: true } | { ok: false; reason: ReorderRejection };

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
