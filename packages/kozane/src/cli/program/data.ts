/** Database and taskspace commands. */
import { Command } from "commander";

import { taskspaceScan, taskspaceCreate, taskspaceList } from "../commands/taskspace.js";
import { taskspaceRecover } from "../commands/taskspace-recover.js";
import { taskspaceAbandon } from "../commands/taskspace-abandon.js";
import { taskspaceAttach } from "../commands/taskspace-attach.js";
import { dbExport, dbImport, dbMigrate, dbRestore, dbStatus } from "../commands/db.js";
import { imageUploads, imageRecover, imageAbandon } from "../commands/image-upload.js";
import {
  dbRecoveryInspect,
  dbRecoveryActivate,
  dbRecoveryHistory,
  dbRecoveryOrigin,
} from "../commands/recovery.js";

export function registerDataCommands(program: Command): void {
  const image = program.command("image").description("Image upload recovery");
  image
    .command("uploads")
    .description("List unfinished local image uploads")
    .option("--all", "Include completed and abandoned upload records")
    .action((opts) => imageUploads(opts));
  image
    .command("recover <filename>")
    .description("Inspect an image upload without repeating filesystem work")
    .option("--apply", "Confirm verified upload metadata without changing files")
    .action((filename, opts) => imageRecover(filename, opts));
  image
    .command("abandon <filename>")
    .description("Preview release of a reviewed image upload pin")
    .requiredOption("--reason <reason>", "Record why upload tracking can be abandoned")
    .option("--apply", "Release this upload pin while retaining its evidence")
    .action((filename, opts) => imageAbandon(filename, opts));
  const db = program.command("db").description("Database management");

  db.command("status")
    .description("Show workspace database migration status")
    .action(() => dbStatus());

  db.command("migrate")
    .description("Back up and migrate the workspace database")
    .action(() => dbMigrate());

  db.command("export [file]")
    .description("Export workspace database data as JSON")
    .option("--compact", "Write compact JSON instead of formatted JSON")
    .action((file, opts) => dbExport(file, { pretty: !opts.compact }));

  db.command("import <file>")
    .description("Import workspace database data from JSON")
    .option("--force", "Replace existing workspace database data")
    .option(
      "--allow-absolute-paths",
      "Accept taskspaces whose directories are outside the workspace",
    )
    .action((file, opts) => dbImport(file, opts));

  db.command("restore [file]")
    .description("Restore database from a backup (defaults to most recent)")
    .action((file) => dbRestore(file));

  const recovery = db.command("recovery").description("Staged recovery inspection and activation");
  recovery
    .command("inspect <expectations>")
    .description("Verify staged recovery progress using independently trusted expectations")
    .option("--json", "Print a compact progress summary as JSON")
    .action((file, opts) => dbRecoveryInspect(file, opts));
  recovery
    .command("history <expectations> <rootId>")
    .description("Inspect retained root history and its selected effect sets")
    .option("--json", "Print root metadata and effect-set summaries as JSON")
    .action((file, rootId, opts) => dbRecoveryHistory(file, rootId, opts));
  recovery
    .command("origin <expectations> <originExpectations>")
    .description("Match retained origin history against independently trusted request expectations")
    .option("--json", "Print matching origin metadata and effect-set summaries as JSON")
    .action((file, originFile, opts) => dbRecoveryOrigin(file, originFile, opts));
  recovery
    .command("activate <expectations>")
    .description("Activate canonical capture from independently trusted staged recovery")
    .requiredOption("--apply", "Commit verified recovery history, bookkeeping and activation")
    .option("--json", "Print progress and phase changes as JSON")
    .action((file, opts) => dbRecoveryActivate(file, opts));

  const taskspace = program.command("taskspace").description("Taskspace management");

  taskspace
    .command("list")
    .description("List every taskspace in the workspace with its namespace and scope")
    .option("--namespace <namespaceId>", "Show only the taskspaces this namespace's board draws")
    .action((opts) => taskspaceList(opts));

  taskspace
    .command("scan")
    .description("Scan filesystem for taskspaces (dry run by default)")
    .option("--apply", "Write changes to the database")
    .option("--reattach", "Re-link orphan taskspaces found on disk (requires --apply)")
    .option("--cleanup", "Delete DB records for missing taskspaces (requires --apply)")
    .option(
      "--namespace <namespaceId>",
      "Namespace for reattached taskspaces (default: each marker's namespace, or the workspace default if it was deleted; requires --reattach)",
    )
    .action((opts) => taskspaceScan(opts));

  taskspace
    .command("recover <operationId>")
    .description("Inspect a local filesystem operation (read-only by default)")
    .option("--apply", "Finish verified database changes without changing files")
    .action((operationId, opts) => taskspaceRecover(operationId, opts));

  taskspace
    .command("abandon <operationId>")
    .description("Preview abandonment of a reviewed local filesystem operation")
    .requiredOption("--reason <reason>", "Record why tracking can be abandoned")
    .option("--apply", "Mark abandoned while retaining evidence and leaving files unchanged")
    .action((operationId, opts) => taskspaceAbandon(operationId, opts));

  taskspace
    .command("attach <taskspaceId>")
    .description(
      "Attach a local directory to an existing taskspace without changing its shared record",
    )
    .requiredOption(
      "--dir <path>",
      "Directory to create or adopt (relative to the current directory)",
    )
    .option(
      "--namespace <namespaceId>",
      "Require the taskspace to belong to this namespace ID or short ID",
    )
    .action((taskspaceId, opts) => taskspaceAttach(taskspaceId, opts));

  taskspace
    .command("create <name>")
    .description("Create a new taskspace")
    .option(
      "--scope <scopeId>",
      "Attach to a scope ID or short ID (required unless --no-scope is given)",
    )
    .option("--no-scope", "Create without a scope")
    .option(
      "--namespace <namespaceId>",
      "Namespace ID or short ID (required when workspace has multiple namespaces)",
    )
    .option(
      "--dir <path>",
      "Target directory (default: set by taskspace.defaultDir, namespaceDirs and namespacePaths; " +
        "with the defaults, <workspaceRoot>/taskspaces/<namespace>/<name>)",
    )
    .action((name, opts) => taskspaceCreate(name, opts));
}
