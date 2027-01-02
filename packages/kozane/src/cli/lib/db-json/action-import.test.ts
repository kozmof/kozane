import { expect, it, vi } from "vitest";
import { prepareDbJsonActionImport } from "./action-import.js";
import {
  EXPORT_KIND,
  EXPORT_VERSION,
  TABLES,
  type DbJsonDump,
  type JsonObject,
  type TableName,
  type TableRows,
} from "./format.js";
import { parseDump } from "./parse.js";
import type { ImportDbJsonOptions } from "./import.js";

function row(name: TableName, fields: JsonObject): JsonObject {
  const table = TABLES.find((table) => table.name === name)!;
  return Object.assign(Object.fromEntries(table.columns.map((column) => [column, null])), fields);
}
function dump(): DbJsonDump {
  const tables = Object.fromEntries(TABLES.map(({ name }) => [name, []])) as unknown as TableRows;
  tables.namespace.push(row("namespace", { id: "n", name: "Main", is_default: 1 }));
  tables.scope.push(row("scope", { id: "s", name: "Scope" }));
  tables.partition.push(
    row("partition", { id: "p", namespace_id: "n", name: "Inbox", is_default: 1 }),
  );
  tables.layer.push(
    row("layer", { id: "l", namespace_id: "n", name: "Base", position: 0, is_default: 1 }),
  );
  tables.taskspace.push(
    row("taskspace", {
      id: "t",
      namespace_id: "n",
      scope_id: "s",
      name: "Taskspace",
      created_at: 100000,
      updated_at: 200000,
    }),
  );
  tables.taskspace_local.push(
    row("taskspace_local", {
      taskspace_id: "t",
      path: "local/keep",
      path_kind: "workspace_relative",
      last_seen_at: 300000,
    }),
  );
  tables.taskspace_local.push(
    row("taskspace_local", {
      taskspace_id: "absent",
      path: "local/orphan",
      path_kind: "workspace_relative",
      last_seen_at: Number.MAX_SAFE_INTEGER,
    }),
  );
  tables.card.push(
    row("card", {
      id: "card",
      partition_id: "p",
      layer_id: "l",
      taskspace_id: "t",
      content: "Imported",
      pos_x: 0,
      pos_y: 0,
      z_index: 0,
      created_at: 0,
      updated_at: 0,
    }),
  );
  return {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exportedAt: "2026-01-01T00:00:00.000Z",
    migrations: { applied: null, latest: null },
    tables,
  };
}

it("separates the complete shared envelope from all local row groups and owns both", () => {
  const source = dump();
  source.tables.taskspace[0].path = "/private/extra";
  source.tables.card[0].private_note = "host-only";
  const original = structuredClone(source);
  const prepared = prepareDbJsonActionImport(source);
  expect(prepared.contractVersion).toBe(1);
  expect(prepared.kind).toBe("system.import");
  expect(Object.keys(prepared.input.body.tables)).toHaveLength(12);
  expect(prepared.localTables).toHaveLength(14);
  expect(
    prepared.localTables.some(({ name }) => Object.hasOwn(prepared.input.body.tables, name)),
  ).toBe(false);
  expect(prepared.localTables.find(({ name }) => name === "taskspace_local")?.rows).toEqual(
    source.tables.taskspace_local,
  );
  expect(prepared.counts).toEqual(
    Object.fromEntries(TABLES.map(({ name }) => [name, source.tables[name].length])),
  );
  expect(prepared.input.body.tables.card[0].created_at).toBe(0);
  expect(JSON.stringify(prepared.input)).not.toMatch(
    /private_note|host-only|local\/|last_seen_at|taskspace_local|\/private/,
  );
  expect(source).toEqual(original);
  source.tables.card[0].content = "Changed";
  source.tables.taskspace_local[0].path = "local/changed";
  expect(prepared.input.body.tables.card[0].content).toBe("Imported");
  expect(prepared.localTables.find(({ name }) => name === "taskspace_local")?.rows[0].path).toBe(
    "local/keep",
  );
  const local = prepared.localTables.find(({ name }) => name === "taskspace_local")!;
  for (const value of [
    prepared,
    prepared.localTables,
    prepared.counts,
    local,
    local.columns,
    local.rows,
    local.rows[0],
  ])
    expect(Object.isFrozen(value)).toBe(true);
});

it("retains timestamp omissions for action defaults while legacy parsing remains strict", () => {
  const source = dump();
  delete source.tables.card[0].created_at;
  delete source.tables.card[0].updated_at;
  expect(() => parseDump(source)).toThrow("missing column created_at");
  const prepared = prepareDbJsonActionImport(source);
  expect(prepared.input.body.tables.card[0]).not.toHaveProperty("created_at");
  expect(prepared.input.body.tables.card[0]).not.toHaveProperty("updated_at");
  expect(source.tables.card[0]).not.toHaveProperty("created_at");
});

it("plans incoming image requirements from the exact shared input without local or unused references", () => {
  const name = (n: number) =>
    `.kozane/assets/images/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.png`;
  const ref = (n: number) => `kozane-image:/api/images/${name(n).split("/").pop()}`;
  const source = dump();
  source.tables.card[0].content = ref(2);
  source.tables.namespace[0].name = ref(1);
  source.tables.card[0].private_note = ref(3);
  source.tables.taskspace_local[0].last_seen_at = ref(4);
  const prepared = prepareDbJsonActionImport(source);
  expect(prepared.requiredImages).toEqual([name(1), name(2)]);
  expect(Object.isFrozen(prepared.requiredImages)).toBe(true);
  source.tables.card[0].content = ref(3);
  expect(prepared.requiredImages).toEqual([name(1), name(2)]);
});

it.each([7, 8, 9])(
  "adapts version %s inline paths without including them in shared input",
  (version) => {
    const source = { ...dump(), version };
    Object.assign(source.tables.taskspace[0], {
      path: "legacy/kept",
      path_kind: "workspace_relative",
      last_seen_at: 555,
    });
    for (const table of TABLES)
      if ("since" in table && table.since > version)
        Reflect.deleteProperty(source.tables, table.name);
    if (version < 9) {
      delete source.tables.card[0].inventory_id;
      delete source.tables.card[0].inventory_slot;
    }
    const original = structuredClone(source);
    const prepared = prepareDbJsonActionImport(source);
    expect(prepared.input.body.tables.taskspace[0]).not.toHaveProperty("path");
    expect(prepared.input.body.tables.card[0].inventory_id).toBeNull();
    expect(prepared.localTables.find(({ name }) => name === "taskspace_local")?.rows).toEqual([
      {
        taskspace_id: "t",
        path: "legacy/kept",
        path_kind: "workspace_relative",
        last_seen_at: 555,
      },
    ]);
    expect(prepared.counts.local_file_operation).toBe(0);
    expect(source).toEqual(original);
  },
);

it.each([false, true])(
  "captures absolute-path permission once (%s) before dump validation",
  (allowed) => {
    const source = dump();
    Object.assign(source.tables.taskspace_local[0], {
      path: "/outside/private",
      path_kind: "absolute",
    });
    const getter = vi.fn().mockReturnValueOnce(allowed).mockReturnValue(!allowed);
    const options: ImportDbJsonOptions = {};
    Object.defineProperty(options, "allowAbsolutePaths", { get: getter });
    if (allowed) {
      const prepared = prepareDbJsonActionImport(source, options);
      expect(JSON.stringify(prepared.input)).not.toContain("/outside/private");
      expect(
        prepared.localTables.find(({ name }) => name === "taskspace_local")?.rows[0].path,
      ).toBe("/outside/private");
    } else
      expect(() => prepareDbJsonActionImport(source, options)).toThrow("--allow-absolute-paths");
    expect(getter).toHaveBeenCalledOnce();
  },
);

it.each([7.5, NaN, Infinity])("rejects invalid format version %s", (version) => {
  expect(() => prepareDbJsonActionImport({ ...dump(), version })).toThrow(
    "Unsupported Kozane database export version",
  );
});

it.each(["references", "local path", "shared timestamp"] as const)(
  "validates %s before returning a plan",
  (fault) => {
    const source = dump();
    if (fault === "references") source.tables.card[0].layer_id = "missing";
    if (fault === "local path") source.tables.taskspace_local[0].path = "../outside";
    if (fault === "shared timestamp") source.tables.card[0].created_at = true;
    expect(() => prepareDbJsonActionImport(source)).toThrow();
  },
);
