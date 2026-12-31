import { compareIds, type CardWithGlue, type GlueRel } from "@kozane/core";

/**
 * Local copies of the server's stacking and glue rules. The board uses them to show a change
 * before the server answers. The answer still replaces the result.
 */
type StackedCard = Pick<CardWithGlue, "id" | "layerId" | "zIndex">;

/** The value that puts a new card above every card on `layerId`. */
export function nextZIndex(cards: readonly StackedCard[], layerId: string): number {
  return cards.reduce((top, c) => (c.layerId === layerId ? Math.max(top, c.zIndex) : top), 0) + 1;
}

/**
 * Stacking values that move cards to the front or back of their own layers. Cards keep their
 * relative order. A layer where they are already at that edge is left out.
 */
export function restacked(
  cards: readonly StackedCard[],
  cardIds: Iterable<string>,
  direction: "front" | "back",
): Map<string, number> {
  const wanted = new Set(cardIds);
  const moving = new Map<string, StackedCard[]>();
  for (const card of cards) {
    if (!wanted.has(card.id)) continue;
    const group = moving.get(card.layerId);
    if (group) group.push(card);
    else moving.set(card.layerId, [card]);
  }
  const values = new Map<string, number>();
  for (const [layerId, group] of moving) {
    const layer = cards.filter((card) => card.layerId === layerId).map(({ zIndex }) => zIndex);
    const own = group.map(({ zIndex }) => zIndex);
    const front = direction === "front";
    const edge = front ? least(own) : greatest(own);
    const beyond = layer.filter((zIndex) => (front ? zIndex >= edge : zIndex <= edge));
    if (beyond.length === group.length) continue;
    const first = front ? greatest([0, ...layer]) + 1 : least([0, ...layer]) - group.length;
    group
      .sort((a, b) => a.zIndex - b.zIndex || compareIds(a.id, b.id))
      .forEach((card, index) => values.set(card.id, first + index));
  }
  return values;
}

/** Cards outside `cardIds` whose glue group keeps fewer than two members without those cards. */
export function leftoverGlueMembers(
  glueRels: readonly GlueRel[],
  cardIds: Iterable<string>,
): string[] {
  const leaving = new Set(cardIds);
  const affected = new Set(
    glueRels.filter(({ cardId }) => leaving.has(cardId)).map(({ glueId }) => glueId),
  );
  const remaining = new Map<string, string[]>();
  for (const { glueId, cardId } of glueRels) {
    if (!affected.has(glueId) || leaving.has(cardId)) continue;
    const members = remaining.get(glueId);
    if (members) members.push(cardId);
    else remaining.set(glueId, [cardId]);
  }
  return [...remaining.values()].flatMap((members) => (members.length < 2 ? members : []));
}

// Spreading a large board into Math.min or Math.max can exceed the argument limit.
function least(values: readonly number[]): number {
  return values.reduce((a, b) => Math.min(a, b));
}
function greatest(values: readonly number[]): number {
  return values.reduce((a, b) => Math.max(a, b));
}
