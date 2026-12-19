/** Prepare HTTP inventory writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type InventoryActionRecording = ServiceActionRecording;
type InventoryActionKind = Extract<keyof ServiceActionResults, `inventories.${string}`>;

export function prepareInventoryAction<K extends InventoryActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: InventoryActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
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
  return prepareServiceAction({ db, context, kind, input, recording });
}
