export type {
  TaskspaceCreateInput,
  TaskspaceExactCreateInput,
  TaskspaceRenameInput,
  TaskspaceReattachInput,
} from "./inputs.js";
import { withTx, type DB } from "../database.js";
import type { ServiceContext } from "./context.js";
import { prepareInput } from "./prepare-input.js";
import {
  createInTx,
  renameInTx,
  removeInTx,
  pruneInTx,
  reattachInTx,
  createExactInTx,
} from "./internal/taskspaces.js";

export async function create(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  input: Record<string, unknown>,
) {
  const copy = prepareInput(input);
  return withTx(db, (tx) => createInTx(tx, context, namespaceId, copy));
}

export async function rename(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  taskspaceId: string,
  input: Record<string, unknown>,
) {
  const copy = prepareInput(input);
  return withTx(db, (tx) => renameInTx(tx, context, namespaceId, taskspaceId, copy));
}

export function remove(db: DB, context: ServiceContext, namespaceId: string, taskspaceId: string) {
  return withTx(db, (tx) => removeInTx(tx, context, namespaceId, taskspaceId));
}

/** Workspace cleanup retains local attachment evidence and permits already-absent records. */
export function prune(db: DB, context: ServiceContext, taskspaceId: string) {
  return withTx(db, (tx) => pruneInTx(tx, context, taskspaceId));
}

/** Recreate shared identity without installing a directory attachment from the originating host. */
export function reattach(
  db: DB,
  context: ServiceContext,
  taskspaceId: string,
  input: Record<string, unknown>,
) {
  const copy = prepareInput(input);
  return withTx(db, (tx) => reattachInTx(tx, context, taskspaceId, copy));
}

/** Create shared identity without trimming the host-selected name or attaching a path. */
export function createExact(
  db: DB,
  context: ServiceContext,
  namespaceId: string,
  input: Record<string, unknown>,
) {
  const copy = prepareInput(input);
  return withTx(db, (tx) => createExactInTx(tx, context, namespaceId, copy));
}
