import type { CardWithGlue, GlueRel } from "@kozane/core";
import { beforeEach, expect, it } from "vitest";
import { PendingEdits } from "../../../src/board/lib/pending-edits.js";

function card(id: string, overrides: Partial<CardWithGlue> = {}): CardWithGlue {
  return {
    id,
    content: "saved",
    partitionId: "p1",
    layerId: "l1",
    posX: 0,
    posY: 0,
    zIndex: 0,
    glueId: null,
    taskspaceId: null,
    inventory: null,
    width: null,
    ...overrides,
  };
}
const only = <V>(value: V, id = "a") => new Map([[id, value]]);
let board: { cards: CardWithGlue[]; glueRels: GlueRel[] };
let edits: PendingEdits;
beforeEach(() => {
  board = { cards: [card("a"), card("b")], glueRels: [] };
  edits = new PendingEdits(board);
});
const text = () => board.cards[0].content;

it("shows an edit at once and returns to the saved value when it fails", () => {
  const untouched = board.cards[1];
  const edit = edits.begin("content", only("first"));
  expect(text()).toBe("first");
  expect(board.cards[1]).toBe(untouched);
  edit.undo();
  expect(text()).toBe("saved");
});

it("keeps a later edit when an earlier one fails", () => {
  const first = edits.begin("content", only("first"));
  const second = edits.begin("content", only("second"));
  first.undo();
  expect(text()).toBe("second");
  second.confirm();
  expect(text()).toBe("second");
});

it("returns to the saved value when every edit fails", () => {
  const first = edits.begin("content", only("first"));
  const second = edits.begin("content", only("second"));
  first.undo();
  second.undo();
  expect(text()).toBe("saved");
});

it("returns to the value an earlier edit saved when a later one fails", () => {
  const first = edits.begin("content", only("first "));
  const second = edits.begin("content", only("second"));
  first.confirm(only("first"));
  expect(text()).toBe("second");
  second.undo();
  expect(text()).toBe("first");
});

it("keeps edits with equal values apart", () => {
  const first = edits.begin("content", only("same"));
  const second = edits.begin("content", only("same"));
  first.undo();
  expect(text()).toBe("same");
  second.undo();
  expect(text()).toBe("saved");
});

it("leaves other fields of the same card alone", () => {
  const content = edits.begin("content", only("first"));
  edits.begin("partitionId", only("p2")).confirm();
  content.undo();
  expect(board.cards[0]).toMatchObject({ content: "saved", partitionId: "p2" });
});

it("prefers stored values and drops predictions the server did not make", () => {
  const edit = edits.begin(
    "zIndex",
    new Map([
      ["a", 5],
      ["b", 6],
    ]),
  );
  edit.confirm(only(7));
  expect(board.cards.map(({ zIndex }) => zIndex)).toEqual([7, 0]);
});

it("applies stored values for cards it did not change, beneath any waiting edit", () => {
  const waiting = edits.begin("zIndex", only(9, "b"));
  edits.begin("zIndex", only(5)).confirm(
    new Map([
      ["a", 5],
      ["b", 2],
    ]),
  );
  expect(board.cards.map(({ zIndex }) => zIndex)).toEqual([5, 9]);
  waiting.undo();
  expect(board.cards[1].zIndex).toBe(2);
});

it("does not overwrite a value that something else has set since", () => {
  const edit = edits.begin("partitionId", only("p2"));
  board.cards = board.cards.map((c) => ({ ...c, partitionId: "elsewhere" }));
  edit.undo();
  expect(board.cards[0].partitionId).toBe("elsewhere");
});

it("changes glue relations together with the cards", () => {
  board.cards = board.cards.map((c) => ({ ...c, glueId: "old" }));
  board.glueRels = [
    { glueId: "old", cardId: "a" },
    { glueId: "old", cardId: "b" },
  ];
  const edit = edits.begin(
    "glueId",
    new Map<string, string | null>([
      ["a", null],
      ["b", null],
    ]),
  );
  expect(board.glueRels).toEqual([]);
  edit.undo();
  expect(board.glueRels).toEqual([
    { glueId: "old", cardId: "a" },
    { glueId: "old", cardId: "b" },
  ]);
  expect(board.cards.map(({ glueId }) => glueId)).toEqual(["old", "old"]);
});

it("brings a card back with the result it missed while it was removed", () => {
  const edit = edits.begin("content", only("first"));
  const [removed, ...rest] = board.cards;
  board.cards = rest;
  edit.undo();
  expect(edits.rejoin([removed])).toEqual([card("a")]);
  // The result is used once.
  expect(edits.rejoin([removed])).toEqual([removed]);
});

it("forgets waiting edits when the board is reset", () => {
  const edit = edits.begin("content", only("first"));
  edits.clear();
  board.cards = [card("a", { content: "another board" })];
  edit.undo();
  expect(text()).toBe("another board");
});
