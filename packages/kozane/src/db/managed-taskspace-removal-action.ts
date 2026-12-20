/** Own one shared removal with host journal checks before entry and publication. */
import { prepareHostedServiceAction } from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";
export function prepareManagedTaskspaceRemovalAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly before: (tx: Tx) => Promise<void>;
  readonly complete: (tx: Tx) => Promise<void>;
}): ReturnType<typeof prepareHostedServiceAction<"taskspaces.remove">> {
  const { db, context, namespaceId, taskspaceId, before, complete } = options;
  if (typeof before !== "function" || typeof complete !== "function")
    throw Error("Managed taskspace removal requires before and complete hooks");
  return prepareHostedServiceAction({
    db,
    context,
    kind: "taskspaces.remove",
    input: { args: { namespaceId, taskspaceId } },
    beforeLocal: before,
    completeLocal: complete,
  });
}
