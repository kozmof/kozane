import {
  claimRecordedTaskspace,
  TaskspaceClaimError,
} from "../../lib/server/taskspace-service/claim.js";
import { existsSync, realpathSync } from "node:fs";
import { rewriteTaskspaceMarkerNamespace } from "../../lib/server/taskspace-service/marker.js";
import { LocalOperationError } from "../../lib/server/taskspace-service/journal-operation.js";
import { errorMessage } from "../../lib/error-message.js";
import { basename, dirname, join, resolve, isAbsolute } from "node:path";
import {
  claimableDirectory,
  enclosingRecordedTaskspace,
  enclosingTaskspaceDir,
} from "../../lib/server/taskspace-directory.js";
import { TaskspaceFilesError } from "../../lib/server/taskspace-files.js";
import { storedLocation } from "../../lib/server/taskspace-path.js";
import { runWorkspaceCommand } from "../lib/workspace-command.js";
import type { WorkspaceConfig } from "../lib/config.js";
import type { DB } from "../../db/tx.js";
import {
  scanTaskspaces,
  diffTaskspaces,
  resolveTaskspacePath,
  TASKSPACE_MARKER_FILE,
} from "../lib/taskspace-scan.js";
import { taskspaceTable, scopeTable } from "../../db/schema.js";
import { resolveShortId, shortId } from "../lib/short-id.js";
import { pickNamespaceId, resolveNamespaceId } from "../lib/namespace-selection.js";
import {
  getAllTaskspaces,
  getTaskspacesInNamespace,
  updateTaskspaceLocation,
  updateTaskspaceLocationInTx,
} from "../../db/api/taskspace.js";
import { getAllNamespaces } from "../../db/api/namespace.js";
import { taskspaceParentDir } from "../../lib/taskspace-location.js";
import { isStrictlyInside } from "../../lib/server/fs-paths.js";
import { getAllScopes } from "../../db/api/scope.js";
import { taskspaceNameIssue } from "../../lib/constants.js";
import { createServiceContext } from "../../services/context.js";
import { pruneTaskspaceWithActions } from "../lib/taskspace-prune-action.js";
import { reattachTaskspaceWithActions } from "../lib/taskspace-reattach-action.js";

// ─── taskspace scan ────────────────────────────────────────────────────────────────

function formatAge(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

type ScanOptions = { apply?: boolean; reattach?: boolean; cleanup?: boolean; namespace?: string };

export async function taskspaceScan(options: ScanOptions = {}): Promise<void> {
  if (options.reattach && !options.apply) {
    console.error("Error: --reattach requires --apply");
    process.exit(1);
  }
  if (options.namespace && !options.reattach) {
    console.error("Error: --namespace requires --reattach");
    process.exit(1);
  }
  if (options.cleanup && !options.apply) {
    console.error("Error: --cleanup requires --apply");
    process.exit(1);
  }

  await runWorkspaceCommand(async ({ db, root, config }) => {
    // Scanned directories are real paths, so compare and store them against the real root.
    await scanWithin(db, realpathSync(root), config, options);
  });
}

async function scanWithin(
  db: DB,
  root: string,
  config: WorkspaceConfig,
  options: ScanOptions,
): Promise<void> {
  // Resolve `--namespace` before any update below, so a typo fails before anything is written.
  const namespaces = await getAllNamespaces({ db });
  const namespaceIds = namespaces.map(({ id }) => id);
  const requestedNamespace =
    options.reattach && options.namespace
      ? pickNamespaceId(namespaces, options.namespace)
      : undefined;

  const searchRoots = config.taskspace.searchRoots.map((r) => (isAbsolute(r) ? r : join(root, r)));

  const found = scanTaskspaces(searchRoots);
  const dbRecords = await getAllTaskspaces({ db });
  const taskspaceIds = [
    ...new Set([...dbRecords.map(({ id }) => id), ...found.map(({ taskspaceId }) => taskspaceId)]),
  ];
  const diff = diffTaskspaces(found, dbRecords, root);

  let updated = 0;
  let deleted = 0;

  const movedIds = new Set(diff.moved.map(({ record }) => record.id));
  const orphanIds = new Set(diff.orphans.map((taskspace) => taskspace.taskspaceId));
  const recordById = new Map(dbRecords.map((r) => [r.id, r]));
  const now = Date.now();
  for (const taskspace of found) {
    if (movedIds.has(taskspace.taskspaceId) || orphanIds.has(taskspace.taskspaceId)) continue;
    const record = recordById.get(taskspace.taskspaceId);
    const seenSuffix = record?.lastSeenAt
      ? `  (last seen ${formatAge(now - record.lastSeenAt.getTime())} ago)`
      : "  (never seen)";
    console.log(
      `  ok      ${shortId(taskspace.taskspaceId, taskspaceIds)}  ${taskspace.path}${seenSuffix}`,
    );
    if (options.apply) {
      await updateTaskspaceLocation({
        db,
        taskspaceId: taskspace.taskspaceId,
        lastSeenAt: new Date(),
      });
    }
  }

  for (const { record, scanned } of diff.moved) {
    console.log(`  moved   ${shortId(record.id, taskspaceIds)}`);
    const oldAbsolute = record.path
      ? (resolveTaskspacePath(record.path, record.pathKind, root) ?? "(invalid path)")
      : "(none)";
    console.log(`    old: ${oldAbsolute}`);
    console.log(`    new: ${scanned.path}`);
    if (options.apply) {
      const { pathKind, storedPath } = storedLocation(root, scanned.path);
      await updateTaskspaceLocation({
        db,
        taskspaceId: record.id,
        path: storedPath,
        pathKind,
        lastSeenAt: new Date(),
      });
      updated++;
    }
  }

  const existingNamespaces = new Set(namespaceIds);
  // Picked from the list above, only when an orphan's namespace has been deleted.
  const workspaceDefault = () => pickNamespaceId(namespaces);

  let failed = 0;
  for (const taskspace of diff.orphans) {
    console.log(`  orphan  ${shortId(taskspace.taskspaceId, taskspaceIds)}  ${taskspace.path}`);
    if (options.apply && options.reattach) {
      try {
        const placement = reattachNamespace(taskspace.namespaceId, {
          requested: requestedNamespace,
          existing: existingNamespaces,
          workspaceDefault,
        });
        const { pathKind, storedPath } = storedLocation(root, taskspace.path);
        await reattachTaskspaceWithActions({
          db,
          context: createServiceContext(),
          taskspaceId: taskspace.taskspaceId,
          input: { namespaceId: placement.namespaceId ?? null, name: basename(taskspace.path) },
          completeLocal: async (tx) => {
            await updateTaskspaceLocationInTx({
              db: tx,
              taskspaceId: taskspace.taskspaceId,
              path: storedPath,
              pathKind,
              lastSeenAt: new Date(),
            });
          },
        });
        if (
          placement.namespaceId === taskspace.namespaceId ||
          placement.namespaceId === undefined
        ) {
          console.log(`    → reattached`);
        } else {
          const target = namespaces.find(({ id }) => id === placement.namespaceId);
          const label = `"${target?.name ?? placement.namespaceId}"`;
          console.log(
            placement.reason === "missing"
              ? `    → reattached to namespace ${label} (its namespace ` +
                  `${shortId(taskspace.namespaceId, [...namespaceIds, taskspace.namespaceId])} ` +
                  `no longer exists)`
              : `    → reattached to namespace ${label}`,
          );
          // Match the marker to the saved record so a later reattach uses the same namespace.
          // Report marker write failures as warnings because the record is already saved.
          try {
            await rewriteTaskspaceMarkerNamespace(
              db,
              root,
              taskspace.path,
              taskspace.taskspaceId,
              placement.namespaceId,
            );
          } catch (e) {
            const recovery =
              e instanceof LocalOperationError && !e.settled
                ? ` Inspect with kozane taskspace recover ${e.operationId}.`
                : "";
            console.log(
              `    ! could not update ${TASKSPACE_MARKER_FILE}: ${errorMessage(e)}${recovery}`,
            );
          }
        }
        updated++;
      } catch (e) {
        // Report it and keep going, so one bad orphan does not block the rest.
        console.log(`    → not reattached: ${errorMessage(e)}`);
        failed++;
      }
    }
  }

  for (const record of diff.missing) {
    const absolutePath = record.path
      ? (resolveTaskspacePath(record.path, record.pathKind, root) ?? "(invalid path)")
      : "(no path)";
    console.log(`  missing ${shortId(record.id, taskspaceIds)}  ${absolutePath}`);
    if (options.apply && options.cleanup) {
      await pruneTaskspaceWithActions({
        db,
        context: createServiceContext(),
        taskspaceId: record.id,
      });
      console.log(`    → deleted`);
      deleted++;
    }
  }

  if (!options.apply) {
    const hints: string[] = [];
    if (diff.moved.length > 0)
      hints.push(`  taskspace scan --apply             update ${diff.moved.length} moved path(s)`);
    if (diff.orphans.length > 0)
      hints.push(`  taskspace scan --apply --reattach  reattach ${diff.orphans.length} orphan(s)`);
    if (diff.missing.length > 0)
      hints.push(
        `  taskspace scan --apply --cleanup   delete ${diff.missing.length} missing record(s)`,
      );
    if (hints.length > 0) {
      console.log(`\nTo apply changes, run:`);
      hints.forEach((h) => console.log(h));
    } else {
      console.log(`\nScan complete. Nothing to apply.`);
    }
  } else {
    const parts = [`${updated} updated`];
    if (options.cleanup) parts.push(`${deleted} deleted`);
    if (failed > 0) parts.push(`${failed} failed`);
    console.log(`\nScan complete. ${parts.join(", ")}.`);
    if (failed > 0) process.exitCode = 1;
  }
}

type Placement = {
  /** Undefined leaves the taskspace in no namespace, so every board draws it. */
  namespaceId: string | undefined;
  /**
   * `marker`: the marker's namespace, which still exists. `none`: the marker names no
   * namespace. `requested`: `--namespace`. `missing`: the marker's namespace was deleted.
   */
  reason: "marker" | "none" | "requested" | "missing";
};

/**
 * Which namespace a reattached taskspace joins.
 *
 * - `--namespace` wins when given.
 * - Otherwise the marker's namespace, when it still exists. An empty one, written for a
 *   taskspace created with no namespace, stays empty.
 * - A marker naming a deleted namespace falls back to the workspace default. Inserting the
 *   deleted ID would break the foreign key and stop the whole scan.
 */
function reattachNamespace(
  markerNamespaceId: string,
  {
    requested,
    existing,
    workspaceDefault,
  }: {
    requested: string | undefined;
    existing: ReadonlySet<string>;
    /** The workspace's default namespace. Throws when there is none. */
    workspaceDefault: () => string;
  },
): Placement {
  if (requested) return { namespaceId: requested, reason: "requested" };
  if (!markerNamespaceId) return { namespaceId: undefined, reason: "none" };
  if (existing.has(markerNamespaceId)) return { namespaceId: markerNamespaceId, reason: "marker" };
  try {
    return { namespaceId: workspaceDefault(), reason: "missing" };
  } catch (e) {
    const why = errorMessage(e);
    throw new Error(
      `its namespace no longer exists and no default is set (${why}). ` +
        `Pass --namespace <id> to choose one.`,
      { cause: e },
    );
  }
}

// ─── taskspace create ──────────────────────────────────────────────────────────────

type CreateOptions = { scope?: string | false; namespace?: string; dir?: string };

export async function taskspaceCreate(name: string, options: CreateOptions = {}): Promise<void> {
  if (options.scope === undefined) {
    console.error("Error: --scope <scopeId> is required. Use --no-scope to create without one.");
    process.exit(1);
  }
  await runWorkspaceCommand(async ({ db, root, config }) => {
    // Let the command wrapper report resolver errors consistently.
    const scopeId =
      typeof options.scope === "string"
        ? resolveShortId(
            options.scope,
            (await db.select({ id: scopeTable.id }).from(scopeTable)).map(({ id }) => id),
            "Scope",
          )
        : undefined;

    // The name becomes the directory only without `--dir`, so only then must it be one plain
    // path segment.
    const nameIssue = options.dir ? null : taskspaceNameIssue(name);
    if (nameIssue) {
      console.error(`Error: ${nameIssue}. Use --dir to choose the directory yourself.`);
      process.exit(1);
    }
    // Loaded once: to pick the namespace, and to name and keep apart its folder.
    const namespaces = await getAllNamespaces({ db });
    const namespaceId = pickNamespaceId(namespaces, options.namespace);

    // Inside the workspace the markers on disk decide; outside it, such as with an absolute
    // defaultDir, the records do.
    const enclosingOf = async (dir: string) =>
      isStrictlyInside(resolve(root), dir)
        ? enclosingTaskspaceDir(root, dirname(dir))
        : enclosingRecordedTaskspace(root, dir, await getAllTaskspaces({ db }));

    // Record the real path. A symlink the user names with `--dir` is followed, inside or outside
    // the workspace, and Kozane never owns that directory.
    const claimable = (dir: string, parentsInside: boolean) => {
      try {
        return claimableDirectory({ workspaceRoot: root, dir, adoptExisting: true, parentsInside });
      } catch (e) {
        if (!(e instanceof TaskspaceFilesError)) throw e;
        console.error("Failed to initialize taskspace directory.");
        console.error(`${errorMessage(e)}. Use --dir to choose the directory yourself.`);
        process.exit(1);
      }
    };

    let targetDir: string;
    if (options.dir) {
      targetDir = claimable(resolve(options.dir), false);
      // The user chose the directory, so it is allowed, but say so. Neither directory is lost:
      // Kozane never moves or deletes a directory that holds another taskspace.
      const enclosing = await enclosingOf(targetDir);
      if (enclosing)
        console.error(
          `Warning: ${targetDir} is inside the taskspace at ${enclosing}. Kozane will not ` +
            "move or delete that taskspace's directory while this one is in it.",
        );
    } else {
      // An ambiguous `namespacePaths` key throws, and the command wrapper reports it.
      const { defaultDir, namespaceDirs, namespacePaths } = config.taskspace;
      const parentDir = taskspaceParentDir({
        defaultDir,
        namespaceDirs,
        namespacePaths,
        namespaceId,
        namespaces,
      });
      const configured = resolve(root, parentDir, name);
      // Where Kozane picked a directory inside the workspace, refuse a parent that leads outside
      // through a symlink, as the browser does. The path would be stored relative to the
      // workspace while the directory lives elsewhere.
      targetDir = claimable(configured, isStrictlyInside(resolve(root), configured));
      // Never inside another taskspace's directory, which deleting that taskspace would
      // remove. The browser refuses the same.
      const enclosing = await enclosingOf(targetDir);
      if (enclosing) {
        console.error(
          `Error: ${targetDir} would be inside the taskspace at ${enclosing}. Move that ` +
            "taskspace, change taskspace.defaultDir or taskspace.namespacePaths, or use --dir.",
        );
        process.exit(1);
      }
    }
    // Make the folders as the browser does, which checks the parents again.
    const checkParents = !options.dir && isStrictlyInside(resolve(root), targetDir);

    if (existsSync(targetDir)) {
      const existingMarker = join(targetDir, TASKSPACE_MARKER_FILE);
      if (existsSync(existingMarker)) {
        console.error(`Directory already contains a Kozane taskspace: ${targetDir}`);
        process.exit(1);
      }
    }

    const { pathKind, storedPath } = storedLocation(root, targetDir);

    let id: string;
    try {
      id = await claimRecordedTaskspace(
        { db, namespaceId, scopeId, name, path: storedPath, pathKind, lastSeenAt: new Date() },
        {
          workspaceRoot: root,
          targetDir,
          adoptExisting: true,
          parentsInside: checkParents,
          ownIfCreated: !options.dir,
        },
        { name, scopeId: scopeId ?? null, exact: true },
      );
    } catch (failure) {
      if (!(failure instanceof TaskspaceClaimError)) throw failure;
      if (failure.phase === "attach" || failure.cause instanceof AggregateError) {
        console.error(
          "Directory creation needs recovery. Run 'kozane doctor' before creating it again.",
        );
        process.exit(1);
      }
      const e = failure.cause;
      console.error("Failed to initialize taskspace directory.");
      const outside = e instanceof TaskspaceFilesError && e.reason === "invalid-path";
      console.error(
        outside
          ? `${errorMessage(e)}. Use --dir to choose the directory yourself.`
          : errorMessage(e),
      );
      process.exit(1);
    }

    console.log(`Taskspace created.`);
    const taskspaceIds = (await db.select({ id: taskspaceTable.id }).from(taskspaceTable)).map(
      ({ id }) => id,
    );
    console.log(`  id   : ${shortId(id, taskspaceIds)}`);
    console.log(`  name : ${name}`);
    console.log(`  path : ${targetDir}`);
  });
}

// ─── taskspace list ────────────────────────────────────────────────────────────────

export type TaskspaceListOptions = { namespace?: string };

/**
 * List taskspaces with their namespace and scope across the workspace. `--namespace` applies
 * the board's visibility rule, including unplaced rows.
 */
export async function taskspaceList(options: TaskspaceListOptions = {}): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    // Resolve short IDs against all workspace taskspaces so `--namespace` does not change them.
    const all = await getAllTaskspaces({ db });
    const taskspaceIds = all.map(({ id }) => id);

    const namespaceId = options.namespace ? await resolveNamespaceId(db, options.namespace) : null;
    const taskspaces = namespaceId ? await getTaskspacesInNamespace({ db, namespaceId }) : all;
    if (taskspaces.length === 0) {
      console.log(namespaceId ? "No taskspaces found in this namespace." : "No taskspaces found.");
      return;
    }

    const namespaceNameById = new Map(
      (await getAllNamespaces({ db })).map((namespace) => [namespace.id, namespace.name]),
    );
    const scopeNameById = new Map(
      (await getAllScopes({ db })).map((scope) => [scope.id, scope.name]),
    );

    for (const taskspace of taskspaces) {
      // An em dash denotes no assignment. Unplaced taskspaces appear on every board, while
      // unscoped taskspaces gather no cards.
      const namespace = taskspace.namespaceId
        ? (namespaceNameById.get(taskspace.namespaceId) ?? taskspace.namespaceId)
        : "—";
      const scope = taskspace.scopeId
        ? (scopeNameById.get(taskspace.scopeId) ?? taskspace.scopeId)
        : "—";
      const path = taskspace.path
        ? (resolveTaskspacePath(taskspace.path, taskspace.pathKind, root) ?? "(invalid path)")
        : "(no path)";
      console.log(
        `${shortId(taskspace.id, taskspaceIds)}  ${taskspace.name || "(unnamed)"}  ${namespace}  ${scope}  ${path}`,
      );
    }
  });
}
