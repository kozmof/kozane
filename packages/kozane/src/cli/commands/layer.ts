import { moveLayerWithActions } from "../lib/layer-move-action.js";
import * as service from "../../services/layers.js";
import { createServiceContext } from "../../services/context.js";
import { getUiConfigForRoot } from "../../db/internal/config.js";
import { cardTable } from "../../db/schema.js";
import { getAllLayers } from "../../db/api/layer.js";
import { resolveNamespaceId } from "../lib/namespace-selection.js";
import { shortId } from "../lib/short-id.js";
import { resolveLayerRef } from "../lib/layer-ref.js";
import { runWorkspaceCommand } from "../lib/workspace-command.js";
import { inArray } from "drizzle-orm";

type LayerOptions = { namespace?: string };

export async function layerAdd(name: string, options: LayerOptions = {}): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error("Layer name cannot be empty.");
    const namespaceId = await resolveNamespaceId(db, options.namespace);
    const { id, position } = await service.create(
      db,
      createServiceContext(getUiConfigForRoot(root)),
      namespaceId,
      { name: trimmedName },
    );
    const layerIds = (await getAllLayers({ db, namespaceId })).map((layer) => layer.id);
    console.log("Layer added.");
    console.log(`  id      : ${shortId(id, layerIds)}`);
    console.log(`  name    : ${trimmedName}`);
    console.log(`  position: ${position}`);
  });
}

export async function layerList(options: LayerOptions = {}): Promise<void> {
  await runWorkspaceCommand(async ({ db }) => {
    const namespaceId = await resolveNamespaceId(db, options.namespace);
    const layers = await getAllLayers({ db, namespaceId });
    if (layers.length === 0) {
      console.log("No layers found.");
      return;
    }
    const layerIds = layers.map((layer) => layer.id);
    const counts = new Map(layers.map((layer) => [layer.id, 0]));
    const cards = await db
      .select({ layerId: cardTable.layerId })
      .from(cardTable)
      .where(inArray(cardTable.layerId, layerIds));
    for (const card of cards) counts.set(card.layerId, (counts.get(card.layerId) ?? 0) + 1);
    for (const layer of layers) {
      const marker = layer.isDefault ? " (default)" : "";
      console.log(
        `${shortId(layer.id, layerIds)}  ${layer.position}  ${counts.get(layer.id) ?? 0}  ${layer.name}${marker}`,
      );
    }
  });
}

export async function layerRename(
  layerId: string,
  name: string,
  options: LayerOptions = {},
): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error("Layer name cannot be empty.");
    const namespaceId = await resolveNamespaceId(db, options.namespace);
    const layers = await getAllLayers({ db, namespaceId });
    const resolvedId = resolveLayerRef(layers, layerId);
    await service.rename(
      db,
      createServiceContext(getUiConfigForRoot(root)),
      namespaceId,
      resolvedId,
      { name: trimmedName },
    );
    console.log("Layer renamed.");
    console.log(
      `  id  : ${shortId(
        resolvedId,
        layers.map((layer) => layer.id),
      )}`,
    );
    console.log(`  name: ${trimmedName}`);
  });
}

export async function layerMove(
  layerId: string,
  direction: string,
  options: LayerOptions = {},
): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    if (direction !== "up" && direction !== "down") {
      throw new Error(`Direction must be "up" or "down", not "${direction}".`);
    }
    const { resolvedId, ids, target } = await moveLayerWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      layer: layerId,
      direction,
      namespace: options.namespace,
    });
    console.log(`Layer moved ${direction}.`);
    console.log(`  id      : ${shortId(resolvedId, ids)}`);
    console.log(`  position: ${target}`);
  });
}

export async function layerDelete(layerId: string, options: LayerOptions = {}): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const namespaceId = await resolveNamespaceId(db, options.namespace);
    const layers = await getAllLayers({ db, namespaceId });
    const layerIds = layers.map((layer) => layer.id);
    const resolvedId = resolveLayerRef(layers, layerId);
    await service.remove(
      db,
      createServiceContext(getUiConfigForRoot(root)),
      namespaceId,
      resolvedId,
    );
    console.log("Layer deleted.");
    console.log(`  id: ${shortId(resolvedId, layerIds)}`);
    console.log("Cards on this layer moved to the namespace's default layer.");
  });
}
