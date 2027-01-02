import { expect, it } from "vitest";
import {
  decodeStorageValue,
  encodeStorageValue,
  parseTaggedRow,
  parseTaggedValue,
  RowEncodingError,
  taggedRowKey,
  taggedRowsEqual,
  type StorageValue,
} from "../../../core/src/actions/row-codec.js";
import {
  decodeCapturedRow,
  installationInsertBatches,
} from "../../../core/src/actions/sql-codec.js";
import { STATEMENT_PARAMS_MAX } from "../../../core/src/constants/limits.js";

it.each([-(1n << 63n), (1n << 63n) - 1n, -9007199254740993n, 9007199254740993n, 0n])(
  "preserves INTEGER %s through JSON without a number conversion",
  (integer) => {
    const encoded = encodeStorageValue({ type: "integer", value: integer });
    expect(encoded).toEqual(["integer", integer.toString()]);
    expect(decodeStorageValue(JSON.parse(JSON.stringify(encoded)))).toEqual({
      type: "integer",
      value: integer,
    });
  },
);

it.each([0, -0, 1, -1.5, Number.MIN_VALUE, Number.MAX_VALUE, Math.PI])(
  "preserves finite REAL bits for %s",
  (real) => {
    const encoded = encodeStorageValue({ type: "real", value: real });
    const decoded = decodeStorageValue(JSON.parse(JSON.stringify(encoded)));
    expect(decoded.type).toBe("real");
    expect(Object.is(decoded.value, real)).toBe(true);
    expect(encodeStorageValue(decoded)).toEqual(encoded);
  },
);

it("uses the specified big-endian REAL encoding and distinguishes signed zeros", () => {
  expect(encodeStorageValue({ type: "real", value: 1 })).toEqual(["real", "3ff0000000000000"]);
  expect(
    taggedRowsEqual({ x: ["real", "0000000000000000"] }, { x: ["real", "8000000000000000"] }),
  ).toBe(false);
});

it.each(["", "a\u0000b", "日本語 🪁", "e\u0301", "é"])(
  "preserves Unicode TEXT without normalization %s",
  (text) => {
    expect(
      decodeStorageValue(
        JSON.parse(JSON.stringify(encodeStorageValue({ type: "text", value: text }))),
      ),
    ).toEqual({ type: "text", value: text });
  },
);

it.each([new Uint8Array(), new Uint8Array([0, 255, 128, 1])])(
  "preserves BLOB bytes %s",
  (bytes) => {
    const encoded = encodeStorageValue({ type: "blob", value: bytes });
    const decoded = decodeStorageValue(encoded);
    expect(decoded).toEqual({ type: "blob", value: bytes });
    bytes.fill(99);
    expect(decodeStorageValue(encoded)).toEqual(decoded);
  },
);

it("decodes every byte and owns each decoded BLOB buffer", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  const encoded = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const first = decodeStorageValue(["blob", encoded]);
  expect(first).toEqual({ type: "blob", value: bytes });
  if (first.type !== "blob") throw Error("Expected BLOB");
  first.value.fill(0);
  expect(decodeStorageValue(["blob", encoded])).toEqual({ type: "blob", value: bytes });
});

it("distinguishes NULL, absent images and missing columns", () => {
  expect(encodeStorageValue({ type: "null", value: null })).toEqual(["null"]);
  expect(decodeStorageValue(["null"])).toEqual({ type: "null", value: null });
  expect(() => parseTaggedRow(null)).toThrow(RowEncodingError);
  expect(taggedRowsEqual({ value: ["null"] }, {})).toBe(false);
});

it.each([
  null,
  5,
  {},
  [],
  ["null", null],
  ["text"],
  ["integer", 1],
  ["integer", "01"],
  ["integer", "+1"],
  ["integer", "-0"],
  ["integer", " 1"],
  ["integer", "1\n"],
  ["integer", "9223372036854775808"],
  ["integer", "-9223372036854775809"],
  ["integer", "1.0"],
  ["real", "3FF0000000000000"],
  ["real", "0"],
  ["real", "3ff0000000000000\n"],
  ["real", "7ff0000000000000"],
  ["real", "fff0000000000000"],
  ["real", "7ff8000000000000"],
  ["blob", "0"],
  ["blob", "FF"],
  ["blob", "gg"],
  ["blob", "00ff\n"],
  ["blob", "\n"],
  ["text", "\ud800"],
  ["text", "\udfff"],
  ["unknown", "value"],
])("rejects malformed or unsupported tagged value %s", (value) => {
  expect(() => parseTaggedValue(value)).toThrow(RowEncodingError);
  expect(() => decodeStorageValue(value)).toThrow(RowEncodingError);
});

it("refuses INTEGER numbers and unsupported raw values", () => {
  for (const input of [
    { type: "integer", value: 9007199254740992 },
    { type: "real", value: Infinity },
    { type: "real", value: NaN },
    { type: "blob", value: "00" },
    { type: "null", value: 0 },
  ])
    expect(() => encodeStorageValue(input as unknown as StorageValue)).toThrow(RowEncodingError);
});

it("compares storage class and complete images independent of column order", () => {
  const a = { id: ["integer", "1"], content: ["text", "text"] };
  expect(taggedRowsEqual(a, { content: ["text", "text"], id: ["integer", "1"] })).toBe(true);
  expect(taggedRowsEqual(a, { content: ["text", "text"], id: ["real", "3ff0000000000000"] })).toBe(
    false,
  );
  expect(taggedRowsEqual(a, { id: ["integer", "1"] })).toBe(false);
  expect(taggedRowsEqual(a, { ...a, extra: ["null"] })).toBe(false);
});

it("builds stable composite keys with safe property-like column names", () => {
  const a = { scope_id: ["text", "s"], card_id: ["text", "c"] };
  expect(taggedRowKey(a)).toBe(taggedRowKey({ card_id: a.card_id, scope_id: a.scope_id }));
  expect(taggedRowKey(a)).not.toBe(taggedRowKey({ scope_id: a.scope_id }));
  const row = parseTaggedRow(JSON.parse('{"__proto__":["text","data"]}'));
  expect(Object.hasOwn(row, "__proto__")).toBe(true);
  expect(Object.isFrozen(row)).toBe(true);
  expect(Object.isFrozen(row.__proto__)).toBe(true);
  expect(() => taggedRowKey({})).toThrow(RowEncodingError);
});

it("rejects unknown encodings and reports the affected column without running row accessors", () => {
  expect(() => parseTaggedRow({}, 2)).toThrow("Unsupported row encoding: 2");
  const getter = {
    get column() {
      throw new Error("Accessor must not run");
    },
  };
  expect(() => parseTaggedRow(getter)).toThrow(
    "Row columns must be enumerable values in column column",
  );
  expect(() => parseTaggedRow({ column: ["blob", "invalid"] })).toThrow("in column column");
});

it("refuses tuple accessors and extra tuple properties without invoking them", () => {
  const accessor = ["text", "safe"];
  Object.defineProperty(accessor, "1", {
    get() {
      throw new Error("Accessor must not run");
    },
    enumerable: true,
  });
  expect(() => parseTaggedValue(accessor)).toThrow("plain data");
  expect(() => parseTaggedValue(Object.assign(["null"], { hidden: true }))).toThrow(
    "Malformed tagged row value",
  );
});

it("reuses only owned deeply frozen rows and still checks the requested encoding", () => {
  const source = { id: ["text", "a"], value: ["integer", "9007199254740993"] };
  const owned = parseTaggedRow(source);
  expect(owned).not.toBe(source);
  expect(Object.isFrozen(owned)).toBe(true);
  expect(Object.values(owned).every(Object.isFrozen)).toBe(true);
  expect(parseTaggedRow(owned)).toBe(owned);
  expect(() => parseTaggedRow(owned, 2)).toThrow("Unsupported row encoding: 2");
  expect(Reflect.set(owned, "id", ["text", "other"])).toBe(false);
  expect(Reflect.set(owned.value, "1", "1")).toBe(false);
  expect(() => Object.setPrototypeOf(owned, null)).toThrow(TypeError);
  source.id[1] = "changed";
  source.value[1] = "0";
  expect(owned.id).toEqual(["text", "a"]);
  expect(parseTaggedRow(source).id).toEqual(["text", "changed"]);
  // Tuple parsing retains its independent copy contract.
  expect(parseTaggedValue(owned.value)).not.toBe(owned.value);
});

it("revalidates frozen caller rows, shallow frozen cells and proxies around owned rows", () => {
  const cells = ["integer", "1"];
  const shallow = Object.freeze({ id: cells });
  const first = parseTaggedRow(shallow);
  expect(first).not.toBe(shallow);
  cells[1] = "2";
  expect(first.id).toEqual(["integer", "1"]);
  expect(parseTaggedRow(shallow).id).toEqual(["integer", "2"]);
  cells[1] = "01";
  expect(() => parseTaggedRow(shallow)).toThrow("Invalid canonical integer");
  const malformed = Object.freeze({ id: Object.freeze(["integer", "01"]) });
  expect(() => parseTaggedRow(malformed)).toThrow("Invalid canonical integer");
  let observations = 0;
  const wrapped = new Proxy(first, {
    ownKeys(target) {
      observations++;
      return Reflect.ownKeys(target);
    },
  });
  expect(parseTaggedRow(wrapped)).toEqual(first);
  expect(parseTaggedRow(wrapped)).not.toBe(first);
  expect(observations).toBe(2);
});

it("refuses frozen caller accessors without invoking them after owned rows were reused", () => {
  const owned = parseTaggedRow({ id: ["text", "a"] });
  expect(parseTaggedRow(owned)).toBe(owned);
  let called = false;
  const accessor = Object.freeze({
    get id() {
      called = true;
      return owned.id;
    },
  });
  expect(() => parseTaggedRow(accessor)).toThrow("Row columns must be enumerable values");
  expect(called).toBe(false);
});

it.each(["80", "c080", "eda080", "f4908080", "e282", "ff"])(
  "refuses captured UTF-8 bytes %s instead of replacing or normalizing them",
  (bytes) => {
    expect(() => decodeCapturedRow(JSON.stringify({ content: ["text-utf8", bytes] }))).toThrow(
      "Unsupported UTF-8 TEXT in column content",
    );
  },
);

it("preserves a captured BOM, embedded NUL and combining characters through UTF-8 decoding", () => {
  expect(decodeCapturedRow('{"content":["text-utf8","efbbbf6500cc81"]}')).toEqual({
    content: ["text", "\ufeffe\0\u0301"],
  });
});

it("decodes long captured TEXT exactly and refuses malformed hex before UTF-8 decoding", () => {
  const content = "\ufeffe\0\u0301🪁\n".repeat(8193);
  const encoded = Array.from(new TextEncoder().encode(content), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  expect(decodeCapturedRow(JSON.stringify({ content: ["text-utf8", encoded] }))).toEqual({
    content: ["text", content],
  });
  for (const invalid of [encoded + "0", encoded + "gg", encoded.toUpperCase(), encoded + "\n"])
    expect(() => decodeCapturedRow(JSON.stringify({ content: ["text-utf8", invalid] }))).toThrow(
      RowEncodingError,
    );
});

it("bounds installation batches by real-cell bindings and preserves reordered row columns", () => {
  const rows = Array.from({ length: 401 }, (_, n) =>
    parseTaggedRow(
      Object.fromEntries([
        ["id", ["text", `row-${n}`]],
        ...Array.from({ length: 10 }, (_, column) => [
          `value_${column}`,
          ["real", "3ff8000000000001"],
        ]),
      ]),
    ),
  );
  const batches = [...installationInsertBatches("rows", rows)];
  expect(batches.length).toBeGreaterThan(6);
  for (const batch of batches) {
    expect(batch.args.length).toBeLessThanOrEqual(STATEMENT_PARAMS_MAX);
    expect(batch.sql.split("?").length - 1).toBe(batch.args.length);
  }
  expect(
    batches.flatMap((batch) =>
      batch.args.filter((value) => typeof value === "string" && value.startsWith("row-")),
    ),
  ).toEqual(rows.map((_, n) => `row-${n}`));
  expect(
    [
      ...installationInsertBatches("rows", [
        { id: ["text", "a"], value: ["blob", "00ff"] },
        { value: ["integer", "9007199254740993"], id: ["text", "b"] },
      ]),
    ][0].args,
  ).toEqual(["a", new Uint8Array([0, 255]), "b", "9007199254740993"]);
  expect([...installationInsertBatches("rows", [])]).toEqual([]);
  expect(() => [
    ...installationInsertBatches("rows", [{ id: ["text", "a"] }, { other: ["text", "b"] }]),
  ]).toThrow("identical columns");
});
