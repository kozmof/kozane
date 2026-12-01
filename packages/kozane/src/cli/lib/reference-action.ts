/** Shared setup for CLI actions that change existing entities. UUIDs identify groups and children. */
import {
  createActionBindings,
  createServiceActionRegistryV3,
  type ActionBindings,
  type CompositionPersistence,
  type CompositionOptionsV3,
  type CompositionReaders,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createServiceContext, type ServiceContext } from "../../db/database.js";

export type CliActionRecording = {
  readonly id: string;
  readonly bindings: ActionBindings;
  readonly persistence: Required<CompositionPersistence>;
};

type CliReferenceAction = Pick<
  CompositionOptionsV3<ServiceContext, CompositionReaders>,
  "id" | "bindings" | "registry" | "value" | "schemaVersion" | "enter" | "leave" | "complete"
>;

export function prepareCliReferenceAction(
  context: ServiceContext,
  recording?: CliActionRecording,
): CliReferenceAction {
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("CLI recording requires enter, leave and complete hooks");
  const suppliedId = recording?.id,
    suppliedBindings = recording?.bindings;
  const value = createServiceContext(context);
  const recover = async () => {
    throw Error("CLI database actions do not perform filesystem recovery");
  };
  const registry = createServiceActionRegistryV3({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const allocate = recording ? undefined : globalThis.crypto.randomUUID.bind(globalThis.crypto);
  const id = recording ? suppliedId! : allocate!();
  const bindings = recording
    ? suppliedBindings!
    : createActionBindings({
        mode: "record",
        allocateId: allocate!,
        now: () => Math.floor(Date.now() / 1000),
      });
  return { id, bindings, registry, value, schemaVersion: migrations.at(-1)!.idx, ...hooks };
}
