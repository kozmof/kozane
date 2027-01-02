/** Private handlers used by the service registry and database wrappers. */
import { withActionService } from "../../actions/service-frame.js";
import { prepareInput } from "../prepare-input.js";
import type { Tx } from "../../database.js";
import type { ServiceContext } from "../context.js";
import { glueNamespaceCardsInTx, unglueNamespaceCardsInTx } from "../../api/internal/glue.js";
import { requireStringArray } from "../validation.js";
import { rejectBatch } from "../rejection.js";

export function createInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardIds = requireStringArray(body, "cardIds", 2);
    const result = await glueNamespaceCardsInTx({ db, namespaceId, cardIds });
    if (!result.ok) rejectBatch(result.reason);
    return { glueId: result.glueId, clearedCardIds: result.clearedCardIds };
  });
}

export function removeInTx(
  db: Tx,
  _context: ServiceContext,
  namespaceId: string,
  body: Record<string, unknown>,
) {
  return withActionService(db, async () => {
    body = prepareInput(body);
    const cardIds = requireStringArray(body, "cardIds");
    const result = await unglueNamespaceCardsInTx({ db, namespaceId, cardIds });
    if (!result.ok) rejectBatch(result.reason);
    return { ok: true as const, clearedCardIds: result.clearedCardIds };
  });
}
