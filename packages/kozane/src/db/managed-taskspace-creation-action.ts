/** Commit shared creation and owned host intent before directory work. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, Tx, ServiceContext } from "./database.js";
export type ManagedTaskspaceCreationRecording = ServiceActionRecording;
type Shared = ServiceActionResults["taskspaces.create"];
export function prepareManagedTaskspaceCreationAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly body: Record<string, unknown>;
  readonly complete: (tx: Tx, shared: Readonly<Shared>) => Promise<void>;
  readonly recording?: ManagedTaskspaceCreationRecording;
}): ReturnType<typeof prepareServiceAction<"taskspaces.create">> {
  const { db, context, namespaceId, body, complete, recording } = options;
  if (typeof complete !== "function")
    throw Error("Managed taskspace creation requires a completion hook");
  return prepareServiceAction({
    db,
    context,
    kind: "taskspaces.create",
    input: { args: { namespaceId }, body },
    recording,
    completeLocal: async (tx, group) => {
      const shared = group.result as Shared;
      await complete(
        tx,
        Object.freeze({
          ...shared,
          createdAt: new Date(shared.createdAt.getTime()),
          updatedAt: new Date(shared.updatedAt.getTime()),
        }),
      );
    },
  });
}
