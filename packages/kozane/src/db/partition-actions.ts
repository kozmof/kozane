/** Prepare HTTP partition writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type PartitionActionKind = Extract<keyof ServiceActionResults, `partitions.${string}`>;

export function preparePartitionAction<K extends PartitionActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (!["partitions.create", "partitions.rename", "partitions.remove"].includes(kind))
    throw Error("Invalid partition action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
