/** Prepare HTTP glue writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type GlueActionRecording = ServiceActionRecording;
type GlueActionKind = Extract<keyof ServiceActionResults, `glues.${string}`>;

export function prepareGlueAction<K extends GlueActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: GlueActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["glues.create", "glues.remove"].includes(kind)) throw Error("Invalid glue action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
