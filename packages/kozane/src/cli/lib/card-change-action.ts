/** Resolve a card once before recording concrete position or text changes. */
import { eq } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
  type CompositionReadHandle,
  type CompositionPersistence,
} from "@kozane/core/actions";
import type { DB, Tx, ServiceContext } from "../../db/database.js";
import type { updateInTx } from "../../services/cards.js";
import { cardTable, partitionTable } from "../../db/schema.js";
import { clamp } from "../../lib/constants.js";
import { movedCoordinate } from "./card-refs.js";
import { findById, resolveShortId } from "./short-id.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

type Target = { allIds: string[]; cardId: string; namespaceId: string };
type Position = { posX: number; posY: number };
type Options = {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly card: string;
};
type Updated = Awaited<ReturnType<typeof updateInTx>>;

function protectCapture(persistence: CompositionPersistence, onFailure: () => void) {
  function protect<Args extends unknown[]>(hook: ((...args: Args) => Promise<void>) | undefined) {
    return (
      hook &&
      (async (...args: Args) => {
        try {
          await hook(...args);
        } catch (error) {
          onFailure();
          throw error;
        }
      })
    );
  }
  return {
    enter: protect(persistence.enter),
    leave: protect(persistence.leave),
    complete: protect(persistence.complete),
  };
}

function ownCard(input: unknown): string {
  if (typeof input !== "string") throw Error("Invalid card reference");
  return input;
}

async function resolveCard(db: CompositionReadHandle, requested: string): Promise<Target> {
  const index = await db
    .select({ id: cardTable.id, namespaceId: partitionTable.namespaceId })
    .from(cardTable)
    .innerJoin(partitionTable, eq(cardTable.partitionId, partitionTable.id));
  const allIds = index.map(({ id }) => id);
  const cardId = resolveShortId(requested, allIds, "Card");
  return { allIds, cardId, namespaceId: findById(index, cardId, "Card").namespaceId };
}

const readers = {
  cardTarget: defineCompositionReader({ prepare: ownCard, read: resolveCard }),
  positionTarget: defineCompositionReader({
    prepare: ownCard,
    async read(db, requested: string): Promise<Target & Position> {
      const target = await resolveCard(db, requested);
      const rows = await db
        .select({ id: cardTable.id, posX: cardTable.posX, posY: cardTable.posY })
        .from(cardTable)
        .where(eq(cardTable.id, target.cardId));
      const { posX, posY } = findById(rows, target.cardId, "Card");
      return { ...target, posX, posY };
    },
  }),
};

export async function moveCardWithActions(
  options: Options & {
    readonly x?: number | string;
    readonly y?: number | string;
  },
): Promise<Target & { readonly position: Position; readonly group: ActionGroupResult }> {
  const { db, context, card, x, y } = options;
  const requested = ownCard(card);
  if (x === undefined && y === undefined) throw Error("card move requires --x or --y.");
  for (const coordinate of [x, y])
    if (
      coordinate !== undefined &&
      typeof coordinate !== "string" &&
      (typeof coordinate !== "number" || !Number.isFinite(coordinate))
    )
      throw Error("Invalid card position");
  const runtime = prepareCliReferenceAction(context);
  let resolved: Target | undefined;
  let position: Position | undefined;
  let dispatchedError: ValidationError | undefined;
  let captureFailed = false;
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...protectCapture(persistence, () => {
        captureFailed = true;
      }),
      readers,
      operation: async (actions) => {
        const target = await actions.read("positionTarget", requested);
        resolved = {
          allIds: target.allIds,
          cardId: target.cardId,
          namespaceId: target.namespaceId,
        };
        position = {
          posX: Math.round(
            clamp(
              x === undefined ? target.posX : movedCoordinate(x, target.posX),
              0,
              runtime.value.canvasWidth,
            ),
          ),
          posY: Math.round(
            clamp(
              y === undefined ? target.posY : movedCoordinate(y, target.posY),
              0,
              runtime.value.canvasHeight,
            ),
          ),
        };
        try {
          await actions.dispatch(["move"], "cards.updatePositions", {
            args: { namespaceId: target.namespaceId },
            body: { positions: [{ cardId: target.cardId, ...position }] },
          });
        } catch (error) {
          if (error instanceof ValidationError) dispatchedError = error;
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    if (!captureFailed && dispatchedError && error === dispatchedError)
      throw Error("Card does not belong to the namespace.", { cause: error });
    throw error;
  });
  return { ...resolved!, position: position!, group };
}

export async function editCardWithActions(
  options: Options & {
    readonly content: string;
    readonly completeLocal?: (tx: Tx) => Promise<void>;
  },
): Promise<Target & { readonly updated: Updated; readonly group: ActionGroupResult }> {
  const { db, context, card, content, completeLocal } = options;
  const requested = ownCard(card);
  if (typeof content !== "string") throw Error("Invalid card content");
  const runtime = prepareCliReferenceAction(context, undefined, completeLocal);
  let resolved: Target | undefined;
  let updated: Updated | undefined;
  let dispatchedError: ValidationError | undefined;
  let captureFailed = false;
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...protectCapture(persistence, () => {
        captureFailed = true;
      }),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("cardTarget", requested);
        try {
          updated = (await actions.dispatch(["edit"], "cards.update", {
            args: { namespaceId: resolved.namespaceId, cardId: resolved.cardId },
            body: { content },
          })) as Updated;
        } catch (error) {
          if (error instanceof ValidationError) dispatchedError = error;
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    if (
      dispatchedError &&
      !captureFailed &&
      error === dispatchedError &&
      dispatchedError.message === "Inventory has no free slot there"
    )
      throw Error("The longer text does not fit anywhere in the card's inventory.", {
        cause: error,
      });
    throw error;
  });
  return { ...resolved!, updated: updated!, group };
}
