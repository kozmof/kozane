/** Resolve workspace references before recording a card namespace move. */
import { BATCH_MAX, ValidationError } from "@kozane/core";
import {
  composeActionsV8,
  defineCompositionReader,
  type ActionGroupResult,
  type CompositionPersistence,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import { namespaceTable } from "../../db/schema.js";
import { resolveCardGroup } from "./card-refs.js";
import { ownCardReferences } from "./card-reference-input.js";
import { resolveShortId } from "./short-id.js";
import { runHostedCliAction, prepareCliReferenceActionV8 } from "./reference-action.js";

type Request = { cards: string[]; target: string };
type Resolution = {
  cardIds: string[];
  namespaceId: string;
  targetNamespaceId: string;
  namespaceIds: string[];
};

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (!value || typeof value.target !== "string") throw Error("Invalid namespace move request");
  return { cards: ownCardReferences(value.cards), target: value.target };
}

const readers = {
  namespaceMove: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Resolution> {
      const { cardIds, namespaceId } = await resolveCardGroup(db, request.cards);
      const namespaceIds = (await db.select({ id: namespaceTable.id }).from(namespaceTable)).map(
        ({ id }) => id,
      );
      const targetNamespaceId = resolveShortId(request.target, namespaceIds, "Namespace");
      return { cardIds, namespaceId, targetNamespaceId, namespaceIds };
    },
  }),
};

export async function moveCardsWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly cards: readonly string[];
  readonly target: string;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context } = options;
  const request = ownRequest(options),
    runtime = prepareCliReferenceActionV8(context);
  let resolved: Resolution | undefined;
  let dispatchedError: ValidationError | undefined;
  let captureFailed = false;
  function protect<Args extends unknown[]>(hook: ((...args: Args) => Promise<void>) | undefined) {
    return (
      hook &&
      (async (...args: Args) => {
        try {
          await hook(...args);
        } catch (cause) {
          captureFailed = true;
          throw cause;
        }
      })
    );
  }
  const capture = (persistence: CompositionPersistence) => ({
    enter: protect(persistence.enter),
    leave: protect(persistence.leave),
    complete: protect(persistence.complete),
  });
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActionsV8({
      db,
      ...runtime,
      ...capture(persistence),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("namespaceMove", request);
        try {
          await actions.dispatch(["move"], "cards.move", {
            args: { namespaceId: resolved.namespaceId },
            body: { cardIds: resolved.cardIds, targetNamespaceId: resolved.targetNamespaceId },
          });
        } catch (error) {
          if (
            error instanceof ValidationError &&
            [
              "Some cards do not belong to this namespace",
              "Target namespace not found",
              "Target namespace must differ from source",
              "cardIds must be unique",
              `cardIds must have at most ${BATCH_MAX} items`,
            ].includes(error.message)
          )
            dispatchedError = error;
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    if (!captureFailed && dispatchedError && error === dispatchedError)
      throw Error(
        dispatchedError.message === "Target namespace not found"
          ? "Target namespace not found."
          : dispatchedError.message === "Target namespace must differ from source"
            ? dispatchedError.message
            : "Cards must belong to the same source namespace.",
        { cause: error },
      );
    throw error;
  });
  return { ...resolved!, group };
}
