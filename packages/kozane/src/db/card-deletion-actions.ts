/** Prepare shared deletions while keeping host cleanup outside replay. */
import { prepareInput } from "@kozane/core/services";
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";
export type CardDeletionActionRecording = ServiceActionRecording;
export type CardDeletionLocalWork = {
  readonly before: (tx: Tx, scope: { namespaceId: string; cardIds: unknown }) => Promise<void>;
  readonly complete: (tx: Tx) => Promise<void>;
};
type Kind = Extract<keyof ServiceActionResults, "cards.remove" | "cards.removeOne">;
export function prepareCardDeletionAction<K extends Kind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: CardDeletionActionRecording;
  readonly local?: CardDeletionLocalWork;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording, local } = options;
  if (kind !== "cards.remove" && kind !== "cards.removeOne")
    throw Error("Invalid card deletion action kind");
  const before = local?.before,
    complete = local?.complete;
  if (local !== undefined && (typeof before !== "function" || typeof complete !== "function"))
    throw Error("Card deletion requires before and complete local hooks");
  const request = prepareInput(input) as {
    args: { namespaceId: string; cardId?: string };
    body?: { cardIds?: unknown };
  };
  return prepareServiceAction({
    db,
    context,
    kind,
    input: request,
    recording,
    beforeLocal:
      before &&
      ((tx) =>
        before(
          tx,
          Object.freeze({
            namespaceId: request.args.namespaceId,
            cardIds:
              kind === "cards.removeOne"
                ? Object.freeze([request.args.cardId])
                : (request.body?.cardIds ?? Object.freeze([])),
          }),
        )),
    completeLocal: complete,
  });
}
