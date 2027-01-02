import { afterEach, expect, it, vi } from "vitest";
import { openServiceDb } from "../../../lib/server/service-database.js";
import { importDbJson } from "./import.js";
import { prepareDbJsonActionImport } from "./action-import.js";
import { parseDump } from "./parse.js";
import { EXPORT_KIND, TABLES, type TableName, type JsonObject } from "./format.js";

vi.mock("../../../lib/server/service-database.js", () => ({ openServiceDb: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const base = {
  kind: EXPORT_KIND,
  exportedAt: "2026-12-29T00:00:00Z",
  migrations: { applied: null, latest: null },
};
const row = (name: TableName, values: JsonObject) => ({
  ...Object.fromEntries(
    TABLES.find((table) => table.name === name)!.columns.map((column) => [column, null]),
  ),
  ...values,
});

it.each([7, 8, 9])(
  "normalizes released format %s without altering inline taskspace evidence",
  (version) => {
    const names = [
      "namespace",
      "scope",
      "partition",
      "layer",
      "warp",
      "taskspace",
      "card",
      "glue",
      "glue_rel",
      "scope_rel",
    ];
    if (version >= 8) names.push("scope_area");
    if (version >= 9) names.push("inventory");
    const taskspace = row("taskspace", {
      id: "t",
      path: " local/kept ",
      path_kind: "workspace_relative",
      last_seen_at: 0,
    });
    const card = row("card", { id: "c", created_at: 0, updated_at: 0 });
    if (version < 9) {
      delete card.inventory_id;
      delete card.inventory_slot;
    }
    const input = {
      ...base,
      version,
      tables: {
        ...Object.fromEntries(names.map((name) => [name, []])),
        taskspace: [taskspace],
        card: [card],
      },
    };
    const original = structuredClone(input);
    const parsed = parseDump(input);
    expect(parsed.version).toBe(26);
    expect(input).toEqual(original);
    expect(parsed.tables.taskspace_local).toEqual([
      { taskspace_id: "t", path: " local/kept ", path_kind: "workspace_relative", last_seen_at: 0 },
    ]);
    expect(parsed.tables.taskspace[0]).not.toHaveProperty("path");
    expect(parsed.tables.taskspace[0]).not.toHaveProperty("path_kind");
    expect(parsed.tables.taskspace[0]).not.toHaveProperty("last_seen_at");
    expect(parsed.tables.card[0]).toMatchObject({
      created_at: 0,
      updated_at: 0,
      inventory_id: null,
      inventory_slot: null,
    });
    for (const table of TABLES.filter(
      (table) => "since" in table && table.since === 26 && table.name !== "taskspace_local",
    ))
      expect(parsed.tables[table.name]).toEqual([]);
    expect(openServiceDb).not.toHaveBeenCalled();
  },
);

it.each(Array.from({ length: 16 }, (_, index) => index + 10))(
  "refuses unreleased format %s before reading rows or opening the managed destination",
  async (version) => {
    const read = vi.fn(() => {
      throw Error("Rows must not be read");
    });
    const input = {
      kind: EXPORT_KIND,
      version,
      get tables() {
        return read();
      },
    };
    await expect(importDbJson("file:must-not-open", input)).rejects.toThrow(
      `Unsupported Kozane database export version: ${version}. Formats 10–25 were unreleased`,
    );
    expect(() => prepareDbJsonActionImport(input)).toThrow("Supported versions are 7, 8, 9, 26");
    expect(read).not.toHaveBeenCalled();
    expect(openServiceDb).not.toHaveBeenCalled();
  },
);

it.each(TABLES.map(({ name }) => name))(
  "requires current table %s instead of defaulting it",
  (name) => {
    const tables = Object.fromEntries(
      TABLES.filter((table) => table.name !== name).map((table) => [table.name, []]),
    );
    expect(() => parseDump({ ...base, version: 26, tables })).toThrow(`missing table ${name}`);
  },
);

it.each([7.5, 9.5, 26.5, 27, NaN, Infinity, "26", null, undefined])(
  "rejects invalid or future format %s",
  (version) => {
    expect(() => parseDump({ ...base, version, tables: {} })).toThrow(
      "Unsupported Kozane database export version",
    );
  },
);
