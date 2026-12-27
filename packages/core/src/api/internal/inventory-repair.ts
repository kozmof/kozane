/** Private inventory repair kernel. Requested writes use the system.repair action. */
import { withActionService } from "../../actions/service-frame.js";
import { cardTable, glueRelTable, inventoryTable } from "../../schema.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import { cardSpan, planRepair, type Footprint, type InventoryPlacement } from "../../inventory.js";
import { halfPlaced, inventoryColumns, isStored } from "../card.js";
import { unglueCardsInTx } from "../glue.js";
import { type Tx } from "../../database.js";
import { SPAN_TEXT, writePlacements } from "../inventory/slots.js";
import type { InventoryRepair } from "../inventory/repair.js";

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
