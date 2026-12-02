/** Resolve card creation references before recording a version 3 creation child. */
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, Tx, ServiceContext } from "../../db/database.js";
import { resolvePartitionId, resolveLayerId, resolveScopeId } from "./card-refs.js";
import { resolveNamespaceId } from "./namespace-selection.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

type References = { namespace?: string; partition?: string; layer?: string; scope?: string };
type Resolution = { namespaceId: string; partitionId: string; layerId: string; scopeId?: string };

function ownReferences(input: unknown): References {
  const value = input as References;
  if (!value || typeof value !== "object") throw Error("Invalid card creation references");
  const result: References = {};
  for (const key of ["namespace", "partition", "layer", "scope"] as const) {
    const reference = value[key];
    if (reference !== undefined) {
      if (typeof reference !== "string") throw Error("Invalid card creation references");
      result[key] = reference;
    }
  }
  return result;
}

const readers = {
  creationTargets: defineCompositionReader({
    prepare: ownReferences,
    async read(db, request: References): Promise<Resolution> {
      const namespaceId = await resolveNamespaceId(db, request.namespace);
      const partitionId = await resolvePartitionId(db, namespaceId, request.partition);
      const layerId = await resolveLayerId(db, namespaceId, request.layer);
      const scopeId = request.scope ? await resolveScopeId(db, request.scope) : undefined;
      return { namespaceId, partitionId, layerId, ...(scopeId === undefined ? {} : { scopeId }) };
    },
  }),
};

export async function createCardWithActions(
  options: References & {
    readonly db: DB;
    readonly context: ServiceContext;
    readonly content: string;
    readonly x?: number;
    readonly y?: number;
    readonly recording?: CliActionRecording;
    /** Trusted host-local bookkeeping before capture publication, outside recorded replay. */
    readonly completeLocal?: (tx: Tx) => Promise<void>;
  },
): Promise<Resolution & { readonly id: string; readonly group: ActionGroupResult }> {
  const { db, context, content, x = 0, y = 0, recording, completeLocal } = options;
  const references = ownReferences(options);
  if (typeof content !== "string") throw Error("Invalid card content");
  if (![x, y].every((value) => typeof value === "number" && Number.isFinite(value)))
    throw Error("Invalid card position");
  const runtime = prepareCliReferenceAction(context, recording, completeLocal);
  let resolved: Resolution | undefined, id: string | undefined;
  const group = await composeActionsV3({
    db,
    ...runtime,
    readers,
    operation: async (actions) => {
      resolved = await actions.read("creationTargets", references);
      const created = (await actions.dispatch(["create"], "cards.create", {
        args: { namespaceId: resolved.namespaceId },
        body: {
          partitionId: resolved.partitionId,
          layerId: resolved.layerId,
          ...(resolved.scopeId === undefined ? {} : { scopeId: resolved.scopeId }),
          content,
          posX: x,
          posY: y,
        },
      })) as { id: string };
      id = created.id;
    },
  });
  return { ...resolved!, id: id!, group };
}
