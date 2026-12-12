/** Prepare shared HTTP card creation with separate host-local completion. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";

export type CardCreationActionRecording = ServiceActionRecording;
type CardCreationActionKind = Extract<keyof ServiceActionResults, "cards.create">;

export function prepareCardCreationAction<K extends CardCreationActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: CardCreationActionRecording;
  readonly completeLocal?: (tx: Tx) => Promise<void>;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording, completeLocal } = options;
  if (kind !== "cards.create") throw Error("Invalid card creation action kind");
  return prepareServiceAction({ db, context, kind, input, recording, completeLocal });
}
