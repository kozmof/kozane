/** Prepare shared HTTP card updates with separate host-local completion. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";

type CardUpdateActionKind = Extract<keyof ServiceActionResults, "cards.update">;

export function prepareCardUpdateAction<K extends CardUpdateActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly completeLocal?: (tx: Tx) => Promise<void>;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input, completeLocal } = options;
  if (kind !== "cards.update") throw Error("Invalid card update action kind");
  return prepareHostedServiceAction({ db, context, kind, input, completeLocal });
}
