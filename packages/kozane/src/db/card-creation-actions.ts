/** Prepare shared HTTP card creation with separate host-local completion. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";

type CardCreationActionKind = Extract<keyof ServiceActionResults, "cards.create">;

export function prepareCardCreationAction<K extends CardCreationActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly completeLocal?: (tx: Tx) => Promise<void>;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input, completeLocal } = options;
  if (kind !== "cards.create") throw Error("Invalid card creation action kind");
  return prepareHostedServiceAction({ db, context, kind, input, completeLocal });
}
