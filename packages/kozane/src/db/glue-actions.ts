/** Prepare HTTP glue writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type GlueActionKind = Extract<keyof ServiceActionResults, `glues.${string}`>;

export function prepareGlueAction<K extends GlueActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (!["glues.create", "glues.remove"].includes(kind)) throw Error("Invalid glue action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
