/** Prepare one shared label action before its host queue, with an atomic local reply read. */
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  runActionGroup,
  type ActionBindings,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createServiceContext, type DB, type Tx, type ServiceContext } from "./database.js";
import { prepareInput } from "../services/prepare-input.js";

export type TaskspaceLabelRecording = {
  readonly id: string;
  readonly bindings: ActionBindings;
  readonly persistence: Required<CompositionPersistence>;
};

/** Prepare a fresh attempt for each request. The returned operation runs inside the host queue. */
export function prepareTaskspaceLabelAction<Reply>(options: {
  readonly db: DB;
  readonly namespaceId: string;
  readonly taskspaceId: string;
  readonly body: Record<string, unknown>;
  readonly context?: ServiceContext;
  readonly recording?: TaskspaceLabelRecording;
  readonly readReply: (db: Tx, shared: Readonly<{ id: string; name: string }>) => Promise<Reply>;
}) {
  const { db, namespaceId, taskspaceId, body, context, recording, readReply } = options;
  const request = prepareInput(body);
  if (typeof readReply !== "function") throw Error("Taskspace labels require a reply reader");
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("Taskspace label recording requires enter, leave and complete hooks");
  const suppliedId = recording?.id,
    suppliedBindings = recording?.bindings;
  const value = createServiceContext(context);
  const recover = async () => {
    throw Error("Shared taskspace labels do not perform filesystem recovery");
  };
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const id = recording ? suppliedId! : uuidv7();
  const schemaVersion = migrations.at(-1)!.idx;
  const bindings = recording
    ? suppliedBindings!
    : createActionBindings({
        mode: "record",
        allocateId: uuidv7,
        now: () => Math.floor(Date.now() / 1000),
      });
  return async () => {
    let reply: Reply | undefined;
    const group = await runActionGroup({
      db,
      registry,
      schemaVersion,
      bindings,
      invocation: {
        id,
        kind: "taskspaces.rename",
        contractVersion: 3,
        input: {
          args: { namespaceId, taskspaceId },
          body: request,
        },
      },
      createContext: (actions, db) => ({ actions, db, value }),
      ...hooks,
      complete: async (tx, group) => {
        const shared = group.result as { id: string; name: string };
        reply = await readReply(tx, Object.freeze({ id: shared.id, name: shared.name }));
        await hooks.complete?.(tx, group);
      },
    });
    return { reply: reply!, group };
  };
}
