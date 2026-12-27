/** Record a host scan's cleanup decision without repeating filesystem discovery during replay. */
import { runActionGroup, type ActionGroupResult } from "@kozane/core/actions";
import { type DB, type ServiceContext } from "../../db/database.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

export async function pruneTaskspaceWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly taskspaceId: string;
}): Promise<ActionGroupResult> {
  const { db, context, taskspaceId } = options;
  if (typeof taskspaceId !== "string" || taskspaceId.length === 0)
    throw Error("Taskspace ID is required");
  const runtime = prepareCliReferenceAction(context);
  const { id, registry, bindings, schemaVersion, value } = runtime;
  return runHostedCliAction(db, runtime, (persistence) =>
    runActionGroup({
      db,
      registry,
      bindings,
      schemaVersion,
      invocation: {
        id,
        kind: "taskspaces.prune",
        contractVersion: 1,
        input: { args: { taskspaceId } },
      },
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence,
    }),
  );
}
