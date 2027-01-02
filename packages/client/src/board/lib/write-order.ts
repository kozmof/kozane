import type { KozaneClient } from "../../client/contract.js";

/**
 * Names of orders that several cards share. New cards and restacked cards take the next free
 * stacking value, and one glue request can change the group of a card it does not name.
 */
const STACKING = "order:stacking";
const GLUE = "order:glue";

type Keys<Api> = {
  [M in keyof Api]?: Api[M] extends (...args: infer Args) => unknown
    ? (...args: Args) => readonly string[]
    : never;
};

/** The cards each write changes. Writes that are not listed are sent at once. */
const writeKeys: {
  [R in "cards" | "glues" | "inventories" | "scopes"]: Keys<KozaneClient[R]>;
} = {
  cards: {
    create: () => [STACKING],
    update: (_namespaceId, cardId) => [cardId],
    updatePositions: (_namespaceId, { positions }) => positions.map(({ cardId }) => cardId),
    remove: (_namespaceId, { cardIds }) => cardIds,
    removeOne: (_namespaceId, cardId) => [cardId],
    move: (_namespaceId, { cardIds }) => cardIds,
    setLayer: (_namespaceId, { cardIds }) => [...cardIds, STACKING],
    setPartition: (_namespaceId, { cardIds }) => cardIds,
    setStacking: (_namespaceId, { cardIds }) => [...cardIds, STACKING],
    squash: (_namespaceId, { cardId }) => [cardId, STACKING],
  },
  glues: {
    create: (_namespaceId, { cardIds }) => [...cardIds, GLUE],
    remove: (_namespaceId, { cardIds }) => [...cardIds, GLUE],
  },
  inventories: {
    stow: (_namespaceId, _inventoryId, { cardIds }) => cardIds,
    take: (_namespaceId, { cards }) => cards.map(({ cardId }) => cardId),
  },
  scopes: {
    addMembers: (_namespaceId, _scopeId, { cardIds }) => cardIds,
    removeMembers: (_namespaceId, _scopeId, { cardIds }) => cardIds,
  },
};

/** The cards and shared orders that one write must wait for. */
export function writeKeysOf(resource: string, method: string, args: unknown[]): readonly string[] {
  if (!Object.hasOwn(writeKeys, resource)) return [];
  const methods = writeKeys[resource as keyof typeof writeKeys];
  if (!Object.hasOwn(methods, method)) return [];
  const read = Reflect.get(methods, method) as (...args: unknown[]) => readonly string[];
  return read(...args);
}

/**
 * Send writes that share a key one after another, in the order they were made. A failed write
 * does not stop the ones behind it. Writes without a common key overlap as before.
 */
export class WriteOrder {
  readonly #last = new Map<string, Promise<void>>();
  #waiting = 0;

  /** Whether some write has not been sent yet. Closing the page would lose it. */
  get waiting(): boolean {
    return this.#waiting > 0;
  }

  run<T>(keys: readonly string[], send: () => Promise<T>): Promise<T> {
    if (keys.length === 0) return send();
    const earlier = new Set(keys.flatMap((key) => this.#last.get(key) ?? []));
    const result = earlier.size === 0 ? send() : this.#sendAfter(earlier, send);
    const settled = result
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        for (const key of keys) if (this.#last.get(key) === settled) this.#last.delete(key);
      });
    for (const key of keys) this.#last.set(key, settled);
    return result;
  }

  async #sendAfter<T>(earlier: Iterable<Promise<void>>, send: () => Promise<T>): Promise<T> {
    this.#waiting++;
    await Promise.all(earlier);
    this.#waiting--;
    return send();
  }
}
