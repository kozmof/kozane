/** Prepare HTTP partition writes through the shared structure action boundary. */
import {
  prepareStructureAction,
  type StructureActionRecording,
  type StructureActionResults,
} from "./structure-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type PartitionActionRecording = StructureActionRecording;
type PartitionActionKind = Extract<keyof StructureActionResults, `partitions.${string}`>;

export function preparePartitionAction<K extends PartitionActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: PartitionActionRecording;
}): ReturnType<typeof prepareStructureAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["partitions.create", "partitions.rename", "partitions.remove"].includes(kind))
    throw Error("Invalid partition action kind");
  return prepareStructureAction({ db, context, kind, input, recording });
}
