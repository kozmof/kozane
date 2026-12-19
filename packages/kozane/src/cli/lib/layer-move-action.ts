/** Resolve CLI references through a registered reader and dispatch one version 3 reorder intent. */
import { asc, eq } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import { layerTable, namespaceTable } from "../../db/schema.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveLayerRef } from "./layer-ref.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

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
  readonly recording?: CliActionRecording;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, layer, direction, namespace, recording } = options;
  if (direction !== "up" && direction !== "down")
    throw Error(`Direction must be "up" or "down", not "${direction}".`);
  const request: Request = { layer, direction, ...(namespace === undefined ? {} : { namespace }) };
  const runtime = prepareCliReferenceAction(context, recording);
  let resolved: Resolution | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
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
    }),
  );
  return { ...resolved!, group };
}
