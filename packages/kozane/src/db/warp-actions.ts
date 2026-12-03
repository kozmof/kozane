/** Prepare HTTP warp writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type WarpActionRecording = ServiceActionRecording;
type WarpActionKind = Extract<keyof ServiceActionResults, `warps.${string}`>;

export function prepareWarpAction<K extends WarpActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: WarpActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["warps.create", "warps.update", "warps.remove"].includes(kind))
    throw Error("Invalid warp action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
