import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "@kozane/core/migrations";

const cliEntry = resolve("packages/kozane/src/cli/index.ts");
const tsxLoader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const tempRoots: string[] = [];

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-db-e2e-"));
  tempRoots.push(root);
  return root;
}

function runCli(cwd: string, ...args: string[]): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ["--import", tsxLoader, cliEntry, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, TMPDIR: tmpdir() },
  });
}

function cli(cwd: string, ...args: string[]): string {
  const result = runCli(cwd, ...args);
  if (result.status !== 0) {
    throw new Error(
      [`kozane ${args.join(" ")} failed (${result.status})`, result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
  }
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

describe("database CLI flow", () => {
  it("imports zero card timestamps through the shared root and preserves destination-local observations", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const dump = join(root, "bound-import.json");
    cli(root, "db", "export", dump);
    const parsed = JSON.parse(readFileSync(dump, "utf8"));
    const initialized = new DatabaseSync(join(root, ".kozane", "kozane.db"));
    try {
      expect(
        initialized.prepare("SELECT schema_ver FROM action_workspace_enrollment").get(),
      ).toEqual(expect.objectContaining({ schema_ver: migrations.at(-1)!.idx }));
      expect(initialized.prepare("SELECT state FROM action_workspace_transition").all()).toEqual([
        expect.objectContaining({ state: "completed" }),
      ]);
      expect(initialized.prepare("SELECT kind FROM action ORDER BY seq").all()).toEqual([
        expect.objectContaining({ kind: "system.compose" }),
        expect.objectContaining({ kind: "namespaces.create" }),
        expect.objectContaining({ kind: "namespaces.setDefault" }),
      ]);
      expect(
        initialized
          .prepare(
            "SELECT kind FROM action_execution WHERE parent_id IS NOT NULL ORDER BY execution_ord",
          )
          .all(),
      ).toEqual([
        expect.objectContaining({ kind: "namespaces.create" }),
        expect.objectContaining({ kind: "namespaces.setDefault" }),
      ]);
      expect(() => initialized.exec("UPDATE namespace SET name='Uncaptured'")).toThrow(
        "stamped capture",
      );
    } finally {
      initialized.close();
    }
    parsed.tables.card.push({
      id: "zero-stamp",
      partition_id: parsed.tables.partition[0].id,
      layer_id: parsed.tables.layer[0].id,
      content: "Bound import",
      pos_x: 0,
      pos_y: 0,
      z_index: 0,
      width: null,
      inventory_id: null,
      inventory_slot: null,
      taskspace_id: null,
      created_at: 0,
      updated_at: 0,
    });
    parsed.tables.taskspace_local.push({
      taskspace_id: "orphan",
      path: "local/imported",
      path_kind: "workspace_relative",
      last_seen_at: Number.MAX_SAFE_INTEGER,
    });
    writeFileSync(dump, JSON.stringify(parsed));
    const output = cli(root, "db", "import", dump, "--force");
    expect(output).toContain("card: 1");
    expect(output).toContain("taskspace_local: preserved (1 incoming row ignored)");
    expect(output).toContain("Backup created:");
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"), { readOnly: true });
    try {
      const stamp = database
        .prepare("SELECT created_at,updated_at FROM card WHERE id='zero-stamp'")
        .get()!;
      expect(Number(stamp.created_at)).toBeGreaterThan(0);
      expect(stamp.updated_at).toBe(stamp.created_at);
      expect(
        database
          .prepare(
            "SELECT path,CAST(last_seen_at AS TEXT) AS seen FROM taskspace_local WHERE taskspace_id='orphan'",
          )
          .get(),
      ).toBeUndefined();
    } finally {
      database.close();
    }
  }, 30_000);
  it("captures import and repair together and preserves prior rows after a refused import", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const dump = join(root, "repair.json");
    cli(root, "db", "export", dump);
    const parsed = JSON.parse(readFileSync(dump, "utf8"));
    const partition = parsed.tables.partition[0],
      layer = parsed.tables.layer[0];
    parsed.tables.inventory.push({
      id: "repair-box",
      namespace_id: partition.namespace_id,
      name: "Repair box",
      pos_x: 0,
      pos_y: 0,
    });
    const emptyCard = {
      id: "",
      partition_id: partition.id,
      layer_id: layer.id,
      content: "",
      pos_x: 0,
      pos_y: 0,
      z_index: 0,
      width: null,
      inventory_id: "repair-box",
      inventory_slot: 0,
      taskspace_id: null,
      created_at: 1600000000,
      updated_at: 1600000001,
    };
    parsed.tables.card.push(
      { ...emptyCard, id: "long-card", content: "word ".repeat(40) },
      { ...emptyCard, id: "overlap-card", content: "Below", inventory_slot: 6 },
    );
    writeFileSync(dump, JSON.stringify(parsed));
    const output = cli(root, "db", "import", dump, "--force");
    expect(output).toContain(`Database imported: ${dump}`);
    expect(output).toContain("card: 2");
    expect(output).toContain("Inventories repaired:");
    expect(output).toMatch(/overlap.*moved to slot/);
    const after = JSON.parse(cli(root, "db", "export")).tables;
    expect(
      after.card.find((card: { id: string }) => card.id === "overlap-card").inventory_slot,
    ).not.toBe(6);
    for (const card of after.card) {
      expect(card.created_at).toBe(1600000000);
      expect(card.updated_at).toBe(1600000001);
    }
    const database = new DatabaseSync(join(root, ".kozane", "kozane.db"));
    try {
      database.exec(
        "CREATE TRIGGER refuse_post_import_repair BEFORE UPDATE OF inventory_id,inventory_slot ON card BEGIN SELECT RAISE(ABORT,'repair refused'); END",
      );
    } finally {
      database.close();
    }
    const failed = runCli(root, "db", "import", dump, "--force");
    expect(failed.status).toBe(1);
    expect(failed.stdout).not.toContain(`Database imported: ${dump}`);
    expect(failed.stderr).toContain("Import failed.");
    expect(failed.stderr).toContain("Backup remains at:");
    const retained = new DatabaseSync(join(root, ".kozane", "kozane.db"));
    try {
      expect(
        retained
          .prepare("SELECT id,inventory_slot,created_at,updated_at FROM card ORDER BY id")
          .all(),
      ).toEqual([
        { id: "long-card", inventory_slot: 0, created_at: 1600000000, updated_at: 1600000001 },
        {
          id: "overlap-card",
          inventory_slot: after.card.find((card: { id: string }) => card.id === "overlap-card")
            .inventory_slot,
          created_at: 1600000000,
          updated_at: 1600000001,
        },
      ]);
      retained.exec("DROP TRIGGER refuse_post_import_repair");
    } finally {
      retained.close();
    }
    expect(cli(root, "inventory", "repair")).toContain("Inventories already consistent.");
    const current = JSON.parse(cli(root, "db", "export")).tables;
    const { local_asset_manifest: priorOwners, ...priorRows } = after;
    const { local_asset_manifest: owners, ...currentRows } = current;
    expect(currentRows).toEqual(priorRows);
    expect(owners).toHaveLength(priorOwners.length + 1);
    for (const owner of priorOwners)
      expect(
        owners.find(
          (entry: { owner_kind: string; owner_id: string }) =>
            entry.owner_kind === owner.owner_kind && entry.owner_id === owner.owner_id,
        ),
      ).toEqual(owner);
    const additional = owners.filter(
      (owner: { owner_id: string }) =>
        !priorOwners.some((entry: { owner_id: string }) => entry.owner_id === owner.owner_id),
    );
    expect(additional).toMatchObject([
      { owner_kind: "effect-set", state: "retained", manifest: '{"version":1,"entries":[]}' },
    ]);
    expect(cli(root, "inventory", "repair")).toContain("Inventories already consistent.");
  }, 30_000);

  /**
   * Verify that `.kozane/` stays out of Git, including credentials, runtime state, and tag
   * excerpts from taskspaces outside the repository.
   */
  it("ignores its own directory, so a workspace inside a checkout is not committed", () => {
    const root = tempWorkspace();
    cli(root, "init");

    expect(readFileSync(join(root, ".kozane", ".gitignore"), "utf-8")).toContain("*");
  }, 30_000);

  it("reports the initialized database as current", () => {
    const root = tempWorkspace();
    cli(root, "init");

    const output = cli(root, "db", "status");

    expect(output).toContain(`Database: ${join(root, ".kozane", "kozane.db")}`);
    expect(output).toContain("Status  : current");
    expect(output).toMatch(/Latest\s+:\s+\S+/);
    expect(output).toMatch(/Applied\s+:\s+\S+/);
  }, 30_000);

  it("exports compact JSON to stdout and formatted JSON to a file", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Exported namespace"));
    cli(root, "card", "add", "Exported card", "--namespace", namespaceId);

    const compact = cli(root, "db", "export", "--compact");
    const parsed = JSON.parse(compact);
    expect(compact).not.toContain("\n  ");
    expect(parsed.kind).toBe("kozane.db.export");
    expect(parsed.tables.namespace).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "Exported namespace" })]),
    );
    expect(parsed.tables.card).toEqual(
      expect.arrayContaining([expect.objectContaining({ content: "Exported card" })]),
    );

    const target = join(root, "export.json");
    expect(cli(root, "db", "export", target)).toContain(`Database exported: ${target}`);
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, "utf-8")).toContain("\n  ");
  }, 30_000);

  it("refuses a non-forced import and restores exported rows with --force", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Round-trip namespace"));
    cli(root, "card", "add", "Round-trip card", "--namespace", namespaceId);
    const dump = join(root, "round-trip.json");
    cli(root, "db", "export", dump);

    cli(root, "namespace", "delete", namespaceId);
    expect(cli(root, "namespace", "list")).not.toContain("Round-trip namespace");

    const refused = runCli(root, "db", "import", dump);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("Database is not empty; refusing to import without --force.");

    const output = cli(root, "db", "import", dump, "--force");
    expect(output).toContain(`Database imported: ${dump}`);
    expect(output).toMatch(/Backup created: .*\.kozane\/backups\//);
    expect(output).toContain("namespace: 2");
    expect(output).toContain("card: 1");
    expect(cli(root, "namespace", "list")).toContain("Round-trip namespace");
    expect(cli(root, "card", "list", "--namespace", namespaceId)).toContain("Round-trip card");
  }, 30_000);

  it("restores an explicit database backup", () => {
    const root = tempWorkspace();
    cli(root, "init");
    const namespaceId = outputId(cli(root, "namespace", "create", "Restored namespace"));
    const backup = join(root, "known-good.db");
    copyFileSync(join(root, ".kozane", "kozane.db"), backup);

    cli(root, "namespace", "delete", namespaceId);
    expect(cli(root, "namespace", "list")).not.toContain("Restored namespace");

    const output = cli(root, "db", "restore", backup);
    expect(output).toContain(`Restored: ${backup}`);
    expect(output).toMatch(/Current database backed up: .*\.kozane\/backups\//);
    expect(cli(root, "namespace", "list")).toContain("Restored namespace");
  }, 30_000);
});

/**
 * Verify that imports restore rows beyond the target workspace's configured limits and report
 * warnings. Different workspace settings must not make a backup unrestorable.
 */
describe("kozane db import — limits", () => {
  it("imports rows past this workspace's limits and warns about them", () => {
    const root = tempWorkspace();
    cli(root, "init");
    cli(root, "card", "add", "Ordinary card");
    const dump = join(root, "limits.json");
    cli(root, "db", "export", dump);

    // Edit the dump to create a row normal write validation would reject.
    const parsed = JSON.parse(readFileSync(dump, "utf-8")) as {
      tables: { card: Record<string, unknown>[]; scope: Record<string, unknown>[] };
    };
    parsed.tables.card[0].content = "x".repeat(200_001);
    parsed.tables.card[0].pos_x = 999_999;
    parsed.tables.scope.push({ id: "wide-scope", name: "n".repeat(300) });
    writeFileSync(dump, JSON.stringify(parsed), "utf-8");

    const result = runCli(root, "db", "import", dump, "--force");
    // Verify successful import and retained rows despite limit warnings.
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Database imported: ${dump}`);
    expect(result.stdout).toContain("card: 1");

    expect(result.stderr).toContain("Warning: card: 1 card longer than this workspace's");
    expect(result.stderr).toContain("Warning: card: 1 card positioned outside this workspace's");
    expect(result.stderr).toContain("Warning: 1 name longer than the 255-character limit");

    // Verify that the imported card remains readable.
    const doctor = runCli(root, "doctor");
    expect(doctor.stdout).toContain("✗  Rows within workspace limits");
  }, 30_000);

  it("says nothing about a dump that is within every limit", () => {
    const root = tempWorkspace();
    cli(root, "init");
    cli(root, "card", "add", "Ordinary card");
    const dump = join(root, "within-limits.json");
    cli(root, "db", "export", dump);

    const result = runCli(root, "db", "import", dump, "--force");
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("Warning:");
  }, 30_000);
});
