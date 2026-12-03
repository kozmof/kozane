/** Prepare HTTP partition writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type PartitionActionRecording = ServiceActionRecording;
type PartitionActionKind = Extract<keyof ServiceActionResults, `partitions.${string}`>;

export function preparePartitionAction<K extends PartitionActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: PartitionActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["partitions.create", "partitions.rename", "partitions.remove"].includes(kind))
    throw Error("Invalid partition action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
