import type { CardWithGlue, GlueRel } from "@kozane/core";

/** Card fields the board changes before the server answers. */
const editableFields = ["content", "partitionId", "layerId", "zIndex", "glueId"] as const;
type EditableField = (typeof editableFields)[number];
type EditedCards = { cards: CardWithGlue[]; glueRels: GlueRel[] };
type FieldValue = CardWithGlue[EditableField];
type Waiting = { readonly value: FieldValue };
type Change = { from: FieldValue; to: FieldValue };
type Entry = { confirmed: FieldValue; waiting: Waiting[] };

/** One local change to one field of some cards. Settle it once, in the order edits were made. */
export type PendingEdit<F extends EditableField> = {
  /**
   * Keep the change. Pass the values the server stored when it returned them. A changed card
   * that is missing from them keeps the value it had before this change.
   */
  confirm(stored?: ReadonlyMap<string, CardWithGlue[F]>): void;
  /** Undo this change. Later changes to the same cards stay. */
  undo(): void;
};

/**
 * Local edits that wait for the server. Each card field holds the last confirmed value and the
 * edits made since. The board shows the newest waiting edit, or the confirmed value when none
 * waits. A failed edit therefore never returns a card to the value of another failed edit.
 */
export class PendingEdits {
  readonly #board: EditedCards;
  readonly #entries = new Map<string, Entry>();
  /** Results for cards that were off the board when their edit settled. */
  readonly #missed = new Map<string, Change>();

  constructor(board: EditedCards) {
    this.#board = board;
  }

  /** Forget every waiting edit when the board loads another session. */
  clear(): void {
    this.#entries.clear();
    this.#missed.clear();
  }

  /** Show new values now. Cards that are not on the board are left out. */
  begin<F extends EditableField>(
    field: F,
    values: ReadonlyMap<string, CardWithGlue[F]>,
  ): PendingEdit<F> {
    const mine = new Map<string, Waiting>();
    for (const card of this.#board.cards) {
      if (!values.has(card.id)) continue;
      const waiting = { value: values.get(card.id)! as FieldValue };
      const entry = this.#entries.get(entryKey(field, card.id));
      if (entry) entry.waiting.push(waiting);
      else
        this.#entries.set(entryKey(field, card.id), {
          confirmed: card[field],
          waiting: [waiting],
        });
      mine.set(card.id, waiting);
    }
    this.#write(field, (card) => (mine.has(card.id) ? mine.get(card.id)! : undefined));
    return {
      confirm: (stored) => {
        this.#settle(field, mine, (cardId) =>
          stored
            ? stored.has(cardId)
              ? { value: stored.get(cardId)! as FieldValue }
              : undefined
            : mine.get(cardId),
        );
        if (stored) this.record(field, new Map([...stored].filter(([id]) => !mine.has(id))));
      },
      undo: () => this.#settle(field, mine, () => undefined),
    };
  }

  /** Apply values the server stored for cards that this board did not change itself. */
  record<F extends EditableField>(field: F, stored: ReadonlyMap<string, CardWithGlue[F]>): void {
    this.#write(field, (card) => {
      if (!stored.has(card.id)) return undefined;
      const value = stored.get(card.id)! as FieldValue;
      const entry = this.#entries.get(entryKey(field, card.id));
      if (!entry) return { value };
      entry.confirmed = value;
      return undefined;
    });
  }

  /**
   * Bring cards that return to the board up to date with edits that settled while they were off
   * it, such as during a deletion that failed.
   */
  rejoin(cards: CardWithGlue[]): CardWithGlue[] {
    return cards.map((card) => {
      const missed: Partial<Record<EditableField, FieldValue>> = {};
      for (const field of editableFields) {
        const key = entryKey(field, card.id);
        const change = this.#missed.get(key);
        this.#missed.delete(key);
        if (change && card[field] === change.from) missed[field] = change.to;
      }
      return { ...card, ...missed } as CardWithGlue;
    });
  }

  #settle(
    field: EditableField,
    mine: ReadonlyMap<string, Waiting>,
    confirmed: (cardId: string) => Waiting | undefined,
  ): void {
    const changes = new Map<string, Change>();
    for (const [cardId, waiting] of mine) {
      const key = entryKey(field, cardId);
      const entry = this.#entries.get(key);
      const at = entry?.waiting.indexOf(waiting) ?? -1;
      if (!entry || at === -1) continue;
      const from = shown(entry);
      const kept = confirmed(cardId);
      if (kept) entry.confirmed = kept.value;
      entry.waiting.splice(at, 1);
      changes.set(cardId, { from, to: shown(entry) });
      if (entry.waiting.length === 0) this.#entries.delete(key);
    }
    // Leave a card alone when something other than an edit has changed it since.
    const missed = new Map(changes);
    this.#write(field, (card) => {
      const change = changes.get(card.id);
      missed.delete(card.id);
      return change && card[field] === change.from ? { value: change.to } : undefined;
    });
    for (const [cardId, change] of missed)
      if (change.from !== change.to) this.#missed.set(entryKey(field, cardId), change);
  }

  #write(field: EditableField, next: (card: CardWithGlue) => Waiting | undefined): void {
    const written = new Map<string, FieldValue>();
    const cards = this.#board.cards.map((card) => {
      const change = next(card);
      if (!change || change.value === card[field]) return card;
      written.set(card.id, change.value);
      return { ...card, [field]: change.value };
    });
    if (written.size === 0) return;
    this.#board.cards = cards;
    if (field !== "glueId") return;
    // The board also reads groups from the relations, so change both together.
    this.#board.glueRels = [
      ...this.#board.glueRels.filter(({ cardId }) => !written.has(cardId)),
      ...[...written].flatMap(([cardId, glueId]) =>
        typeof glueId === "string" ? [{ glueId, cardId }] : [],
      ),
    ];
  }
}

function entryKey(field: EditableField, cardId: string): string {
  return `${field}:${cardId}`;
}

function shown(entry: Entry): FieldValue {
  return (entry.waiting.at(-1) ?? { value: entry.confirmed }).value;
}
