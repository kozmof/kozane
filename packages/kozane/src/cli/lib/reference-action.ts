/** Shared CLI action setup with UUIDv7 allocations and optional host-local completion. */
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  createServiceActionRegistryV8,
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
import { serviceActionHost } from "../../db/service-action-host.js";
import { completeImageUploadsInTx } from "../../db/api/image-upload.js";

type CliReferenceAction = Pick<
  CompositionOptionsV3<ServiceContext, CompositionReaders>,
  "id" | "bindings" | "registry" | "value" | "schemaVersion"
>;
type CliReferenceActionV4 = Pick<
  CompositionOptionsV4<ServiceContext, CompositionReaders>,
  keyof CliReferenceAction
>;
type CliActionBoundary = Pick<CliReferenceAction, "id">;
const attempts = new WeakMap<
  CliActionBoundary,
  {
    readonly completeLocal?: (tx: Tx) => Promise<void>;
  }
>();

/** Execute migrated CLI writers with capture owned by the connection's host. */
export function runHostedCliAction(
  db: DB,
  runtime: CliActionBoundary,
  execute: (persistence: CompositionPersistence) => Promise<ActionGroupResult>,
): Promise<ActionGroupResult> {
  const host = serviceActionHost(db);
  if (!host) throw Error("Managed CLI writes require an enrolled action host");
  const attempt = attempts.get(runtime);
  if (!attempt) throw Error("CLI execution requires its prepared action runtime");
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
  return host({
    id: runtime.id,
    execute: (persistence) =>
      execute({
        enter: retain(persistence.enter),
        leave: retain(persistence.leave),
        complete: retain(persistence.complete),
      }),
    completeLocal: async (tx) => {
      await attempt.completeLocal?.(tx);
      if (attempt.completeLocal !== completeImageUploadsInTx) await completeImageUploadsInTx(tx);
    },
  }).catch((cause: unknown) => {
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
  completeLocal?: (tx: Tx) => Promise<void>,
): CliReferenceAction {
  return prepareCliAction(context, completeLocal, () =>
    createServiceActionRegistryV3(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV4(context: ServiceContext): CliReferenceActionV4 {
  return prepareCliAction(context, undefined, () =>
    createServiceActionRegistryV4(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV5(
  context: ServiceContext,
): Pick<CompositionOptionsV5<ServiceContext, CompositionReaders>, keyof CliReferenceAction> {
  return prepareCliAction(context, undefined, () =>
    createServiceActionRegistryV5(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV6(
  context: ServiceContext,
  completeLocal?: (tx: Tx) => Promise<void>,
): Pick<CompositionOptionsV6<ServiceContext, CompositionReaders>, keyof CliReferenceAction> {
  return prepareCliAction(context, completeLocal, () =>
    createServiceActionRegistryV6(localRecoveryHandlers()),
  );
}

export function prepareCliReferenceActionV8(
  context: ServiceContext,
): Pick<CompositionOptionsV8<ServiceContext, CompositionReaders>, keyof CliReferenceAction> {
  return prepareCliAction(context, undefined, () =>
    createServiceActionRegistryV8(localRecoveryHandlers()),
  );
}

function prepareCliAction<R>(
  context: ServiceContext,
  completeLocal: ((tx: Tx) => Promise<void>) | undefined,
  makeRegistry: () => R,
): Omit<CliReferenceAction, "registry"> & { readonly registry: R } {
  if (completeLocal !== undefined && typeof completeLocal !== "function")
    throw Error("Invalid local completion hook");
  const value = createServiceContext(context);
  const registry = makeRegistry();
  const id = uuidv7();
  const bindings = createActionBindings({
    mode: "record",
    allocateId: uuidv7,
    now: () => Math.floor(Date.now() / 1000),
  });
  const runtime = Object.freeze({
    id,
    bindings,
    registry,
    value,
    schemaVersion: migrations.at(-1)!.idx,
  });
  attempts.set(runtime, { completeLocal });
  return runtime;
}
