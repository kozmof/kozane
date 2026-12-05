import { prepareManagedTaskspaceRenameAction } from "../../../db/managed-taskspace-rename-action.js";
import { prepareManagedTaskspaceRemovalAction } from "../../../db/managed-taskspace-removal-action.js";
import { createServiceContext } from "../../../db/database.js";
/** Finish verified database publication after completed directory work. Never repeat disk work. */
import { and, eq, isNull } from "drizzle-orm";
import { withReadTx, withTx, type DB, type ReadTx, type Tx } from "../../../db/database.js";
import { getNamespace } from "../../../db/api/namespace.js";
import { updateTaskspaceLocationInTx } from "../../../db/api/taskspace.js";
import { localFileOperationTable } from "../../../db/schema.js";
import { inspectTaskspaceDirectoryOperation } from "../taskspace-directory-operations.js";
import {
  readDirectorySnapshot,
  readDirectoryAttachment,
  sameDirectorySnapshot,
  verifyDirectoryPublication,
  type DirectorySnapshot,
  type DirectoryAttachment,
} from "./directory-state.js";
import { oneAtATime } from "./queue.js";
import { requireReviewedRecovery } from "./reviewed-operation.js";

type Operation = typeof localFileOperationTable.$inferSelect;
type Before = DirectorySnapshot;
type Intent = { before: Before } & (
  | { operation: "remove" }
  | { operation: "move"; name: string; targetPath: string }
  | { operation: "layout"; targetPath: string }
);

function intentIdentity(operation: Operation) {
  return and(
    eq(localFileOperationTable.id, operation.id),
    eq(localFileOperationTable.kind, "taskspace.directory"),
    eq(localFileOperationTable.version, 1),
    eq(localFileOperationTable.taskspaceId, operation.taskspaceId),
    eq(localFileOperationTable.namespaceId, operation.namespaceId),
    eq(localFileOperationTable.path, operation.path),
    eq(localFileOperationTable.pathKind, operation.pathKind),
    eq(localFileOperationTable.intent, operation.intent),
    eq(localFileOperationTable.createdAt, operation.createdAt),
  );
}

function diskIssue(operation: Operation, intent: Intent, root: string) {
  const observation = inspectTaskspaceDirectoryOperation(operation, root);
  return observation === (intent.operation === "remove" ? "source-absent" : "target-only")
    ? null
    : `Directory work is not verified as complete: ${observation}`;
}

/** Disk inspection separately validates paths, marker identity and the complete intent shape. */
function recoveryIntent(operation: Operation): Intent | null {
  try {
    const intent = JSON.parse(operation.intent);
    const before = intent?.before;
    if (!before || typeof before !== "object" || Array.isArray(before)) return null;
    const fields = [
      "id",
      "namespaceId",
      "scopeId",
      "name",
      "path",
      "pathKind",
      "createdAt",
      "updatedAt",
    ];
    if (
      Object.keys(before).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(before, field)) ||
      before.id !== operation.taskspaceId ||
      before.path !== operation.path ||
      before.pathKind !== "workspace_relative" ||
      (before.namespaceId !== null && before.namespaceId !== operation.namespaceId) ||
      (before.scopeId !== null && typeof before.scopeId !== "string") ||
      typeof before.name !== "string" ||
      !Number.isSafeInteger(before.createdAt) ||
      !Number.isSafeInteger(before.updatedAt)
    )
      return null;
    switch (intent.operation) {
      case "remove":
        return intent as Intent;
      case "move":
        if (typeof intent.name !== "string") return null;
      // fall through: both move forms require a recorded destination.
      case "layout":
        return typeof intent.targetPath === "string" ? (intent as Intent) : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

async function inspect(db: ReadTx | Tx, root: string, operationId: string) {
  const operation = await db
    .select()
    .from(localFileOperationTable)
    .where(eq(localFileOperationTable.id, operationId))
    .get();
  if (!operation) throw new Error("Local directory operation not found");
  if (operation.kind !== "taskspace.directory")
    throw new Error("This operation is not a directory mutation");
  if (operation.state === "abandoned") throw new Error("This directory operation was abandoned");
  const blocked = (reason: string) => ({
    operation,
    status: "blocked" as const,
    reason,
    intent: null,
  });
  if (operation.state === "confirmed")
    return { operation, status: "already-confirmed" as const, reason: null, intent: null };
  if (operation.error !== null)
    return blocked(
      "A filesystem failure was recorded. Review and repair disk state, then abandon tracking",
    );
  const intent = recoveryIntent(operation);
  if (!intent) return blocked("Invalid recorded taskspace snapshot");
  const current = await readDirectorySnapshot(db, operation.taskspaceId);
  if (!current) return blocked("Taskspace no longer exists");
  if (!(await getNamespace({ db, namespaceId: operation.namespaceId })))
    return blocked("Namespace no longer exists");
  if (!sameDirectorySnapshot(current, intent.before))
    return blocked("Taskspace or attachment changed since the operation was recorded");
  const issue = diskIssue(operation, intent, root);
  if (issue !== null) return blocked(issue);
  return { operation, status: "confirmable" as const, reason: null, intent };
}

async function publishRecovery(
  tx: Tx,
  root: string,
  operation: Operation,
  intent: Intent,
  expectedShared: DirectorySnapshot,
  expectedAttachment: DirectoryAttachment,
) {
  const now = new Date();
  const [confirmed] = await tx
    .update(localFileOperationTable)
    .set({ state: "confirmed", confirmedAt: now })
    .where(
      and(
        intentIdentity(operation),
        eq(localFileOperationTable.state, "pending"),
        isNull(localFileOperationTable.error),
      ),
    )
    .returning();
  if (!confirmed) throw new Error("Directory operation intent changed or is missing");
  // RETURNING precedes AFTER triggers. Verify the receipt and published state before commit.
  const receipt = await tx
    .select({ id: localFileOperationTable.id })
    .from(localFileOperationTable)
    .where(
      and(
        intentIdentity(operation),
        eq(localFileOperationTable.state, "confirmed"),
        eq(localFileOperationTable.confirmedAt, now),
        isNull(localFileOperationTable.error),
      ),
    )
    .get();
  if (!receipt) throw new Error("Directory operation confirmation changed or is missing");
  await verifyDirectoryPublication(
    tx,
    operation.namespaceId,
    intent.operation,
    expectedShared,
    expectedAttachment,
  );
  const issue = diskIssue(operation, intent, root);
  if (issue !== null) throw new Error(`Directory operation cannot be confirmed: ${issue}`);
  return { operation: confirmed, status: "confirmed" as const, reason: null, intent };
}
async function recoverSharedChange(db: DB, root: string, operationId: string, reviewed: Operation) {
  const preview = await withReadTx(db, async (tx) => {
    await requireReviewedRecovery(tx, reviewed);
    return inspect(tx, root, operationId);
  });
  if (preview.status === "already-confirmed") return preview;
  if (preview.status === "blocked")
    throw Error(`Directory operation cannot be confirmed: ${preview.reason}`);
  const sharedOperation = preview.intent.operation;
  if (sharedOperation === "layout") throw Error("Layout recovery does not change shared labels");
  const renameBody =
    preview.intent.operation === "move" ? { name: preview.intent.name } : undefined;
  const concurrentConfirmation = Error("Directory work was concurrently confirmed");
  let alreadyConfirmed:
    | Extract<Awaited<ReturnType<typeof inspect>>, { status: "already-confirmed" }>
    | undefined;
  let prepared:
    | { operation: Operation; intent: Intent; attachment: DirectoryAttachment }
    | undefined;
  let response: Awaited<ReturnType<typeof publishRecovery>> | undefined;
  try {
    const sharedOptions = {
      db,
      context: createServiceContext(),
      namespaceId: reviewed.namespaceId,
      taskspaceId: reviewed.taskspaceId,
      before: async (tx: Tx) => {
        await requireReviewedRecovery(tx, reviewed);
        const current = await inspect(tx, root, operationId);
        // A competing writer may have confirmed after preflight. Roll back this root
        // and its capture entry before returning the existing receipt.
        if (current.status === "already-confirmed") {
          alreadyConfirmed = current;
          throw concurrentConfirmation;
        }
        if (current.status === "blocked")
          throw Error(`Directory operation cannot be confirmed: ${current.reason}`);
        if (current.intent.operation !== sharedOperation)
          throw Error("Directory recovery intent changed");
        const attachment = await readDirectoryAttachment(tx, current.operation.taskspaceId);
        if (!attachment) throw Error("Directory attachment is missing");
        prepared = { operation: current.operation, intent: current.intent, attachment };
      },
      complete: async (tx: Tx) => {
        const { operation, intent, attachment } = prepared!;
        const expectedShared = { ...intent.before },
          expectedAttachment = { ...attachment };
        if (intent.operation === "move") {
          await updateTaskspaceLocationInTx({
            db: tx,
            taskspaceId: operation.taskspaceId,
            path: intent.targetPath,
          });
          expectedShared.name = intent.name;
          expectedShared.path = intent.targetPath;
          expectedAttachment.path = intent.targetPath;
          const changed = await readDirectorySnapshot(tx, operation.taskspaceId);
          if (!changed) throw Error("Taskspace disappeared during directory recovery");
          expectedShared.updatedAt = changed.updatedAt;
        }
        response = await publishRecovery(
          tx,
          root,
          operation,
          intent,
          expectedShared,
          expectedAttachment,
        );
      },
    };
    await (
      sharedOperation === "remove"
        ? prepareManagedTaskspaceRemovalAction(sharedOptions)
        : prepareManagedTaskspaceRenameAction({ ...sharedOptions, body: renameBody! })
    )();
  } catch (cause) {
    if (cause === concurrentConfirmation && alreadyConfirmed) return alreadyConfirmed;
    throw cause;
  }
  return response!;
}

export async function recoverDirectoryOperation(
  db: DB,
  root: string,
  operationId: string,
  apply = false,
) {
  if (!apply) return withReadTx(db, (tx) => inspect(tx, root, operationId));
  const reviewed = await withReadTx(db, (tx) =>
    tx
      .select()
      .from(localFileOperationTable)
      .where(eq(localFileOperationTable.id, operationId))
      .get(),
  );
  if (!reviewed) throw new Error("Local directory operation not found");
  return oneAtATime(reviewed.taskspaceId, () => {
    const reviewedIntent = recoveryIntent(reviewed);
    if (
      reviewed.kind === "taskspace.directory" &&
      (reviewedIntent?.operation === "remove" || reviewedIntent?.operation === "move")
    )
      return recoverSharedChange(db, root, operationId, reviewed);
    return withTx(db, async (tx) => {
      await requireReviewedRecovery(tx, reviewed);
      const current = await inspect(tx, root, operationId);
      if (current.status === "already-confirmed") return current;
      if (current.status === "blocked")
        throw new Error(`Directory operation cannot be confirmed: ${current.reason}`);
      const { operation, intent } = current;
      const beforeAttachment = await readDirectoryAttachment(tx, operation.taskspaceId);
      if (!beforeAttachment) throw new Error("Directory attachment is missing");
      const expectedShared = { ...intent.before };
      const expectedAttachment = { ...beforeAttachment };
      switch (intent.operation) {
        case "move":
          throw Error("Move recovery requires its prepared action");
        case "layout":
          await updateTaskspaceLocationInTx({
            db: tx,
            taskspaceId: operation.taskspaceId,
            path: intent.targetPath,
          });
          expectedShared.path = intent.targetPath;
          expectedAttachment.path = intent.targetPath;
          break;
        case "remove":
          throw Error("Removal recovery requires its prepared action");
      }
      return publishRecovery(tx, root, operation, intent, expectedShared, expectedAttachment);
    });
  });
}
