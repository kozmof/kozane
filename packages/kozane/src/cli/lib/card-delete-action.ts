/** Resolve deletion references before one shared child, with optional host-local image work. */
import { ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, Tx, ServiceContext } from "../../db/database.js";
import { resolveCardGroup } from "./card-refs.js";
import { ownCardReferences } from "./card-reference-input.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

type Resolution = { allIds: string[]; cardIds: string[]; namespaceId: string };
type DeletionScope = { readonly namespaceId: string; readonly cardIds: readonly string[] };
export type CardDeletionLocalWork = {
  readonly before: (tx: Tx, scope: DeletionScope) => Promise<void>;
  readonly complete: (tx: Tx) => Promise<void>;
};
const readers = {
  deletionTargets: defineCompositionReader({
    prepare: ownCardReferences,
    async read(db, request: string[]): Promise<Resolution> {
      const { allIds, cardIds, namespaceId } = await resolveCardGroup(db, request);
      return { allIds, cardIds, namespaceId };
    },
  }),
};

export async function deleteCardsWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly cards: readonly string[];
  /** Trusted host work stays outside the serialized child and shared replay. */
  readonly local?: CardDeletionLocalWork;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, local } = options;
  const request = ownCardReferences(options.cards),
    before = local?.before,
    complete = local?.complete;
  if (local !== undefined && (typeof before !== "function" || typeof complete !== "function"))
    throw Error("Card deletion requires before and complete local hooks");
  const runtime = prepareCliReferenceAction(context, undefined, complete);
  let resolved: Resolution | undefined, dispatchedError: ValidationError | undefined;
  let enteredRemoval = false;
  const hostErrors = new Set<unknown>();
  const host = async (operation: () => Promise<void>) => {
    try {
      await operation();
    } catch (error) {
      hostErrors.add(error);
      throw error;
    }
  };
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      enter: (tx, entry) =>
        host(async () => {
          await persistence.enter?.(tx, entry);
          if (entry.parentId === runtime.id && entry.kind === "cards.remove") {
            if (before)
              await before(
                tx,
                Object.freeze({
                  namespaceId: resolved!.namespaceId,
                  cardIds: Object.freeze([...resolved!.cardIds]),
                }),
              );
            enteredRemoval = true;
          }
        }),
      leave: (tx, id, parentId) =>
        host(async () => {
          await persistence.leave?.(tx, id, parentId);
        }),
      complete: (tx, group) =>
        host(async () => {
          await persistence.complete?.(tx, group);
        }),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("deletionTargets", request);
        try {
          await actions.dispatch(["delete"], "cards.remove", {
            args: { namespaceId: resolved.namespaceId },
            body: { cardIds: resolved.cardIds },
          });
        } catch (error) {
          if (error instanceof ValidationError) dispatchedError = error;
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    // Restore local-before failures after adapters normalize SQL-shaped errors.
    const seen = new Set<unknown>();
    let current = error;
    while (!seen.has(current)) {
      if (hostErrors.has(current)) throw current;
      seen.add(current);
      if (!(current instanceof Error) || !("cause" in current)) break;
      current = current.cause;
    }
    if (enteredRemoval && dispatchedError && error === dispatchedError && !hostErrors.has(error))
      throw Error("Cards must belong to the same namespace.", { cause: error });
    throw error;
  });
  return { ...resolved!, group };
}
