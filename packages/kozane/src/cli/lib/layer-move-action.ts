/** Resolve CLI references through a registered reader and dispatch one version 3 reorder intent. */
import { asc, eq } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  createActionBindings,
  createServiceActionRegistryV3,
  defineCompositionReader,
  type ActionBindings,
  type ActionGroupResult,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createServiceContext, type DB, type ServiceContext } from "../../db/database.js";
import { layerTable, namespaceTable } from "../../db/schema.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveLayerRef } from "./layer-ref.js";

type Request = { layer: string; direction: "up" | "down"; namespace?: string };
type Resolution = {
  namespaceId: string;
  resolvedId: string;
  ids: string[];
  target: number;
  reordered: string[];
};

const readers = {
  layerStep: defineCompositionReader({
    prepare(input: unknown): Request {
      const value = input as Request;
      if (
        !value ||
        typeof value.layer !== "string" ||
        !["up", "down"].includes(value.direction) ||
        (value.namespace !== undefined && typeof value.namespace !== "string")
      )
        throw Error("Invalid layer move request");
      return value;
    },
    async read(db, request: Request): Promise<Resolution> {
      const namespaces = await db
        .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
        .from(namespaceTable);
      const namespaceId = pickNamespaceId(namespaces, request.namespace);
      const layers = await db
        .select({ id: layerTable.id, name: layerTable.name })
        .from(layerTable)
        .where(eq(layerTable.namespaceId, namespaceId))
        .orderBy(asc(layerTable.position), asc(layerTable.id));
      const resolvedId = resolveLayerRef(layers, request.layer);
      const ids = layers.map(({ id }) => id),
        index = ids.indexOf(resolvedId);
      const target = index + (request.direction === "up" ? 1 : -1);
      if (target < 0 || target >= ids.length)
        throw Error(`Layer is already at the ${request.direction === "up" ? "top" : "bottom"}.`);
      const reordered = [...ids];
      [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
      return { namespaceId, resolvedId, ids, target, reordered };
    },
  }),
};

export async function moveLayerWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly layer: string;
  readonly direction: string;
  readonly namespace?: string;
  /** Existing capture adapters supply all hooks. Ordinary workspaces use an in-memory group. */
  readonly recording?: {
    readonly id: string;
    readonly bindings: ActionBindings;
    readonly persistence: Required<CompositionPersistence>;
  };
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, layer, direction, namespace, recording } = options;
  if (direction !== "up" && direction !== "down")
    throw Error(`Direction must be "up" or "down", not "${direction}".`);
  const request: Request = { layer, direction, ...(namespace === undefined ? {} : { namespace }) };
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("Layer recording requires enter, leave and complete hooks");
  const suppliedId = recording?.id,
    suppliedBindings = recording?.bindings;
  const value = createServiceContext(context);
  const recover = async () => {
    throw Error("CLI layer movement does not perform filesystem recovery");
  };
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const allocate = recording ? undefined : globalThis.crypto.randomUUID.bind(globalThis.crypto);
  const id = recording ? suppliedId! : allocate!();
  const bindings = recording
    ? suppliedBindings!
    : createActionBindings({
        mode: "record",
        allocateId: allocate!,
        now: () => Math.floor(Date.now() / 1000),
      });
  let resolved: Resolution | undefined;
  const group = await composeActionsV3({
    db,
    id,
    bindings,
    registry,
    schemaVersion: migrations.at(-1)!.idx,
    value,
    readers,
    ...hooks,
    operation: async (actions) => {
      resolved = await actions.read("layerStep", request);
      try {
        await actions.dispatch(["reorder"], "layers.reorder", {
          args: { namespaceId: resolved.namespaceId },
          body: { layerIds: resolved.reordered },
        });
      } catch (error) {
        if (error instanceof ValidationError)
          throw Error("Failed to reorder layers (stale).", { cause: error });
        throw error;
      }
      return resolved;
    },
  });
  return { ...resolved!, group };
}
