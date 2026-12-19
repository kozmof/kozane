/** Prepare HTTP scope writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type ScopeActionRecording = ServiceActionRecording;
type ScopeActionKind = Extract<keyof ServiceActionResults, `scopes.${string}`>;

export function prepareScopeAction<K extends ScopeActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: ScopeActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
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
  return prepareServiceAction({ db, context, kind, input, recording });
}
