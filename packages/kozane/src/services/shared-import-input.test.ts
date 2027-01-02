import { expect, it, vi } from "vitest";
import {
  prepareSharedImportInput,
  sharedImportAssetNames,
} from "../../../core/src/actions/import-input.js";
import { IMPORT_INPUT_LIMITS } from "../../../core/src/actions/input-limits.js";
import { sharedRecoveryPlan } from "../../../core/src/actions/shared-recovery.js";
import {
  INPUT_MAX_NODES,
  INPUT_MAX_STRING_UNITS,
} from "../../../core/src/services/prepare-input.js";

function tables() {
  return Object.fromEntries(
    sharedRecoveryPlan.loadOrder.map(({ name }) => [name, [] as Record<string, unknown>[]]),
  );
}
function row(name: string, values: Record<string, unknown>) {
  const table = sharedRecoveryPlan.loadOrder.find((table) => table.name === name)!;
  return Object.assign(Object.fromEntries(table.columns.map((column) => [column, null])), values);
}

it("projects only shared SQL columns without reading local tables or unrelated accessors", () => {
  const source = tables();
  const privateRead = vi.fn(() => {
    throw new Error("private data read");
  });
  Object.defineProperty(source, "taskspace_local", { enumerable: true, get: privateRead });
  Object.defineProperty(source, "local_recovery_installation", {
    enumerable: true,
    get: privateRead,
  });
  const taskspace = row("taskspace", { id: "t", name: "Shared", created_at: 100, updated_at: 200 });
  Object.defineProperty(taskspace, "path", { enumerable: true, get: privateRead });
  Object.defineProperty(taskspace, "last_seen_at", { enumerable: true, get: privateRead });
  source.taskspace.push(taskspace);
  const prepared = prepareSharedImportInput(source);
  expect(Object.keys(prepared.body.tables)).toHaveLength(12);
  expect(prepared.body.tables.taskspace).toEqual([
    row("taskspace", { id: "t", name: "Shared", created_at: 100, updated_at: 200 }),
  ]);
  expect(privateRead).not.toHaveBeenCalled();
  expect(JSON.stringify(prepared)).not.toContain("path");
});

it("owns and deeply freezes selected rows while preserving boolean and missing timestamp input", () => {
  const source = tables();
  source.card.push(row("card", { id: "card", content: "Original", created_at: 0, updated_at: 0 }));
  delete source.card[0].created_at;
  source.namespace.push(row("namespace", { id: "n", name: "Main", is_default: true }));
  const prepared = prepareSharedImportInput(source);
  source.card[0].content = "Changed";
  expect(prepared.body.tables.card[0].content).toBe("Original");
  expect(prepared.body.tables.card[0]).not.toHaveProperty("created_at");
  expect(prepared.body.tables.card[0].updated_at).toBe(0);
  expect(prepared.body.tables.namespace[0].is_default).toBe(true);
  for (const value of [
    prepared,
    prepared.args,
    prepared.body,
    prepared.body.tables,
    prepared.body.tables.card,
    prepared.body.tables.card[0],
  ])
    expect(Object.isFrozen(value)).toBe(true);
});

it.each(["table", "row", "cell"] as const)(
  "rejects selected %s accessors without invoking them",
  (kind) => {
    const source = tables();
    source.card.push(row("card", { id: "card", created_at: 0, updated_at: 0 }));
    const getter = vi.fn();
    const target = kind === "table" ? source : kind === "row" ? source.card : source.card[0];
    Object.defineProperty(target, kind === "table" ? "card" : kind === "row" ? "0" : "content", {
      enumerable: true,
      get: getter,
    });
    expect(() => prepareSharedImportInput(source)).toThrow("plain data fields");
    expect(getter).not.toHaveBeenCalled();
  },
);

it.each([
  "missing table",
  "missing column",
  "sparse rows",
  "unsafe integer",
  "malformed text",
  "duplicate key",
] as const)("refuses %s before returning an action", (kind) => {
  const source = tables();
  source.card.push(
    row("card", { id: "card", content: "Original", created_at: 100, updated_at: 100 }),
  );
  if (kind === "missing table") delete source.warp;
  if (kind === "missing column") delete source.card[0].content;
  if (kind === "sparse rows") delete source.card[0];
  if (kind === "unsafe integer") source.card[0].pos_x = Number.MAX_SAFE_INTEGER + 1;
  if (kind === "malformed text") source.card[0].content = "\ud800";
  if (kind === "duplicate key") source.card.push({ ...source.card[0] });
  expect(() => prepareSharedImportInput(source)).toThrow();
});

it("bounds projection work before copying an oversized row list", () => {
  const source = tables();
  source.namespace = Array(IMPORT_INPUT_LIMITS.nodes).fill(
    row("namespace", { id: "n", name: "Main", is_default: 1 }),
  );
  expect(() => prepareSharedImportInput(source)).toThrow("exceeds action limits");
});

it("applies shared string limits while ignoring unrelated local payloads", () => {
  const source = tables();
  source.local_file_operation = Array(INPUT_MAX_NODES + 1);
  expect(() => prepareSharedImportInput(source)).not.toThrow();
  source.card.push(
    row("card", {
      id: "card",
      content: "x".repeat(IMPORT_INPUT_LIMITS.stringUnits),
      created_at: 100,
      updated_at: 100,
    }),
  );
  expect(() => prepareSharedImportInput(source)).toThrow("exceeds action limits");
});

it("accepts backups larger than the limits of ordinary edits", () => {
  const source = tables();
  const count = Math.ceil(INPUT_MAX_NODES / Object.keys(row("card", {})).length) + 1;
  for (let index = 0; index < count; index++)
    source.card.push(
      row("card", { id: `card-${index}`, content: "Backup", created_at: 100, updated_at: 100 }),
    );
  source.card[0].content = "x".repeat(INPUT_MAX_STRING_UNITS + 1);
  const input = prepareSharedImportInput(source);
  expect(input.body.tables.card).toHaveLength(count);
  expect(sharedImportAssetNames(input)).toEqual([]);
});

it("collects sorted image requirements from the prepared shared envelope only", () => {
  const name = (n: number) =>
    `.kozane/assets/images/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.png`;
  const ref = (n: number) => `kozane-image:/api/images/${name(n).split("/").pop()}`;
  const source = tables();
  source.namespace.push(row("namespace", { id: "n", name: ref(1), is_default: 1 }));
  source.card.push(
    row("card", {
      id: "card",
      content: ref(2),
      created_at: 100,
      updated_at: 100,
      private_note: ref(3),
    }),
  );
  source.card.push(row("card", { id: "other", content: ref(2), created_at: 100, updated_at: 100 }));
  source.taskspace_local = [{ path: ref(4) }];
  const input = prepareSharedImportInput(source);
  const required = sharedImportAssetNames(input);
  expect(required).toEqual([name(1), name(2)]);
  expect(Object.isFrozen(required)).toBe(true);
});

it.each([
  undefined,
  { args: {}, body: { tables: {} } },
  { args: {}, body: { tables: {}, private_note: "secret" } },
])("refuses invalid import input before collecting images (%s)", (input) => {
  expect(() => sharedImportAssetNames(input)).toThrow();
});
