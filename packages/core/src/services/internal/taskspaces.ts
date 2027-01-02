/** Private shared taskspace handlers. Local attachments belong to the host. */
import { assertNameWithinLimit } from "../../api/utils.js";
/** Shared taskspace identity and labels. Local attachments belong to the host. */
import { and, eq, isNull, or } from "drizzle-orm";
import { type Tx } from "../../database.js";
import { namespaceTable, scopeTable, taskspaceTable } from "../../schema.js";
import type { SharedTaskspace } from "../../database-types.js";
import {
  addTaskspaceInTx,
  updateTaskspaceNameInTx,
  deleteTaskspaceInTx,
} from "../../api/internal/taskspace.js";
import { withActionService } from "../../actions/service-frame.js";
import { boundTaskspaceTimestamp } from "../../actions/allocations.js";
import type { ServiceContext } from "../context.js";
import { prepareInput } from "../prepare-input.js";
import { requireBoundedName, requireString } from "../validation.js";
import { NotFoundError, ValidationError } from "../errors.js";

function body(input: Record<string, unknown>, fields: readonly string[]) {
  const copy = prepareInput(input);
  if (
    !copy ||
    typeof copy !== "object" ||
    Array.isArray(copy) ||
    Object.keys(copy).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(copy, field))
  )
    throw new ValidationError(`Taskspace input requires exactly ${fields.join(", ")}`);
  return copy;
}

async function requireNamespace(db: Tx, namespaceId: string) {
  const row = await db
    .select({ id: namespaceTable.id })
    .from(namespaceTable)
    .where(eq(namespaceTable.id, namespaceId))
    .get();
  if (!row) throw new NotFoundError("Namespace");
}

async function requireVisible(
  db: Tx,
  namespaceId: string,
  taskspaceId: string,
): Promise<SharedTaskspace> {
  await requireNamespace(db, namespaceId);
  const row = await db
    .select()
    .from(taskspaceTable)
    .where(
      and(
        eq(taskspaceTable.id, taskspaceId),
        or(eq(taskspaceTable.namespaceId, namespaceId), isNull(taskspaceTable.namespaceId)),
      ),
    )
    .get();
  if (!row) throw new NotFoundError("Taskspace");
  return row;
}

export function createInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  input: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    const copy = body(input, ["name", "scopeId"]);
    const name = requireBoundedName(copy);
    const scopeId = requireString(copy, "scopeId");
    await requireNamespace(db, namespaceId);
    if (
      !(await db
        .select({ id: scopeTable.id })
        .from(scopeTable)
        .where(eq(scopeTable.id, scopeId))
        .get())
    )
      throw new NotFoundError("Scope");
    const id = await addTaskspaceInTx({ db, namespaceId, scopeId, name });
    return requireVisible(db, namespaceId, id);
  });
}

export function renameInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  taskspaceId: string,
  input: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    const name = requireBoundedName(body(input, ["name"]));
    await requireVisible(db, namespaceId, taskspaceId);
    await updateTaskspaceNameInTx({ db, taskspaceId, name });
    return requireVisible(db, namespaceId, taskspaceId);
  });
}

export function removeInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  taskspaceId: string,
) {
  return withActionService(db, async () => {
    await requireVisible(db, namespaceId, taskspaceId);
    await deleteTaskspaceInTx({ db, taskspaceId });
    return { ok: true as const };
  });
}

export function pruneInTx(db: Tx, _context: ServiceContext, taskspaceId: string) {
  return withActionService(db, async () => {
    const id = requireString({ taskspaceId }, "taskspaceId");
    await db.delete(taskspaceTable).where(eq(taskspaceTable.id, id));
    return { ok: true as const };
  });
}

export function reattachInTx(
  db: Tx,
  _context: ServiceContext,
  taskspaceId: string,
  input: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    const id = requireString({ taskspaceId }, "taskspaceId");
    const copy = body(input, ["namespaceId", "name"]);
    const namespaceId = copy.namespaceId === null ? null : requireString(copy, "namespaceId");
    if (typeof copy.name !== "string") throw new ValidationError("name must be a string");
    if (namespaceId !== null) await requireNamespace(db, namespaceId);
    const timestamp =
      boundTaskspaceTimestamp(db, "reattach", id) ?? new Date(Math.floor(Date.now() / 1000) * 1000);
    await db.insert(taskspaceTable).values({
      id,
      namespaceId,
      name: copy.name,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    return { ok: true as const };
  });
}

export function createExactInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  input: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    const copy = body(input, ["name", "scopeId"]);
    if (typeof copy.name !== "string") throw new ValidationError("name must be a string");
    assertNameWithinLimit(copy.name, "Taskspace name");
    const scopeId = copy.scopeId === null ? null : requireString(copy, "scopeId");
    await requireNamespace(db, namespaceId);
    if (
      scopeId !== null &&
      !(await db
        .select({ id: scopeTable.id })
        .from(scopeTable)
        .where(eq(scopeTable.id, scopeId))
        .get())
    )
      throw new NotFoundError("Scope");
    const id = await addTaskspaceInTx({
      db,
      namespaceId,
      name: copy.name,
      scopeId: scopeId ?? undefined,
    });
    return requireVisible(db, namespaceId, id);
  });
}
