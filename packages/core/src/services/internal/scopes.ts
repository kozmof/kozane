/** Private handlers used by the service registry and database wrappers. */
import { withActionService } from "../../actions/service-frame.js";
import { deleteScope } from "../../api/scope.js";
import { prepareInput } from "../prepare-input.js";
import type { Tx } from "../../database.js";
import type { ServiceContext } from "../context.js";
import {
  addScope,
  getScope,
  updateScopeName,
  deleteScopeFromNamespaceInTx,
} from "../../api/internal/scope.js";
import {
  addScopeMembersInTx,
  removeScopeMembersFromNamespaceInTx,
} from "../../api/internal/scope-rel.js";
import { addScopeArea, moveScopeArea, deleteScopeArea } from "../../api/scope-area.js";
import { isUniqueConstraintError } from "../../api/utils.js";
import { requireBoundedName, requireStringArray, optionalNumber } from "../validation.js";
import { rejectBatch } from "../rejection.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { clamp, SCOPE_AREA_MIN_SIZE, type BoardRect } from "../../constants/index.js";

function missing(message: string): NotFoundError {
  const error = new NotFoundError("Scope");
  error.message = message;
  return error;
}

function readAreaRect(body: Record<string, unknown>): BoardRect {
  const posX = optionalNumber(body, "posX"),
    posY = optionalNumber(body, "posY"),
    width = optionalNumber(body, "width"),
    height = optionalNumber(body, "height");
  if (posX === undefined || posY === undefined || width === undefined || height === undefined)
    throw new ValidationError("posX, posY, width and height are required");
  return { posX, posY, width, height };
}

function clampRect(rect: BoardRect, context: ServiceContext): BoardRect {
  const width = Math.round(clamp(rect.width, SCOPE_AREA_MIN_SIZE, context.canvasWidth));
  const height = Math.round(clamp(rect.height, SCOPE_AREA_MIN_SIZE, context.canvasHeight));
  return {
    width,
    height,
    posX: Math.round(clamp(rect.posX, 0, Math.max(0, context.canvasWidth - width))),
    posY: Math.round(clamp(rect.posY, 0, Math.max(0, context.canvasHeight - height))),
  };
}

export function createInTx(db: Tx, _context: ServiceContext, body: Record<string, unknown>) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const name = requireBoundedName(body);

    try {
      const id = await addScope({ db, name });
      return { id };
    } catch (e) {
      if (isUniqueConstraintError(e))
        throw new ConflictError(`A scope named "${name}" already exists`);
      throw e;
    }
  });
}

export function renameInTx(
  db: Tx,
  _context: ServiceContext,
  _namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const name = requireBoundedName(body);

    if (!(await getScope({ db, scopeId: scopeId }))) throw missing("Scope not found");
    try {
      await updateScopeName({ db, scopeId: scopeId, name });
    } catch (e) {
      if (isUniqueConstraintError(e))
        throw new ConflictError(`A scope named "${name}" already exists`);
      throw e;
    }
    return { id: scopeId, name };
  });
}

export function removeInTx(db: Tx, _context: ServiceContext, namespaceId: string, scopeId: string) {
  return withActionService(db, async () => {
    const ok = await deleteScopeFromNamespaceInTx({ db, namespaceId, scopeId });
    if (!ok) throw missing("Scope not found in namespace");
    return { ok: true };
  });
}

export function addMembersInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardIds = requireStringArray(body, "cardIds");

    const result = await addScopeMembersInTx({ db, scopeId, namespaceId, cardIds });
    if (!result.ok) rejectBatch(result.reason);

    return { ok: true };
  });
}

export function removeMembersInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardIds = requireStringArray(body, "cardIds");

    const result = await removeScopeMembersFromNamespaceInTx({ db, scopeId, namespaceId, cardIds });
    if (!result.ok) rejectBatch(result.reason);

    return { ok: true };
  });
}

export function createAreaInTx(
  db: Tx,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const rect = readAreaRect(body);

    // The whole stored row, so a client that drew the frame where the pointer let go cannot
    // keep it at an unclamped rectangle until the next snapshot poll corrects it.
    return await addScopeArea({ db, namespaceId, scopeId, ...clampRect(rect, context) });
  });
}

export function updateAreaInTx(
  db: Tx,
  context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  areaId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const rect = readAreaRect(body);

    return await moveScopeArea({ db, namespaceId, scopeId, areaId, ...clampRect(rect, context) });
  });
}

export function removeAreaInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  scopeId: string,
  areaId: string,
) {
  return withActionService(db, async () => {
    await deleteScopeArea({ db, namespaceId, scopeId, areaId });
    return { ok: true };
  });
}

/** Workspace deletion differs from removing one board's scope placement. */
export function removeWorkspaceInTx(tx: Tx, _context: ServiceContext, scopeId: string) {
  return withActionService(tx, async () => {
    await deleteScope({ db: tx, scopeId });
    return { ok: true as const };
  });
}
