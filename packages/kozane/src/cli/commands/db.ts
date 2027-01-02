import { resolve } from "node:path";
import { basename } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { requireWorkspace } from "../lib/workspace.js";
import { dbPath, dbUrl } from "../lib/config.js";
import {
  backupDb,
  getMigrationStatus,
  listBackups,
  migrationStatusMessage,
  restoreDb,
  runMigrations,
  type MigrationStatus,
} from "../lib/db.js";
import {
  dumpImportWarning,
  dumpLimitWarnings,
  exportDbJson,
  hasDbJsonRows,
  importDbJsonWithResult,
  stringifyDbJson,
} from "../lib/db-json.js";
import { canvasBoundsForRoot } from "../../lib/server/canvas.js";
import { contentMaxForRoot } from "../../lib/server/content-limit.js";
import { activeServerProcess } from "../../lib/server/runtime-state.js";
import { openDb } from "../../db/client.js";
import { assertNoWorkspaceLinks } from "../../lib/server/workspace-links.js";
import { errorMessage } from "../../lib/error-message.js";
import { resumeServiceWorkspaceEnrollment } from "../../lib/server/service-database.js";
import { repairInventoriesWithActions } from "../lib/inventory-repair-action.js";
import { printInventoryRepair, repairChanged } from "./inventory.js";
import { allCardIds } from "../lib/card-refs.js";
import { createServiceContext } from "../../services/context.js";

// Use `dbUrl` for the persistent workspace database. Migrations, backups, and restores must
// target that file even while a `kozane open --memory` session is running.

type DbExportOptions = {
  pretty?: boolean;
};

type DbImportOptions = {
  force?: boolean;
  allowAbsolutePaths?: boolean;
};

export async function dbStatus(): Promise<void> {
  const { root } = requireWorkspace();
  const status = await getMigrationStatus(dbUrl(resolve(root)));
  console.log(migrationStatusMessage(status));

  if (status.state !== "current") process.exit(1);
}

export async function dbMigrate(): Promise<void> {
  const { root } = requireWorkspace();
  const workspaceRoot = resolve(root);
  const url = dbUrl(workspaceRoot);
  try {
    // Opening the migrated workspace would be refused, so leave it untouched.
    assertNoWorkspaceLinks(url);
  } catch (e) {
    console.error(errorMessage(e));
    process.exit(1);
  }
  const status = await getMigrationStatus(url);

  if (status.state === "current") {
    await resumeServiceWorkspaceEnrollment(url, workspaceRoot);
    console.log("Database is already current.");
    console.log(migrationStatusMessage(status));
    return;
  }

  if (status.state === "missing") {
    console.error(`Database file is missing: ${dbPath(workspaceRoot)}`);
    process.exit(1);
  }

  if (status.state === "unknown") {
    console.error("Cannot determine database migration status.");
    console.error(migrationStatusMessage(status));
    process.exit(1);
  }

  // Migrating a gapped database would record the newest migration on top of a schema
  // that never received the skipped ones, hiding the damage instead of repairing it.
  if (status.state === "gapped") {
    console.error("Database migration history has gaps; refusing to migrate.");
    console.error(migrationStatusMessage(status));
    process.exit(1);
  }

  // Stop the server before migrating so it cannot query the database while the schema changes.
  const server = activeServerProcess(workspaceRoot);
  if (server) {
    console.error(`Refusing to migrate while Kozane server process ${server.pid} is running.`);
    console.error("Stop the server, then run the migration again.");
    process.exit(1);
  }

  let backupPath: string;
  try {
    backupPath = await backupDb(workspaceRoot);
  } catch (e) {
    console.error("Failed to create database backup.");
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }

  console.log(`Backup created: ${backupPath}`);

  try {
    await runMigrations(url);
    await resumeServiceWorkspaceEnrollment(url, workspaceRoot);
  } catch (e) {
    console.error("Migration failed.");
    console.error(e instanceof Error ? e.message : String(e));
    console.error(`Backup remains at: ${backupPath}`);
    process.exit(1);
  }

  const nextStatus = await getMigrationStatus(url);
  console.log("Database migrated.");
  console.log(migrationStatusMessage(nextStatus));
}

function requireCurrentStatus(status: MigrationStatus): void {
  if (status.state === "current") return;

  console.error("Database must be current before JSON export/import.");
  console.error(migrationStatusMessage(status));
  if (status.state === "pending") console.error("\nRun: kozane db migrate");
  process.exit(1);
}

export async function dbExport(file?: string, options: DbExportOptions = {}): Promise<void> {
  const { root } = requireWorkspace();
  const workspaceRoot = resolve(root);
  const url = dbUrl(workspaceRoot);
  const status = await getMigrationStatus(url);
  requireCurrentStatus(status);

  const dump = await exportDbJson(url, {
    applied: status.state !== "unknown" ? (status.applied?.tag ?? null) : null,
    latest: status.latest?.tag ?? null,
  });
  const json = stringifyDbJson(dump, options.pretty ?? true);
  // The file is still written, because its contents are complete. Standard output carries JSON.
  const warning = dumpImportWarning(dump);
  if (warning) console.error(`Warning: ${warning}`);

  if (file) {
    const target = resolve(file);
    writeFileSync(target, json, "utf-8");
    console.log(`Database exported: ${target}`);
    return;
  }

  process.stdout.write(json);
}

export async function dbImport(file: string, options: DbImportOptions = {}): Promise<void> {
  const { root } = requireWorkspace();
  const workspaceRoot = resolve(root);
  const url = dbUrl(workspaceRoot);
  const status = await getMigrationStatus(url);
  requireCurrentStatus(status);

  let parsed: unknown;
  const source = resolve(file);
  try {
    parsed = JSON.parse(readFileSync(source, "utf-8"));
  } catch (e) {
    console.error(`Failed to read JSON import file: ${source}`);
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }

  if (!options.force && (await hasDbJsonRows(url))) {
    console.error("Database is not empty; refusing to import without --force.");
    console.error("Run: kozane db import <file> --force");
    process.exit(1);
  }

  let backupPath: string;
  try {
    backupPath = await backupDb(workspaceRoot);
  } catch (e) {
    console.error("Failed to create database backup.");
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }

  try {
    const imported = await importDbJsonWithResult(url, parsed, {
      allowAbsolutePaths: options.allowAbsolutePaths,
      repair: "inventories",
    });
    console.log(`Backup created: ${backupPath}`);
    console.log(`Database imported: ${source}`);
    for (const [table, count] of Object.entries(imported.counts)) {
      const ignored =
        imported.ignoredLocalCounts[table as keyof typeof imported.ignoredLocalCounts];
      const attached = table === "taskspace_local" ? imported.attachedTaskspaces : 0;
      console.log(
        ignored === undefined
          ? `${table}: ${count}`
          : `${table}: ${attached ? `${attached} attached, existing rows preserved` : "preserved"} (${ignored} incoming ${ignored === 1 ? "row" : "rows"} ignored)`,
      );
    }
    if (imported.missingImages) console.warn(`Warning: ${imported.missingImages}`);
    // Report limit warnings after the import commits. `dumpLimitWarnings` explains why imports
    // retain rows that exceed local policy. `kozane doctor` can report the same conditions
    // later.
    const warnings = dumpLimitWarnings(parsed, {
      contentMax: contentMaxForRoot(workspaceRoot),
      ...canvasBoundsForRoot(workspaceRoot),
    });
    for (const warning of warnings) console.warn(`Warning: ${warning}`);
    // Enrolled imports already repaired inside their captured group. Legacy imports
    // keep the separate repair transaction for overlapping stored cards.
    const { db, close } = await openDb(url);
    try {
      const repair =
        imported.repair ??
        (
          await repairInventoriesWithActions({
            db,
            context: createServiceContext(),
          })
        ).repair;
      if (repairChanged(repair)) {
        console.log("Inventories repaired:");
        printInventoryRepair(repair, await allCardIds(db));
      }
    } finally {
      close();
    }
  } catch (e) {
    console.error("Import failed.");
    console.error(e instanceof Error ? e.message : String(e));
    console.error(`Backup remains at: ${backupPath}`);
    process.exit(1);
  }
}

export async function dbRestore(file?: string): Promise<void> {
  const { root } = requireWorkspace();
  const workspaceRoot = resolve(root);
  const server = activeServerProcess(workspaceRoot);
  if (server) {
    console.error(`Refusing to restore while Kozane server process ${server.pid} is running.`);
    console.error("Stop the server, then run the restore again.");
    process.exit(1);
  }

  let backupPath: string;

  if (file) {
    backupPath = resolve(file);
    if (!existsSync(backupPath)) {
      console.error(`Backup file not found: ${backupPath}`);
      process.exit(1);
    }
  } else {
    const backups = listBackups(workspaceRoot);
    if (backups.length === 0) {
      console.error("No backups found in .kozane/backups/");
      console.error("Run: kozane db migrate  (creates a backup before migrating)");
      process.exit(1);
    }
    backupPath = backups[backups.length - 1];
    console.log("Available backups:");
    for (const b of backups) {
      const marker = b === backupPath ? " ← most recent" : "";
      console.log(`  ${basename(b)}${marker}`);
    }
    console.log();
  }

  const current = dbPath(workspaceRoot);
  if (existsSync(current)) {
    try {
      const safety = await backupDb(workspaceRoot);
      console.log(`Current database backed up: ${safety}`);
    } catch {
      // The current db may be corrupted, so proceed anyway.
    }
  }

  try {
    await restoreDb(backupPath, current);
  } catch (e) {
    console.error("Restore failed; the current database was left unchanged.");
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
  console.log(`Restored: ${backupPath}`);
}
