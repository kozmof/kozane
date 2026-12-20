/** Prepare HTTP scope writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type ScopeActionKind = Extract<keyof ServiceActionResults, `scopes.${string}`>;

export function prepareScopeAction<K extends ScopeActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (
    ![
      "scopes.create",
      "scopes.rename",
      "scopes.remove",
      "scopes.addMembers",
      "scopes.removeMembers",
      "scopes.createArea",
      "scopes.updateArea",
      "scopes.removeArea",
    ].includes(kind)
  )
    throw Error("Invalid scope action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
