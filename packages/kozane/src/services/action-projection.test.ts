import { expect, it } from "vitest";
import {
  createRowProjection,
  type ProjectionEffect,
  type ProjectionRow,
} from "../../../core/src/actions/projection.js";
import { parseTaggedRow, type TaggedRow } from "../../../core/src/actions/row-codec.js";

const schema = [{ name: "card", columns: ["id", "value"], primaryKey: ["id"] }];
const key: TaggedRow = { id: ["text", "a"] };
const image = (value: string): TaggedRow => ({ ...key, value: ["integer", value] });
const initial: ProjectionRow[] = [{ table: "card", row: image("0") }];
const update = (ord: number, before: string, after: string): ProjectionEffect => ({
  ord,
  table: "card",
  key,
  op: "U",
  before: image(before),
  after: image(after),
});

it("reconstructs in selected materialization order and retains earlier projections", () => {
  const baseline = createRowProjection(schema, initial);
  const remote = baseline.apply([update(0, "0", "2")]);
  const rebased = remote.apply([update(0, "2", "1")]);
  expect(baseline.rows("card")).toEqual([image("0")]);
  expect(remote.rows("card")).toEqual([image("2")]);
  expect(rebased.rows("card")).toEqual([image("1")]);
  expect(() => remote.apply([update(0, "0", "1")])).toThrow("Before image mismatch");
  expect(remote.rows("card")).toEqual([image("2")]);
});

it("discards a partial group on a corrupt before image", () => {
  const baseline = createRowProjection(schema, initial);
  expect(() => baseline.apply([update(0, "0", "1"), update(1, "7", "2")])).toThrow(
    "Before image mismatch",
  );
  expect(baseline.rows("card")).toEqual([image("0")]);
});

it("keeps shared untouched tables independent across later branches and failed groups", () => {
  const tables = [...schema, { ...schema[0], name: "other" }];
  const baseline = createRowProjection(tables, [...initial, { table: "other", row: image("0") }]);
  const first = baseline.apply([update(0, "0", "1")]);
  const branch = first.apply([{ ...update(0, "0", "2"), table: "other" }]);
  const sibling = first.apply([{ ...update(0, "0", "3"), table: "other" }]);
  expect(branch.rows("other")).toEqual([image("2")]);
  expect(sibling.rows("other")).toEqual([image("3")]);
  expect(first.rows("other")).toEqual([image("0")]);
  expect(baseline.rows("card")).toEqual([image("0")]);
  expect(() =>
    first.apply([{ ...update(0, "0", "4"), table: "other" }, update(1, "9", "5")]),
  ).toThrow("Before image mismatch");
  expect(first.rows("other")).toEqual([image("0")]);
  expect(branch.rows("other")).toEqual([image("2")]);
  expect(first.apply([]).rows("other")).toEqual([image("0")]);
});

it.each([
  { effects: [{ ...update(0, "0", "1"), ord: -1 }] },
  { effects: [{ ...update(0, "0", "1"), ord: 0.5 }] },
  { effects: [update(0, "0", "1"), update(0, "1", "2")] },
  { effects: [update(1, "0", "1"), update(0, "1", "2")] },
])("refuses invalid or repeated effect order", ({ effects }) => {
  expect(() => createRowProjection(schema, initial).apply(effects)).toThrow("ordinals");
});

it.each([
  { ...update(0, "0", "1"), key: {} },
  { ...update(0, "0", "1"), after: { id: ["text", "different"], value: ["integer", "1"] } },
  { ...update(0, "0", "1"), after: { id: ["text", "a"] } },
  { ...update(0, "0", "1"), op: "D", after: image("1") },
  { ...update(0, "0", "1"), op: "I", before: null },
  { ...update(0, "0", "1"), after: null },
  { ...update(0, "0", "1"), op: "unknown" },
  { ...update(0, "0", "1"), table: "unknown" },
] as ProjectionEffect[])("refuses malformed effects and primary-key changes %s", (effect) => {
  expect(() => createRowProjection(schema, initial).apply([effect])).toThrow();
});

it("preserves complete composite keys and historical zeros without normalization", () => {
  const definition = [
    {
      name: "relation",
      columns: ["scope_id", "card_id", "timestamp"],
      primaryKey: ["scope_id", "card_id"],
    },
  ];
  const row: TaggedRow = {
    scope_id: ["text", "s"],
    card_id: ["text", "c"],
    timestamp: ["integer", "0"],
  };
  const baseline = createRowProjection(definition, [{ table: "relation", row }]);
  expect(baseline.rows("relation")).toEqual([row]);
  expect(() =>
    baseline.apply([
      {
        ord: 0,
        table: "relation",
        key: { scope_id: ["text", "s"] },
        op: "D",
        before: row,
        after: null,
      },
    ]),
  ).toThrow("Incomplete effect key");
  const removed = baseline.apply([
    {
      ord: 0,
      table: "relation",
      key: { scope_id: ["text", "s"], card_id: ["text", "c"] },
      op: "D",
      before: row,
      after: null,
    },
  ]);
  expect(removed.rows("relation")).toEqual([]);
  expect(baseline.rows("relation")).toEqual([row]);
});

it("copies baseline rows and rejects unsupported schemas and duplicate keys", () => {
  const source = [{ table: "card", row: image("0") }];
  const baseline = createRowProjection(schema, source);
  source[0].row = image("7");
  expect(baseline.rows("card")).toEqual([image("0")]);
  expect(() => createRowProjection(schema, [...initial, ...initial])).toThrow(
    "Duplicate baseline key",
  );
  expect(() => createRowProjection([...schema, ...schema], [])).toThrow(
    "Duplicate projection table",
  );
  expect(() =>
    createRowProjection([{ name: "x", columns: ["id"], primaryKey: ["missing"] }], []),
  ).toThrow("Invalid projection schema");
  expect(() => baseline.rows("unknown")).toThrow("Unknown projection table");
  expect(Object.isFrozen(baseline.rows("card"))).toBe(true);
});

it("checks table coverage and complete keys even for codec-owned row images", () => {
  const owned = parseTaggedRow(image("0"));
  const baseline = createRowProjection(schema, [{ table: "card", row: owned }]);
  expect(() =>
    createRowProjection(schema, [{ table: "card", row: parseTaggedRow({ id: owned.id }) }]),
  ).toThrow("Incomplete row image");
  expect(() =>
    baseline.apply([
      {
        ...update(0, "0", "1"),
        key: parseTaggedRow({ id: owned.id, value: owned.value }),
      },
    ]),
  ).toThrow("Incomplete effect key");
  expect(() =>
    baseline.apply([
      {
        ...update(0, "0", "1"),
        before: parseTaggedRow(image("2")),
      },
    ]),
  ).toThrow("Before image mismatch");
  expect(baseline.rows("card")).toEqual([image("0")]);
});

it("replays groups with independent ordinals and leaves its source and branches unchanged", () => {
  const baseline = createRowProjection(schema, initial);
  const groups = [[update(0, "0", "1")], [], [update(0, "1", "2"), update(1, "2", "3")]];
  const sequential = groups.reduce((state, effects) => state.apply(effects), baseline);
  const grouped = baseline.applyGroups(groups);
  expect(grouped.rows("card")).toEqual(sequential.rows("card"));
  expect(baseline.rows("card")).toEqual([image("0")]);
  expect(grouped.apply([update(0, "3", "4")]).rows("card")).toEqual([image("4")]);
  expect(grouped.rows("card")).toEqual([image("3")]);
  expect(baseline.apply([update(0, "0", "5")]).rows("card")).toEqual([image("5")]);
});

it("discards every replay group when a later group or its iterator fails", () => {
  const baseline = createRowProjection(schema, initial);
  expect(() => baseline.applyGroups([[update(0, "0", "1")], [update(0, "7", "2")]])).toThrow(
    "Before image mismatch",
  );
  expect(() =>
    baseline.applyGroups([[update(0, "0", "1")], [update(1, "1", "2"), update(0, "2", "3")]]),
  ).toThrow("ordinals");
  function* interrupted() {
    yield [update(0, "0", "1")];
    throw new Error("Replay interrupted");
  }
  expect(() => baseline.applyGroups(interrupted())).toThrow("Replay interrupted");
  expect(baseline.rows("card")).toEqual([image("0")]);
});
