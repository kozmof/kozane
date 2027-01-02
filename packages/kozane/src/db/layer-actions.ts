/** Prepare HTTP layer writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type LayerActionKind = Extract<keyof ServiceActionResults, `layers.${string}`>;

export function prepareLayerAction<K extends LayerActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (!["layers.create", "layers.rename", "layers.remove", "layers.reorder"].includes(kind))
    throw Error("Invalid layer action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
