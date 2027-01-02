/** Prepare HTTP inventory writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type InventoryActionKind = Extract<keyof ServiceActionResults, `inventories.${string}`>;

export function prepareInventoryAction<K extends InventoryActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (
    ![
      "inventories.create",
      "inventories.update",
      "inventories.remove",
      "inventories.stow",
      "inventories.take",
    ].includes(kind)
  )
    throw Error("Invalid inventory action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
