/** Prepare shared HTTP card updates with separate host-local completion. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";

export type CardUpdateActionRecording = ServiceActionRecording;
type CardUpdateActionKind = Extract<keyof ServiceActionResults, "cards.update">;

export function prepareCardUpdateAction<K extends CardUpdateActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: CardUpdateActionRecording;
  readonly completeLocal?: (tx: Tx) => Promise<void>;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording, completeLocal } = options;
  if (kind !== "cards.update") throw Error("Invalid card update action kind");
  return prepareServiceAction({ db, context, kind, input, recording, completeLocal });
}
