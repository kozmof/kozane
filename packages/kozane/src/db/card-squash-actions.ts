/** Prepare HTTP card splitting through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type CardSquashActionKind = Extract<keyof ServiceActionResults, "cards.squash">;

export function prepareCardSquashAction<K extends CardSquashActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (kind !== "cards.squash") throw Error("Invalid card squash action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
