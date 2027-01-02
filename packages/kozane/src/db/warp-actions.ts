/** Prepare HTTP warp writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type WarpActionKind = Extract<keyof ServiceActionResults, `warps.${string}`>;

export function prepareWarpAction<K extends WarpActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (!["warps.create", "warps.update", "warps.remove"].includes(kind))
    throw Error("Invalid warp action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
