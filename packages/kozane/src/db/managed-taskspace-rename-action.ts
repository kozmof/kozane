/** Own one shared label change with host journal checks before entry and publication. */
import { prepareServiceAction, type ServiceActionRecording } from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";
export type ManagedTaskspaceRenameRecording = ServiceActionRecording;
export function prepareManagedTaskspaceRenameAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly body: Record<string, unknown>;
  readonly before: (tx: Tx) => Promise<void>;
  readonly complete: (tx: Tx) => Promise<void>;
  readonly recording?: ManagedTaskspaceRenameRecording;
}): ReturnType<typeof prepareServiceAction<"taskspaces.rename">> {
  const { db, context, namespaceId, taskspaceId, body, before, complete, recording } = options;
  if (typeof before !== "function" || typeof complete !== "function")
    throw Error("Managed taskspace rename requires before and complete hooks");
  return prepareServiceAction({
    db,
    context,
    kind: "taskspaces.rename",
    input: { args: { namespaceId, taskspaceId }, body },
    recording,
    beforeLocal: before,
    completeLocal: complete,
  });
}
