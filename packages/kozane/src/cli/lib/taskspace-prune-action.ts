/** Record a host scan's cleanup decision without repeating filesystem discovery during replay. */
import { runActionGroup, type ActionGroupResult } from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import {
  runCliAction,
  prepareCliReferenceActionV5,
  type CliActionRecording,
} from "./reference-action.js";

export async function pruneTaskspaceWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly taskspaceId: string;
  readonly recording?: CliActionRecording;
}): Promise<ActionGroupResult> {
  const { db, context, taskspaceId, recording } = options;
  if (typeof taskspaceId !== "string" || taskspaceId.length === 0)
    throw Error("Taskspace ID is required");
  const runtime = prepareCliReferenceActionV5(context, recording);
  const { id, registry, bindings, schemaVersion, value } = runtime;
  return runCliAction(db, runtime, (persistence) =>
    runActionGroup({
      db,
      registry,
      bindings,
      schemaVersion,
      invocation: {
        id,
        kind: "taskspaces.prune",
        contractVersion: 5,
        input: { args: { taskspaceId } },
      },
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence,
    }),
  );
}
