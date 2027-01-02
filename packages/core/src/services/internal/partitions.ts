/** Private handlers used by the service registry and database wrappers. */
import { withActionService } from "../../actions/service-frame.js";
import type { Tx } from "../../database.js";
import type { ServiceContext } from "../context.js";
import { prepareInput } from "../prepare-input.js";
import { requireBoundedName } from "../validation.js";
import { ConflictError } from "../errors.js";
import { isUniqueConstraintError } from "../../api/utils.js";
import { addPartition, updatePartitionName } from "../../api/partition.js";
import { deletePartitionWithReassignInTx } from "../../api/internal/reassign.js";

export function createInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const name = requireBoundedName(body);
    try {
      const id = await addPartition({ db, namespaceId, name });
      return { id };
    } catch (error) {
      if (isUniqueConstraintError(error))
        throw new ConflictError(`A partition named "${name}" already exists`, { cause: error });
      throw error;
    }
  });
}

export function renameInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  partitionId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const name = requireBoundedName(body);
    try {
      await updatePartitionName({ db, namespaceId, partitionId, name });
    } catch (error) {
      if (isUniqueConstraintError(error))
        throw new ConflictError(`A partition named "${name}" already exists`, { cause: error });
      throw error;
    }
    return { ok: true as const };
  });
}

export function removeInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  partitionId: string,
) {
  return withActionService(db, async () => {
    const result = await deletePartitionWithReassignInTx({ db, namespaceId, partitionId });
    return { ok: true as const, ...result };
  });
}
