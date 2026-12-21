import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { capturedFixtureSql } from "../test-utils/captured-sql-fixture.js";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-management-more-e2e-"));
  tempRoots.push(root);
  return root;
}

function runCli(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: tmpdir(), NO_COLOR: "1" },
  });
}

function cli(cwd: string, ...args: string[]): string {
  const result = runCli(cwd, ...args);
  if (result.status !== 0)
    throw new Error(
      [`kozane ${args.join(" ")} failed (${result.status})`, result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
  return result.stdout;
}

function outputId(output: string): string {
  const match = output.match(/^\s*id\s*:\s*(\S+)/m);
  if (!match) throw new Error(`Command output did not contain an ID:\n${output}`);
  return match[1];
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("inventory service CLI integration", () => {
  it("repairs overlapping stored cards and orphaned glue without changing card timestamps", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"));
    try {
      const partition = database.prepare("SELECT id FROM partition LIMIT 1").get()!.id;
      const layer = database.prepare("SELECT id FROM layer LIMIT 1").get()!.id;
      const namespace = database
        .prepare("SELECT namespace_id FROM partition LIMIT 1")
        .get()!.namespace_id;
      capturedFixtureSql(join(root, ".kozane", "kozane.db"), [
        {
          sql: "INSERT INTO inventory(id,namespace_id,name) VALUES('repair-box',?,'Repair box')",
          args: [namespace],
        },
        ...[
          ["long-card", "word ".repeat(40), "repair-box", 0],
          ["overlap-card", "Below", "repair-box", 6],
          ["glued-card", "Glued", "repair-box", 1],
          ["canvas-partner", "Partner", null, null],
        ].map(([id, content, inventory, slot]) => ({
          sql: "INSERT INTO card(id,partition_id,layer_id,content,inventory_id,inventory_slot,created_at,updated_at) VALUES(?,?,?,?,?,?,9007199254740993,9223372036854775807)",
          args: [id, partition, layer, content, inventory, slot],
        })),
        "INSERT INTO glue VALUES('repair-group')",
        "INSERT INTO glue_rel VALUES('repair-group','glued-card'),('repair-group','canvas-partner')",
      ]);
    } finally {
      database.close();
    }
    const output = cli(root, "inventory", "repair");
    expect(output).toContain("Inventories repaired.");
    expect(output).toMatch(/overlap.*moved to slot/);
    expect(output).toMatch(/glued.*unglued/);
    const repaired = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      expect(
        repaired.prepare("SELECT inventory_slot FROM card WHERE id='overlap-card'").get()!
          .inventory_slot,
      ).not.toBe(6);
      expect(repaired.prepare("SELECT id FROM glue").all()).toEqual([]);
      expect(
        repaired
          .prepare(
            "SELECT CAST(created_at AS TEXT) AS created,CAST(updated_at AS TEXT) AS updated FROM card",
          )
          .all(),
      ).toEqual(
        Array.from({ length: 4 }, () => ({
          created: "9007199254740993",
          updated: "9223372036854775807",
        })),
      );
    } finally {
      repaired.close();
    }
    expect(cli(root, "inventory", "repair")).toContain("Inventories already consistent.");
  }, 30_000);

  it("reports refitted text edits and preserves timestamps when normalized text is unchanged", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const edited = outputId(cli(root, "card", "add", "Small"));
    const neighbor = outputId(cli(root, "card", "add", "Neighbor"));
    const inventory = outputId(cli(root, "inventory", "add", "--x", "10", "--y", "20"));
    cli(root, "inventory", "put", inventory, edited, "--slot", "0");
    cli(root, "inventory", "put", inventory, neighbor, "--slot", "6");
    const before = JSON.parse(cli(root, "db", "export")).tables;
    const long = "Line\n".repeat(30).trim();
    expect(cli(root, "card", "edit", edited, long)).toContain(
      "moved to inventory slot 1 to fit its text",
    );
    const after = JSON.parse(cli(root, "db", "export")).tables;
    const saved = after.card.find((row: { content: string }) => row.content === long);
    expect(saved.inventory_slot).toBe(1);
    expect(saved.created_at).toBe(
      before.card.find((row: { content: string }) => row.content === "Small").created_at,
    );
    expect(after.card.find((row: { content: string }) => row.content === "Neighbor")).toEqual(
      before.card.find((row: { content: string }) => row.content === "Neighbor"),
    );
    const unchanged = cli(root, "card", "edit", edited, "  " + long + "  ");
    expect(unchanged).toContain("Card updated.");
    expect(unchanged).not.toContain("moved to inventory slot");
    const current = JSON.parse(cli(root, "db", "export")).tables;
    const { local_asset_manifest: oldOwners, ...oldRows } = after;
    const { local_asset_manifest: owners, ...currentRows } = current;
    expect(currentRows).toEqual(oldRows);
    expect(owners).toHaveLength(oldOwners.length + 1);
    for (const owner of oldOwners)
      expect(
        owners.find(
          (entry: { owner_kind: string; owner_id: string }) =>
            entry.owner_kind === owner.owner_kind && entry.owner_id === owner.owner_id,
        ),
      ).toEqual(owner);
    const added = owners.filter(
      (owner: { owner_id: string }) =>
        !oldOwners.some((entry: { owner_id: string }) => entry.owner_id === owner.owner_id),
    );
    expect(added).toMatchObject([
      { owner_kind: "effect-set", state: "retained", manifest: '{"version":1,"entries":[]}' },
    ]);
    const history = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const edits = history
        .prepare("SELECT root_id,input FROM action WHERE kind='cards.update' ORDER BY seq")
        .all();
      expect(edits).toHaveLength(2);
      expect(edits.map((entry) => JSON.parse(String(entry.input)).body.content)).toEqual([
        long,
        "  " + long + "  ",
      ]);
      for (const [index, edit] of edits.entries()) {
        const generated = history
          .prepare("SELECT generated FROM action WHERE id=?")
          .get(String(edit.root_id))!;
        const clocks = (
          Object.values(JSON.parse(String(generated.generated))) as {
            type: string;
            value: number;
          }[]
        ).filter((binding) => binding.type === "clock");
        expect(clocks).toHaveLength(1);
        if (index === 0) expect(clocks[0].value).toBe(saved.updated_at);
        expect(
          history
            .prepare("SELECT complete FROM action_effect_set WHERE id=?")
            .get(String(edit.root_id)),
        ).toEqual({ complete: 1 });
      }
    } finally {
      history.close();
    }
  }, 30000);

  it("creates renames stores takes repairs and deletes through short IDs", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespace = outputId(cli(root, "namespace", "create", "Inventory fixture"));
    const card = outputId(cli(root, "card", "add", "Stored text", "--namespace", namespace));
    const inventory = outputId(
      cli(
        root,
        "inventory",
        "add",
        "--namespace",
        namespace,
        "--name",
        "Tray",
        "--x",
        "100",
        "--y",
        "200",
      ),
    );
    expect(
      cli(root, "inventory", "rename", inventory, "Renamed", "--namespace", namespace),
    ).toContain("Inventory renamed.");
    expect(cli(root, "inventory", "put", inventory, card, "--slot", "0")).toContain(
      "1 card stored.",
    );
    expect(cli(root, "inventory", "show", inventory, "--namespace", namespace)).toContain(
      "Stored text",
    );
    expect(cli(root, "inventory", "take", card, "--x", "300", "--y", "400")).toContain(
      "1 card returned to the canvas.",
    );
    const refused = runCli(root, "inventory", "take", card);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("Only stored cards can be taken out.");
    expect(cli(root, "inventory", "repair")).toContain("Inventories already consistent.");
    cli(root, "inventory", "put", inventory, card);
    const deleted = cli(root, "inventory", "delete", inventory, "--namespace", namespace);
    expect(deleted).toContain("Inventory deleted.");
    expect(deleted).toContain("1 card returned to the canvas.");
    const exported = JSON.parse(cli(root, "db", "export"));
    expect(exported.tables.inventory).toHaveLength(0);
    expect(exported.tables.card[0]).toMatchObject({
      inventory_id: null,
      inventory_slot: null,
      pos_x: 300,
      pos_y: 400,
    });
  }, 60_000);

  it("preserves CLI refusals and leaves mixed-namespace selections unchanged", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespace = outputId(cli(root, "namespace", "create", "Owned"));
    const other = outputId(cli(root, "namespace", "create", "Other"));
    const ownedCard = outputId(cli(root, "card", "add", "Owned card", "--namespace", namespace));
    const foreignCard = outputId(cli(root, "card", "add", "Foreign card", "--namespace", other));
    const inventory = outputId(
      cli(root, "inventory", "add", "--namespace", namespace, "--x", "10", "--y", "20"),
    );
    const before = JSON.parse(cli(root, "db", "export")).tables;
    const put = runCli(root, "inventory", "put", inventory, ownedCard, foreignCard);
    expect(put.status).not.toBe(0);
    expect(put.stderr).toContain("Cards must belong to the same namespace as the inventory.");
    const take = runCli(root, "inventory", "take", ownedCard, foreignCard);
    expect(take.status).not.toBe(0);
    expect(take.stderr).toContain("Cards must belong to the same namespace.");
    expect(JSON.parse(cli(root, "db", "export")).tables).toEqual(before);
  }, 30000);
});
