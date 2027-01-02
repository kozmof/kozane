import { expect, it, vi } from "vitest";
import { actionBindingPath, createActionBindings } from "../../../core/src/actions/bindings.js";
import {
  resolveImportedCardTimestamps,
  type ImportedCardTimestamps,
} from "../../../core/src/actions/import-timestamps.js";

function recording() {
  const now = vi.fn(() => 1_800_000_000);
  const bindings = createActionBindings({
    mode: "record",
    now,
    allocateId: () => {
      throw new Error("Unexpected ID allocation");
    },
  });
  return { now, bindings };
}

it.each([0, 200])(
  "owns import values before the clock source changes them (updated=%s)",
  (updated_at) => {
    const input = { id: "original", created_at: 0, updated_at };
    const original = structuredClone(input);
    const now = vi.fn(() => {
      input.id = "changed";
      input.created_at = 999;
      input.updated_at = 999;
      return 123;
    });
    const bindings = createActionBindings({ mode: "record", now, allocateId: () => "unused" });
    const result = resolveImportedCardTimestamps(input, bindings);
    expect(result).toEqual({ created_at: 123, updated_at: updated_at || 123 });
    const replay = createActionBindings({ mode: "replay", bindings: bindings.snapshot() });
    expect(resolveImportedCardTimestamps(original, replay)).toEqual(result);
    expect(now).toHaveBeenCalledOnce();
  },
);

it.each(["id", "created_at", "updated_at"] as const)(
  "refuses an accessor for imported %s without invoking it",
  (field) => {
    const f = recording();
    const getter = vi.fn(() => (field === "id" ? "card" : 100));
    const input = Object.defineProperty({ id: "card", created_at: 0, updated_at: 0 }, field, {
      get: getter,
      enumerable: true,
    });
    expect(() => resolveImportedCardTimestamps(input, f.bindings)).toThrow("plain");
    expect(getter).not.toHaveBeenCalled();
    expect(f.now).not.toHaveBeenCalled();
    expect(f.bindings.snapshot()).toEqual({});
  },
);

it.each(["id", "created_at", "updated_at"] as const)(
  "refuses a hidden imported %s field before allocating",
  (field) => {
    const f = recording();
    const input = Object.defineProperty({ id: "card", created_at: 0, updated_at: 0 }, field, {
      value: field === "id" ? "card" : 100,
      enumerable: false,
    });
    expect(() => resolveImportedCardTimestamps(input, f.bindings)).toThrow("plain");
    expect(f.now).not.toHaveBeenCalled();
    expect(f.bindings.snapshot()).toEqual({});
  },
);

it.each([null, [], Object.assign(new Date(), { id: "card" }), Object.create({ id: "card" })])(
  "refuses nonplain import timestamp records (%#)",
  (input) => {
    const f = recording();
    expect(() =>
      resolveImportedCardTimestamps(input as ImportedCardTimestamps, f.bindings),
    ).toThrow("plain");
    expect(f.now).not.toHaveBeenCalled();
    expect(f.bindings.snapshot()).toEqual({});
  },
);

it("accepts null-prototype fields and ignores unrelated card data without invoking hooks", () => {
  const f = recording();
  const input = Object.assign(Object.create(null), {
    id: "card",
    created_at: 100,
    updated_at: 200,
  });
  const getter = vi.fn(() => {
    throw Error("Unexpected unrelated getter");
  });
  Object.defineProperty(input, "content", { get: getter, enumerable: true });
  expect(resolveImportedCardTimestamps(input, f.bindings)).toEqual({
    created_at: 100,
    updated_at: 200,
  });
  expect(getter).not.toHaveBeenCalled();
  expect(f.now).not.toHaveBeenCalled();
});

it.each([
  [{ id: "card" }, { created_at: 1_800_000_000, updated_at: 1_800_000_000 }, true],
  [
    { id: "card", created_at: 0, updated_at: 0 },
    { created_at: 1_800_000_000, updated_at: 1_800_000_000 },
    true,
  ],
  [{ id: "card", created_at: 100 }, { created_at: 100, updated_at: 100 }, false],
  [{ id: "card", created_at: 100, updated_at: 0 }, { created_at: 100, updated_at: 100 }, false],
  [
    { id: "card", created_at: 0, updated_at: 200 },
    { created_at: 1_800_000_000, updated_at: 200 },
    true,
  ],
  [{ id: "card", created_at: -100, updated_at: 200 }, { created_at: -100, updated_at: 200 }, false],
])(
  "preserves supplied import timestamps and binds only missing creation time %s",
  (input, expected, allocates) => {
    const f = recording();
    const original = structuredClone(input);
    expect(resolveImportedCardTimestamps(input, f.bindings)).toEqual(expected);
    expect(f.now).toHaveBeenCalledTimes(allocates ? 1 : 0);
    expect(input).toEqual(original);
  },
);

it("binds one clock for every card of a large import", () => {
  const f = recording();
  for (let n = 0; n < 40_000; n++)
    expect(resolveImportedCardTimestamps({ id: `card-${n}` }, f.bindings).created_at).toBe(
      1_800_000_000,
    );
  expect(f.now).toHaveBeenCalledOnce();
  expect(Object.keys(f.bindings.snapshot())).toHaveLength(1);
});

it("replays the import's shared timestamp after row order changes", () => {
  const f = recording();
  const a = resolveImportedCardTimestamps({ id: "a" }, f.bindings);
  const b = resolveImportedCardTimestamps({ id: "b" }, f.bindings);
  const snapshot = f.bindings.snapshot();
  const replay = createActionBindings({ mode: "replay", bindings: snapshot });
  expect(resolveImportedCardTimestamps({ id: "b" }, replay)).toEqual(b);
  expect(resolveImportedCardTimestamps({ id: "a" }, replay)).toEqual(a);
  expect(Object.keys(snapshot)).toEqual([actionBindingPath("clock", "card", "import")]);
  expect(replay.snapshot()).toEqual(snapshot);
  const unbound = createActionBindings({ mode: "replay", bindings: {} });
  expect(() => resolveImportedCardTimestamps({ id: "a" }, unbound)).toThrow(
    "Unbound replay allocation",
  );
});

it.each([NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  "validates supplied timestamps before allocating a missing one %s",
  (updated_at) => {
    const f = recording();
    expect(() => resolveImportedCardTimestamps({ id: "a", updated_at }, f.bindings)).toThrow(
      "Invalid imported card a.updated_at",
    );
    expect(f.now).not.toHaveBeenCalled();
    expect(f.bindings.snapshot()).toEqual({});
  },
);

it("refuses zero clock bindings without altering supplied historical values", () => {
  const bindings = createActionBindings({ mode: "record", allocateId: () => "id", now: () => 0 });
  expect(() => resolveImportedCardTimestamps({ id: "a" }, bindings)).toThrow("nonzero timestamp");
  expect(
    resolveImportedCardTimestamps({ id: "a", created_at: 10, updated_at: 20 }, bindings),
  ).toEqual({ created_at: 10, updated_at: 20 });
});
