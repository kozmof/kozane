/** Resolve card and inventory references before recording a storage transfer. */
import { asc, eq } from "drizzle-orm";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import type { Inventory } from "../../db/api/types.js";
import type { StowResult, TakeResult } from "../../db/api/inventory.js";
import type { stowInTx } from "../../services/inventories.js";
import { BatchValidationError } from "../../services/rejection.js";
import { cardTable, partitionTable, inventoryTable } from "../../db/schema.js";
import { clamp } from "../../lib/constants.js";
import { findById, resolveShortId } from "./short-id.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

type PutRequest = { operation: "put"; inventory: string; slot?: number };
type TakeRequest = { operation: "take"; x?: number; y?: number };
type CommonOptions = {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly cards: readonly string[];
  readonly recording?: CliActionRecording;
};
type CardTargets = { allIds: string[]; cardIds: string[]; namespaceId: string };
type InventoryTarget = { inventory: Inventory; ids: string[] };
type Position = { posX: number; posY: number };
type PutOutput = CardTargets & InventoryTarget & { result: Awaited<ReturnType<typeof stowInTx>> };
type TakeOutput = CardTargets & { position?: Position };

const PUT_REFUSAL: Record<Extract<StowResult, { ok: false }>["reason"], string> = {
  "foreign-cards": "Cards must belong to the same namespace as the inventory.",
  "foreign-inventory": "Inventory does not belong to the cards' namespace.",
  "inventory-full": "Those cards do not fit from that slot.",
};
const TAKE_REFUSAL: Record<Extract<TakeResult, { ok: false }>["reason"], string> = {
  "foreign-cards": "Cards must belong to the same namespace.",
  "unstored-cards": "Only stored cards can be taken out. One of these is already on the canvas.",
};

function ownCards(input: unknown): string[] {
  if (!Array.isArray(input)) throw Error("Invalid inventory card references");
  const fields = Object.getOwnPropertyDescriptors(input as object),
    length = fields.length.value;
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > 100_000 ||
    Reflect.ownKeys(fields).length !== length + 1
  )
    throw Error("Invalid inventory card references");
  const cards: string[] = [];
  for (let index = 0; index < length; index++) {
    const field = fields[index];
    if (!field || !("value" in field) || typeof field.value !== "string")
      throw Error("Invalid inventory card references");
    cards.push(field.value);
  }
  return cards;
}

function ownRequest(options: CommonOptions & (PutRequest | TakeRequest)) {
  const cards = ownCards(options.cards);
  if (options.operation === "put") {
    const { inventory, slot } = options;
    if (
      typeof inventory !== "string" ||
      (slot !== undefined && (typeof slot !== "number" || !Number.isFinite(slot)))
    )
      throw Error("Invalid inventory put request");
    return { operation: "put" as const, cards, inventory, ...(slot === undefined ? {} : { slot }) };
  }
  if (options.operation !== "take") throw Error("Invalid inventory transfer request");
  const { x, y } = options;
  if ((x === undefined) !== (y === undefined))
    throw Error("inventory take needs both --x and --y, or neither.");
  if (x !== undefined && cards.length > 1)
    throw Error("--x and --y place one card. Take several without them.");
  if (
    [x, y].some(
      (value) => value !== undefined && (typeof value !== "number" || !Number.isFinite(value)),
    )
  )
    throw Error("Invalid inventory take position");
  return { operation: "take" as const, cards, ...(x === undefined ? {} : { x, y: y! }) };
}

const readers = {
  cardTargets: defineCompositionReader({
    prepare: ownCards,
    async read(db, requested: string[]): Promise<CardTargets> {
      const index = await db
        .select({ id: cardTable.id, namespaceId: partitionTable.namespaceId })
        .from(cardTable)
        .innerJoin(partitionTable, eq(cardTable.partitionId, partitionTable.id));
      const allIds = index.map(({ id }) => id);
      const cardIds = requested.map((id) => resolveShortId(id, allIds, "Card"));
      return { allIds, cardIds, namespaceId: findById(index, cardIds[0], "Card").namespaceId };
    },
  }),
  inventoryTarget: defineCompositionReader({
    prepare(input: unknown) {
      const value = input as { namespaceId: string; inventory: string };
      if (!value || typeof value.namespaceId !== "string" || typeof value.inventory !== "string")
        throw Error("Invalid inventory reference");
      return { namespaceId: value.namespaceId, inventory: value.inventory };
    },
    async read(db, request): Promise<InventoryTarget> {
      const inventories = await db
        .select()
        .from(inventoryTable)
        .where(eq(inventoryTable.namespaceId, request.namespaceId))
        .orderBy(asc(inventoryTable.id));
      const ids = inventories.map(({ id }) => id);
      const id = resolveShortId(request.inventory, ids, "Inventory");
      return { inventory: findById(inventories, id, "Inventory"), ids };
    },
  }),
};

export function transferInventoryWithActions(
  options: CommonOptions & PutRequest,
): Promise<PutOutput & { group: ActionGroupResult }>;
export function transferInventoryWithActions(
  options: CommonOptions & TakeRequest,
): Promise<TakeOutput & { group: ActionGroupResult }>;
export async function transferInventoryWithActions(
  options: CommonOptions & (PutRequest | TakeRequest),
) {
  const { db, context, recording } = options;
  const request = ownRequest(options);
  const runtime = prepareCliReferenceAction(context, recording);
  let output: PutOutput | TakeOutput | undefined;
  let dispatchedError: BatchValidationError | undefined;
  const group = await composeActionsV3({
    db,
    ...runtime,
    readers,
    operation: async (actions) => {
      const targets = await actions.read("cardTargets", request.cards);
      if (request.operation === "put") {
        const destination = await actions.read("inventoryTarget", {
          namespaceId: targets.namespaceId,
          inventory: request.inventory,
        });
        try {
          const result = (await actions.dispatch(["stow"], "inventories.stow", {
            args: { namespaceId: targets.namespaceId, inventoryId: destination.inventory.id },
            body: {
              cardIds: targets.cardIds,
              ...(request.slot === undefined ? {} : { slot: request.slot }),
            },
          })) as PutOutput["result"];
          output = { ...targets, ...destination, result };
        } catch (error) {
          if (error instanceof BatchValidationError) dispatchedError = error;
          throw error;
        }
      } else {
        const position =
          request.x === undefined
            ? undefined
            : {
                posX: Math.round(clamp(request.x, 0, runtime.value.canvasWidth)),
                posY: Math.round(clamp(request.y!, 0, runtime.value.canvasHeight)),
              };
        try {
          await actions.dispatch(["take"], "inventories.take", {
            args: { namespaceId: targets.namespaceId },
            body: {
              cards: targets.cardIds.map((cardId) =>
                position ? { cardId, ...position } : { cardId },
              ),
            },
          });
          output = { ...targets, ...(position ? { position } : {}) };
        } catch (error) {
          if (error instanceof BatchValidationError) dispatchedError = error;
          throw error;
        }
      }
    },
  }).catch((error: unknown) => {
    // The root rethrows its latched failure. Translate only the dispatched service error.
    if (dispatchedError && error === dispatchedError) {
      const refusals: Partial<Record<BatchValidationError["reason"], string>> =
        request.operation === "put" ? PUT_REFUSAL : TAKE_REFUSAL;
      const message = refusals[dispatchedError.reason];
      if (message) throw Error(message, { cause: error });
    }
    throw error;
  });
  return { ...output!, group };
}
