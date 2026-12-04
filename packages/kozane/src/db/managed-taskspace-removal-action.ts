/** Own one shared removal with host journal checks before entry and publication. */
import { prepareServiceAction, type ServiceActionRecording } from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";
export type ManagedTaskspaceRemovalRecording = ServiceActionRecording;
export function prepareManagedTaskspaceRemovalAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly before: (tx: Tx) => Promise<void>;
  readonly complete: (tx: Tx) => Promise<void>;
  readonly recording?: ManagedTaskspaceRemovalRecording;
}): ReturnType<typeof prepareServiceAction<"taskspaces.remove">> {
  const { db, context, namespaceId, taskspaceId, before, complete, recording } = options;
  if (typeof before !== "function" || typeof complete !== "function")
    throw Error("Managed taskspace removal requires before and complete hooks");
  return prepareServiceAction({
    db,
    context,
    kind: "taskspaces.remove",
    input: { args: { namespaceId, taskspaceId } },
    recording,
    beforeLocal: before,
    completeLocal: complete,
  });
}
