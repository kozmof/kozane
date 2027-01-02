import { expect, it } from "vitest";
import { createTestDB } from "../../test-utils/db.js";
import {
  leftoverGlueMembers,
  nextZIndex,
  restacked,
} from "../../../../client/src/board/lib/card-rules.js";
import { addCard, reassignCardsStackOrder } from "./card.js";
import { getGlueRelsByNamespace, glueNamespaceCards, unglueNamespaceCards } from "./glue.js";
import { addLayer } from "./layer.js";
import { addNamespace } from "./namespace.js";
import { addPartition } from "./partition.js";
import { cardTable } from "../schema.js";

/** A small seeded generator, so a failure repeats. */
function generator(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
}

async function setup() {
  const db = await createTestDB();
  const namespaceId = await addNamespace({ db, name: "Board" });
  const base = await addLayer({ db, namespaceId, name: "Base", isDefault: true });
  const draft = await addLayer({ db, namespaceId, name: "Draft" });
  const partitionId = await addPartition({ db, namespaceId, name: "General" });
  const layerIds = [base, draft].map((layer) => (typeof layer === "string" ? layer : layer.id));
  const read = () =>
    db
      .select({ id: cardTable.id, layerId: cardTable.layerId, zIndex: cardTable.zIndex })
      .from(cardTable);
  return { db, namespaceId, partitionId, layerIds, read };
}

it("predicts the stacking values the server assigns", async () => {
  const { db, namespaceId, partitionId, layerIds, read } = await setup();
  const next = generator(7);
  for (let i = 0; i < 9; i++) {
    const layerId = layerIds[i % 2];
    const expected = nextZIndex(await read(), layerId);
    const id = await addCard({ db, partitionId, layerId, content: `Card ${i}` });
    expect((await read()).find((card) => card.id === id)?.zIndex).toBe(expected);
  }
  // Equal and negative values are where the tie and edge rules matter.
  await db.update(cardTable).set({ zIndex: 0 });
  let moved = 0;
  for (let step = 0; step < 60; step++) {
    const cards = await read();
    const cardIds = cards.filter(() => next(3) === 0).map(({ id }) => id);
    if (cardIds.length === 0) continue;
    const direction = next(2) === 0 ? "front" : "back";
    const predicted = restacked(cards, cardIds, direction);
    const result = await reassignCardsStackOrder({ db, namespaceId, cardIds, direction });
    if (!result.ok) throw new Error(result.reason);
    expect(predicted).toEqual(new Map(result.stacking.map((row) => [row.cardId, row.zIndex])));
    moved += predicted.size;
  }
  expect(moved).toBeGreaterThan(0);
});

it("predicts which cards lose their glue group", async () => {
  const { db, namespaceId, partitionId, read } = await setup();
  for (let i = 0; i < 8; i++) await addCard({ db, partitionId, content: `Card ${i}` });
  const ids = (await read()).map(({ id }) => id);
  const next = generator(11);
  let leftovers = 0;
  for (let step = 0; step < 60; step++) {
    const cardIds = ids.filter(() => next(3) === 0);
    if (cardIds.length < 2) continue;
    const leftover = leftoverGlueMembers(
      await getGlueRelsByNamespace({ db, namespaceId }),
      cardIds,
    );
    leftovers += leftover.length;
    if (next(3) === 0) {
      const result = await unglueNamespaceCards({ db, namespaceId, cardIds });
      if (!result.ok) throw new Error(result.reason);
      expect(new Set([...cardIds, ...leftover])).toEqual(new Set(result.clearedCardIds));
    } else {
      const result = await glueNamespaceCards({ db, namespaceId, cardIds });
      if (!result.ok) throw new Error(result.reason);
      expect(new Set(leftover)).toEqual(new Set(result.clearedCardIds));
    }
  }
  expect(leftovers).toBeGreaterThan(0);
});
