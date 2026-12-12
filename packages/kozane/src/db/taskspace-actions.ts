/** Prepare taskspace writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type TaskspaceActionRecording = ServiceActionRecording;
type TaskspaceActionKind = Extract<
  keyof ServiceActionResults,
  "taskspaces.create" | "taskspaces.rename" | "taskspaces.remove"
>;

export function prepareTaskspaceAction<K extends TaskspaceActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: TaskspaceActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (!["taskspaces.create", "taskspaces.rename", "taskspaces.remove"].includes(kind))
    throw Error("Invalid taskspace action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
