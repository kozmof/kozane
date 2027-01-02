/** A card whose save failed. It may only go back to the namespace it was written in. */
export type UnsavedCard = {
  readonly namespaceId: string;
  /** The edited card, or null for a new card. */
  readonly cardId: string | null;
  /** The text, or the reference of an image that is already uploaded. */
  readonly content: string;
  readonly partitionId: string;
  readonly kind: "text" | "image";
};

/** Failed cards that are not in the composer, oldest first. The user restores or discards them. */
export class UnsavedCards {
  #cards = $state.raw<readonly UnsavedCard[]>([]);

  add(card: UnsavedCard): void {
    this.#cards = [...this.#cards, card];
  }

  remove(card: UnsavedCard): void {
    this.#cards = this.#cards.filter((other) => other !== card);
  }

  in(namespaceId: string): UnsavedCard[] {
    return this.#cards.filter((card) => card.namespaceId === namespaceId);
  }

  outside(namespaceId: string): UnsavedCard[] {
    return this.#cards.filter((card) => card.namespaceId !== namespaceId);
  }
}

const byClient = new WeakMap<object, UnsavedCards>();

/**
 * The failed cards of one client. They outlive the composer and the board, which are removed while
 * the scope prompt is open, when the board reloads and when another page is shown.
 */
export function unsavedCardsOf(client: object): UnsavedCards {
  let cards = byClient.get(client);
  if (!cards) byClient.set(client, (cards = new UnsavedCards()));
  return cards;
}
