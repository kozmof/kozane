/** Shared CLI action setup with UUIDv7 allocations and optional host-local completion. */
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  createServiceActionRegistryV8,
  type ActionBindings,
  type CompositionPersistence,
  type CompositionOptionsV3,
  type CompositionOptionsV4,
  type CompositionOptionsV5,
  type CompositionOptionsV6,
  type CompositionOptionsV8,
  type CompositionReaders,
  type ActionGroupResult,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { createServiceContext, type ServiceContext, type Tx } from "../../db/database.js";

export type CliActionRecording = {
  readonly id: string;
  readonly bindings: ActionBindings;
  readonly persistence: Required<CompositionPersistence>;
};

type CliReferenceAction = Pick<
  CompositionOptionsV3<ServiceContext, CompositionReaders>,
  "id" | "bindings" | "registry" | "value" | "schemaVersion" | "enter" | "leave" | "complete"
>;
type CliReferenceActionV4 = Pick<
  CompositionOptionsV4<ServiceContext, CompositionReaders>,
  keyof CliReferenceAction
>;

function localRecoveryHandlers() {
  const recover = async () => {
    throw Error("CLI database actions do not perform filesystem recovery");
  };
  return {
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  };
}

export function prepareCliReferenceAction(
  context: ServiceContext,
  recording?: CliActionRecording,
  completeLocal?: (tx: Tx) => Promise<void>,
): CliReferenceAction {
  return prepareCliAction(context, recording, completeLocal, () =>
    createServiceActionRegistryV3(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV4(
  context: ServiceContext,
  recording?: CliActionRecording,
): CliReferenceActionV4 {
  return prepareCliAction(context, recording, undefined, () =>
    createServiceActionRegistryV4(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV5(
  context: ServiceContext,
  recording?: CliActionRecording,
): Pick<CompositionOptionsV5<ServiceContext, CompositionReaders>, keyof CliReferenceAction> {
  return prepareCliAction(context, recording, undefined, () =>
    createServiceActionRegistryV5(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV6(
  context: ServiceContext,
  recording?: CliActionRecording,
  completeLocal?: (tx: Tx) => Promise<void>,
): Pick<CompositionOptionsV6<ServiceContext, CompositionReaders>, keyof CliReferenceAction> {
  return prepareCliAction(context, recording, completeLocal, () =>
    createServiceActionRegistryV6(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV8(
  context: ServiceContext,
  recording?: CliActionRecording,
): Pick<CompositionOptionsV8<ServiceContext, CompositionReaders>, keyof CliReferenceAction> {
  return prepareCliAction(context, recording, undefined, () =>
    createServiceActionRegistryV8(localRecoveryHandlers()),
  );
}

function prepareCliAction<R>(
  context: ServiceContext,
  recording: CliActionRecording | undefined,
  completeLocal: ((tx: Tx) => Promise<void>) | undefined,
  makeRegistry: () => R,
): Omit<CliReferenceAction, "registry"> & { readonly registry: R } {
  if (completeLocal !== undefined && typeof completeLocal !== "function")
    throw Error("Invalid local completion hook");
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("CLI recording requires enter, leave and complete hooks");
  const suppliedId = recording?.id,
    suppliedBindings = recording?.bindings;
  const value = createServiceContext(context);
  const registry = makeRegistry();
  const allocate = recording ? undefined : uuidv7;
  const id = recording ? suppliedId! : allocate!();
  const bindings = recording
    ? suppliedBindings!
    : createActionBindings({
        mode: "record",
        allocateId: allocate!,
        now: () => Math.floor(Date.now() / 1000),
      });
  const complete = hooks.complete;
  return {
    id,
    bindings,
    registry,
    value,
    schemaVersion: migrations.at(-1)!.idx,
    ...hooks,
    ...(completeLocal
      ? {
          complete: async (tx: Tx, group: ActionGroupResult) => {
            await completeLocal(tx);
            await complete?.(tx, group);
          },
        }
      : {}),
  };
}
