/** Prepare taskspace writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type TaskspaceActionKind = Extract<
  keyof ServiceActionResults,
  "taskspaces.create" | "taskspaces.rename" | "taskspaces.remove"
>;

export function prepareTaskspaceAction<K extends TaskspaceActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (!["taskspaces.create", "taskspaces.rename", "taskspaces.remove"].includes(kind))
    throw Error("Invalid taskspace action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
