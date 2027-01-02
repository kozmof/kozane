/** Private handlers used by the service registry and database wrappers. */
import { withActionService } from "../../actions/service-frame.js";
import type { Tx } from "../../database.js";
import type { ServiceContext } from "../context.js";
import { prepareInput } from "../prepare-input.js";
import { requireBoundedName } from "../validation.js";
import {
  createNamespaceInTx,
  deleteNamespaceInTx,
  setDefaultNamespaceInTx,
  updateNamespaceName,
} from "../../api/internal/namespace.js";

export function createInTx(db: Tx, _context: ServiceContext, input: Record<string, unknown>) {
  return withActionService(db, async () => {
    input = prepareInput(input);
    const name = requireBoundedName(input);
    const id = await createNamespaceInTx({ db, name });
    return { id, name, isDefault: false };
  });
}

export function renameInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  input: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    const name = requireBoundedName(prepareInput(input));
    await updateNamespaceName({ db, namespaceId, name });
    return { ok: true as const };
  });
}

export function removeInTx(db: Tx, _context: ServiceContext, namespaceId: string) {
  return withActionService(db, async () => {
    await deleteNamespaceInTx({ db, namespaceId });
    return { ok: true as const };
  });
}

export function setDefaultInTx(db: Tx, _context: ServiceContext, namespaceId: string) {
  return withActionService(db, async () => {
    await setDefaultNamespaceInTx({ db, namespaceId });
    return { ok: true as const };
  });
}
