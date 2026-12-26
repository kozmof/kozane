import { withActionService } from "../../actions/service-frame.js";
/** Finding and repairing inventories whose stored cards overlap or overflow. */
import { cardTable, glueRelTable, inventoryTable } from "../../schema.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NeedsDB } from "../../database-types.js";
import {
  cardSpan,
  planRepair,
  overlappingCards,
  type Footprint,
  type InventoryPlacement,
} from "../../inventory.js";
import { halfPlaced, inventoryColumns, isStored } from "../card.js";
import { unglueCardsInTx } from "../glue.js";
import { withTx, type DB, type Tx } from "../../database.js";
import { SPAN_TEXT, writePlacements } from "./slots.js";

/** What {@link repairInventories} changed. */
export type InventoryRepair = {
  /** Cards moved to resolve overlaps. */
  moved: InventoryPlacement[];
  /** Stored cards taken out of the glue groups they were still in. */
  unglued: string[];
  /** Cards with only one inventory column set, put back on the canvas. */
  cleared: string[];
};

/** Keep a whole inventory together while limiting ordinary reads to 2,000 cards. */
function* footprintReadGroups(inventories: { id: string; cards: number }[]) {
  let batch: string[] = [],
    cards = 0;
  for (const inventory of inventories) {
    if (inventory.cards === 0) continue;
    if (batch.length && (batch.length === 200 || cards + inventory.cards > 2000)) {
      yield batch;
      batch = [];
      cards = 0;
    }
    batch.push(inventory.id);
    cards += inventory.cards;
  }
  if (batch.length) yield batch;
}

/**
 * Repair every inventory using {@link planRepair} and remove stored cards from glue groups.
 * First put cards with only one inventory column set back on the canvas, which is where the
 * board already draws them. Return what changed.
 * After repair, {@link findInventoryConflicts} should find no conflicts.
 */
export async function repairInventories(args: { db: DB }): Promise<InventoryRepair> {
  args = { ...args };
  return withActionService<InventoryRepair>(args.db, async () => {
    return withTx(args.db, (tx) => repairInventoriesInTx({ ...args, db: tx }));
  });
}
export async function repairInventoriesInTx({ db: tx }: { db: Tx }): Promise<InventoryRepair> {
  return withActionService<InventoryRepair>(tx, async () => {
    const cleared = (
      await tx
        .update(cardTable)
        .set(inventoryColumns(null))
        .where(halfPlaced)
        .returning({ cardId: cardTable.id })
    ).map(({ cardId }) => cardId);
    const count = tx
      .select({ count: sql<number>`count(*)` })
      .from(cardTable)
      .where(eq(cardTable.inventoryId, inventoryTable.id));
    const inventories = await tx
      .select({
        id: inventoryTable.id,
        cards: sql<number>`${count}`.mapWith(Number),
      })
      .from(inventoryTable);
    const moved: InventoryPlacement[] = [];
    // Read a group at a time so footprints from earlier inventories can be released.
    // An individual inventory's repair still needs all of its cards together.
    for (const batch of footprintReadGroups(inventories)) {
      const rows = await tx
        .select({
          cardId: cardTable.id,
          inventoryId: cardTable.inventoryId,
          slot: cardTable.inventorySlot,
          text: SPAN_TEXT,
        })
        .from(cardTable)
        .where(and(inArray(cardTable.inventoryId, batch), isStored));
      const held = new Map<string, Footprint[]>();
      for (const { cardId, inventoryId, slot, text } of rows) {
        if (inventoryId === null || slot === null) continue;
        const inventory = held.get(inventoryId) ?? [];
        inventory.push({ cardId, slot, span: cardSpan(text) });
        held.set(inventoryId, inventory);
      }
      for (const inventoryId of batch) {
        const repaired = planRepair(held.get(inventoryId) ?? []);
        if (repaired.length > 0) await writePlacements(tx, inventoryId, repaired);
        moved.push(...repaired.map((p) => ({ ...p, inventoryId })));
      }
    }
    const glued = await tx
      .select({ cardId: glueRelTable.cardId })
      .from(glueRelTable)
      .innerJoin(cardTable, eq(cardTable.id, glueRelTable.cardId))
      .where(isStored);
    const stored = glued.map(({ cardId }) => cardId);
    // Ungluing can dissolve a group, which also frees partners left on the canvas. Only the
    // stored cards are reported, since those are what was wrong.
    await unglueCardsInTx({ db: tx, cardIds: stored });
    return { moved, unglued: stored, cleared };
  });
}

/** Stored cards that break an inventory rule, for `kozane doctor`. */
export type InventoryConflicts = {
  /** Cards covering a cell another card of their inventory covers. */
  overlapping: string[];
  /** Stored cards still in a glue group, which storing a card ends. */
  glued: string[];
  /** Cards with only one of `inventory_id` and `inventory_slot` set. See {@link halfPlaced}. */
  halfPlaced: string[];
};

/**
 * Find stored cards that overlap or belong to glue groups, and cards with only one inventory
 * column set, across the workspace.
 */
export async function findInventoryConflicts({ db }: NeedsDB): Promise<InventoryConflicts> {
  const half = await db.select({ cardId: cardTable.id }).from(cardTable).where(halfPlaced);
  const rows = await db
    .select({
      cardId: cardTable.id,
      inventoryId: cardTable.inventoryId,
      slot: cardTable.inventorySlot,
      text: SPAN_TEXT,
      glueId: glueRelTable.glueId,
    })
    .from(cardTable)
    .leftJoin(glueRelTable, eq(glueRelTable.cardId, cardTable.id))
    .where(isStored);
  const byInventory = new Map<string, Footprint[]>();
  for (const { cardId, inventoryId, slot, text } of rows) {
    if (inventoryId === null || slot === null) continue;
    const held = byInventory.get(inventoryId) ?? [];
    held.push({ cardId, slot, span: cardSpan(text) });
    byInventory.set(inventoryId, held);
  }
  return {
    overlapping: [...byInventory.values()].flatMap(overlappingCards),
    glued: rows.flatMap(({ cardId, glueId, slot }) =>
      glueId === null || slot === null ? [] : [cardId],
    ),
    halfPlaced: half.map(({ cardId }) => cardId),
  };
}
