/** Resolve card and destination references before recording a layer or partition change. */
import { asc, eq } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  composeActions,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import { type DB, type ServiceContext } from "../../db/database.js";
import { cardTable, partitionTable, layerTable } from "../../db/schema.js";
import { ownCardReferences } from "./card-reference-input.js";
import { resolveLayerRef } from "./layer-ref.js";
import { findById, resolveShortId } from "./short-id.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

type Request = { operation: "layer" | "partition"; cards: string[]; target: string };
type Resolution = {
  allIds: string[];
  cardIds: string[];
  namespaceId: string;
  targetId: string;
  targetIds: string[];
  targetName: string;
};

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (
    !value ||
    !["layer", "partition"].includes(value.operation) ||
    typeof value.target !== "string"
  )
    throw Error("Invalid card assignment request");
  return {
    operation: value.operation,
    target: value.target,
    cards: ownCardReferences(value.cards),
  };
}

const readers = {
  assignmentTargets: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Resolution> {
      const index = await db
        .select({ id: cardTable.id, namespaceId: partitionTable.namespaceId })
        .from(cardTable)
        .innerJoin(partitionTable, eq(cardTable.partitionId, partitionTable.id));
      const allIds = index.map(({ id }) => id);
      const cardIds = request.cards.map((id) => resolveShortId(id, allIds, "Card"));
      const namespaceId = findById(index, cardIds[0], "Card").namespaceId;
      const targets =
        request.operation === "layer"
          ? await db
              .select({ id: layerTable.id, name: layerTable.name })
              .from(layerTable)
              .where(eq(layerTable.namespaceId, namespaceId))
              .orderBy(asc(layerTable.position), asc(layerTable.id))
          : await db
              .select({ id: partitionTable.id, name: partitionTable.name })
              .from(partitionTable)
              .where(eq(partitionTable.namespaceId, namespaceId))
              .orderBy(asc(partitionTable.id));
      const targetIds = targets.map(({ id }) => id);
      const targetId =
        request.operation === "layer"
          ? resolveLayerRef(targets, request.target)
          : resolveShortId(request.target, targetIds, "Partition");
      return {
        allIds,
        cardIds,
        namespaceId,
        targetId,
        targetIds,
        targetName: findById(targets, targetId, "Target").name,
      };
    },
  }),
};

export async function assignCardsWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly operation: Request["operation"];
  readonly cards: readonly string[];
  readonly target: string;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context } = options;
  const request = ownRequest(options);
  const runtime = prepareCliReferenceAction(context);
  let resolved: Resolution | undefined;
  let dispatchedError: ValidationError | undefined;
  let captureFailed = false;
  function protect<Args extends unknown[]>(hook: ((...args: Args) => Promise<void>) | undefined) {
    return (
      hook &&
      (async (...args: Args) => {
        try {
          await hook(...args);
        } catch (error) {
          captureFailed = true;
          throw error;
        }
      })
    );
  }
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActions({
      db,
      ...runtime,
      ...persistence,
      enter: protect(persistence.enter),
      leave: protect(persistence.leave),
      complete: protect(persistence.complete),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("assignmentTargets", request);
        try {
          if (request.operation === "layer")
            await actions.dispatch(["assign"], "cards.setLayer", {
              args: { namespaceId: resolved.namespaceId },
              body: { cardIds: resolved.cardIds, layerId: resolved.targetId },
            });
          else
            await actions.dispatch(["assign"], "cards.setPartition", {
              args: { namespaceId: resolved.namespaceId },
              body: { cardIds: resolved.cardIds, partitionId: resolved.targetId },
            });
        } catch (error) {
          if (error instanceof ValidationError) dispatchedError = error;
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    // Translate the dispatched service failure after the root rolls back its latched error.
    if (!captureFailed && dispatchedError && error === dispatchedError)
      throw Error(
        request.operation === "layer"
          ? "Card and layer do not belong to the same namespace."
          : dispatchedError.message === "Some cards do not belong to this namespace"
            ? "Cards must belong to the same namespace."
            : "Partition does not belong to the cards' namespace.",
        { cause: error },
      );
    throw error;
  });
  return { ...resolved!, group };
}
