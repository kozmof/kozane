/** Prepare one shared label action before its host queue, with an atomic local reply read. */
import { createServiceContext, type DB, type Tx, type ServiceContext } from "./database.js";
import { prepareServiceAction, type ServiceActionRecording } from "./service-actions.js";
import { prepareInput } from "../services/prepare-input.js";

export type TaskspaceLabelRecording = ServiceActionRecording;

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
  const hooks = recording ? { ...recording.persistence } : undefined;
  if (
    recording &&
    [hooks?.enter, hooks?.leave, hooks?.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("Taskspace label recording requires enter, leave and complete hooks");
  const ownedRecording = recording
    ? { id: recording.id, bindings: recording.bindings, persistence: hooks! }
    : undefined;
  let reply: Reply | undefined;
  const execute = prepareServiceAction({
    db,
    context: createServiceContext(context),
    kind: "taskspaces.rename",
    input: { args: { namespaceId, taskspaceId }, body: request },
    recording: ownedRecording,
    completeLocal: async (tx, group) => {
      const shared = group.result as { id: string; name: string };
      reply = await readReply(tx, Object.freeze({ id: shared.id, name: shared.name }));
    },
  });
  return async () => {
    const { group } = await execute();
    return { reply: reply!, group };
  };
}
