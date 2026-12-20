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
import { createServiceContext, type DB, type ServiceContext, type Tx } from "../../db/database.js";
import { serviceActionHost, serviceWorkspaceFile } from "../../db/service-action-host.js";
import { completeImageUploadsInTx } from "../../db/api/image-upload.js";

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
type CliActionBoundary = Pick<CliReferenceAction, "id" | "enter" | "leave" | "complete">;
const attempts = new WeakMap<
  CliActionBoundary,
  {
    readonly explicit: boolean;
    readonly persistence: CompositionPersistence;
    readonly completeLocal?: (tx: Tx) => Promise<void>;
  }
>();

/** Execute migrated CLI writers with capture owned by the connection's host. */
export function runHostedCliAction(
  db: DB,
  runtime: CliActionBoundary,
  execute: (persistence: CompositionPersistence) => Promise<ActionGroupResult>,
): Promise<ActionGroupResult> {
  if (!serviceActionHost(db)) throw Error("Managed CLI writes require an enrolled action host");
  const failures = new Set<unknown>();
  const retain =
    <Args extends unknown[]>(hook: (...args: Args) => Promise<void>) =>
    async (...args: Args) => {
      try {
        await hook(...args);
      } catch (cause) {
        failures.add(cause);
        throw cause;
      }
    };
  return runCliAction(db, runtime, (persistence) =>
    execute({
      enter: persistence.enter && retain(persistence.enter),
      leave: persistence.leave && retain(persistence.leave),
      complete: persistence.complete && retain(persistence.complete),
    }),
  ).catch((cause: unknown) => {
    // Restore hook errors after adapters normalize SQL-shaped failures during rollback.
    const seen = new Set<unknown>();
    let current = cause;
    while (!seen.has(current)) {
      if (failures.has(current)) throw current;
      seen.add(current);
      if (!(current instanceof Error) || !("cause" in current)) break;
      current = current.cause;
    }
    throw cause;
  });
}

/** Execute one prepared root through the connection's host. */
export function runCliAction(
  db: DB,
  runtime: CliActionBoundary,
  execute: (persistence: CompositionPersistence) => Promise<ActionGroupResult>,
): Promise<ActionGroupResult> {
  const attempt = attempts.get(runtime);
  if (!attempt) throw Error("CLI execution requires its prepared action runtime");
  const host = serviceActionHost(db);
  if (!host) {
    if (serviceWorkspaceFile(db)) throw Error("Managed CLI writes require an enrolled action host");
    return execute(attempt.persistence);
  }
  if (attempt.explicit) throw Error("Managed CLI actions do not accept recording overrides");
  return host({
    id: runtime.id,
    execute,
    completeLocal: async (tx) => {
      await attempt.completeLocal?.(tx);
      if (attempt.completeLocal !== completeImageUploadsInTx) await completeImageUploadsInTx(tx);
    },
  });
}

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
  const runtime = Object.freeze({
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
  });
  attempts.set(runtime, {
    explicit: Boolean(recording),
    completeLocal,
    persistence: { enter: runtime.enter, leave: runtime.leave, complete: runtime.complete },
  });
  return runtime;
}
