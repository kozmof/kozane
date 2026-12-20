/** Prepare HTTP resource writes with owned routing, inputs and capture hooks. */
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  createServiceActionRegistryV7,
  createServiceActionRegistryV8,
  runActionGroup,
  type ActionBindings,
  type ActionGroupResult,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import {
  ConflictError,
  UnavailableError,
  layers,
  partitions,
  warps,
  inventories,
  glues,
  scopes,
  namespaces,
  taskspaces,
  cards,
  prepareInput,
} from "@kozane/core/services";
import { isUniqueConstraintError } from "./api/utils.js";
import { createServiceContext, type DB, type Tx, type ServiceContext } from "./database.js";
import { serviceActionHost, serviceWorkspaceFile } from "./service-action-host.js";

export type ServiceActionResults = {
  "taskspaces.create": Awaited<ReturnType<typeof taskspaces.create>>;
  "taskspaces.createExact": Awaited<ReturnType<typeof taskspaces.createExact>>;
  "taskspaces.rename": Awaited<ReturnType<typeof taskspaces.rename>>;
  "taskspaces.remove": Awaited<ReturnType<typeof taskspaces.remove>>;
  "cards.remove": Awaited<ReturnType<typeof cards.remove>>;
  "cards.removeOne": Awaited<ReturnType<typeof cards.removeOne>>;
  "cards.update": Awaited<ReturnType<typeof cards.update>>;
  "cards.create": Awaited<ReturnType<typeof cards.create>>;
  "cards.squash": Awaited<ReturnType<typeof cards.squash>>;
  "cards.move": Awaited<ReturnType<typeof cards.move>>;
  "cards.updatePositions": Awaited<ReturnType<typeof cards.updatePositions>>;
  "cards.setLayer": Awaited<ReturnType<typeof cards.setLayer>>;
  "cards.setPartition": Awaited<ReturnType<typeof cards.setPartition>>;
  "cards.setStacking": Awaited<ReturnType<typeof cards.setStacking>>;
  "namespaces.rename": Awaited<ReturnType<typeof namespaces.rename>>;
  "namespaces.remove": Awaited<ReturnType<typeof namespaces.remove>>;
  "namespaces.setDefault": Awaited<ReturnType<typeof namespaces.setDefault>>;
  "namespaces.create": Awaited<ReturnType<typeof namespaces.create>>;
  "layers.create": Awaited<ReturnType<typeof layers.create>>;
  "layers.rename": Awaited<ReturnType<typeof layers.rename>>;
  "layers.remove": Awaited<ReturnType<typeof layers.remove>>;
  "layers.reorder": Awaited<ReturnType<typeof layers.reorder>>;
  "partitions.create": Awaited<ReturnType<typeof partitions.create>>;
  "partitions.rename": Awaited<ReturnType<typeof partitions.rename>>;
  "partitions.remove": Awaited<ReturnType<typeof partitions.remove>>;
  "warps.create": Awaited<ReturnType<typeof warps.create>>;
  "warps.update": Awaited<ReturnType<typeof warps.update>>;
  "warps.remove": Awaited<ReturnType<typeof warps.remove>>;
  "inventories.create": Awaited<ReturnType<typeof inventories.create>>;
  "inventories.update": Awaited<ReturnType<typeof inventories.update>>;
  "inventories.remove": Awaited<ReturnType<typeof inventories.remove>>;
  "inventories.stow": Awaited<ReturnType<typeof inventories.stow>>;
  "inventories.take": Awaited<ReturnType<typeof inventories.take>>;
  "glues.create": Awaited<ReturnType<typeof glues.create>>;
  "glues.remove": Awaited<ReturnType<typeof glues.remove>>;
  "scopes.create": Awaited<ReturnType<typeof scopes.create>>;
  "scopes.rename": Awaited<ReturnType<typeof scopes.rename>>;
  "scopes.remove": Awaited<ReturnType<typeof scopes.remove>>;
  "scopes.addMembers": Awaited<ReturnType<typeof scopes.addMembers>>;
  "scopes.removeMembers": Awaited<ReturnType<typeof scopes.removeMembers>>;
  "scopes.createArea": Awaited<ReturnType<typeof scopes.createArea>>;
  "scopes.updateArea": Awaited<ReturnType<typeof scopes.updateArea>>;
  "scopes.removeArea": Awaited<ReturnType<typeof scopes.removeArea>>;
};
export type ServiceActionRecording = {
  readonly id: string;
  readonly bindings: ActionBindings;
  readonly persistence: Required<CompositionPersistence>;
};

function causedBy(error: unknown, original: unknown): boolean {
  const seen = new Set<unknown>();
  while (!seen.has(error)) {
    if (error === original) return true;
    seen.add(error);
    if (!(error instanceof Error) || !("cause" in error)) return false;
    error = error.cause;
  }
  return false;
}

/** Prepare each attempt before yielding to caller code. Invoke the returned operation once. */
export function prepareServiceAction<K extends keyof ServiceActionResults>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: ServiceActionRecording;
  readonly beforeLocal?: (tx: Tx) => Promise<void>;
  readonly completeLocal?: (tx: Tx, group: ActionGroupResult) => Promise<void>;
}) {
  const { db, context, kind, input, recording, beforeLocal, completeLocal } = options;
  if (
    ![
      "taskspaces.create",
      "taskspaces.createExact",
      "taskspaces.rename",
      "taskspaces.remove",
      "cards.remove",
      "cards.removeOne",
      "cards.update",
      "cards.create",
      "cards.squash",
      "cards.move",
      "cards.updatePositions",
      "cards.setLayer",
      "cards.setPartition",
      "cards.setStacking",
      "namespaces.create",
      "namespaces.rename",
      "namespaces.remove",
      "namespaces.setDefault",
      "layers.create",
      "layers.rename",
      "layers.remove",
      "layers.reorder",
      "partitions.create",
      "partitions.rename",
      "partitions.remove",
      "warps.create",
      "warps.update",
      "warps.remove",
      "inventories.create",
      "inventories.update",
      "inventories.remove",
      "inventories.stow",
      "inventories.take",
      "glues.create",
      "glues.remove",
      "scopes.create",
      "scopes.rename",
      "scopes.remove",
      "scopes.addMembers",
      "scopes.removeMembers",
      "scopes.createArea",
      "scopes.updateArea",
      "scopes.removeArea",
    ].includes(kind)
  )
    throw Error("Invalid service action kind");
  const families = {
    layers: "Layer",
    partitions: "Partition",
    warps: "Warp",
    inventories: "Inventory",
    glues: "Glue",
    scopes: "Scope",
    namespaces: "Namespace",
    cards: "Card",
    taskspaces: "Taskspace",
  } as const;
  const family = families[kind.split(".")[0] as keyof typeof families];
  if (beforeLocal !== undefined && typeof beforeLocal !== "function")
    throw Error("Invalid local entry hook");
  if (completeLocal !== undefined && typeof completeLocal !== "function")
    throw Error("Invalid local completion hook");
  const request = prepareInput(input);
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error(`${family} recording requires enter, leave and complete hooks`);
  const suppliedId = recording?.id,
    suppliedBindings = recording?.bindings;
  const hookFailures = new Set<unknown>();
  const retainHookFailure =
    <A extends unknown[]>(hook: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      try {
        await hook(...args);
      } catch (cause) {
        hookFailures.add(cause);
        throw cause;
      }
    };
  const finishLocal = completeLocal && retainHookFailure(completeLocal),
    complete = hooks.complete && retainHookFailure(hooks.complete);
  const startLocal = beforeLocal && retainHookFailure(beforeLocal),
    enter = hooks.enter && retainHookFailure(hooks.enter);
  const persistence: CompositionPersistence = {
    enter: startLocal
      ? async (tx, entry) => {
          await enter?.(tx, entry);
          if (entry.parentId === null) await startLocal(tx);
        }
      : enter,
    leave: hooks.leave && retainHookFailure(hooks.leave),
    complete: finishLocal
      ? async (tx: Tx, group: ActionGroupResult) => {
          await finishLocal(tx, group);
          await complete?.(tx, group);
        }
      : complete,
  };
  const value = createServiceContext(context);
  const recover = async () => {
    throw Error("Shared service actions do not perform filesystem recovery");
  };
  const serviceRegistry: ReturnType<typeof createServiceActionRegistryV3> = (
    kind === "cards.move"
      ? createServiceActionRegistryV8
      : kind === "taskspaces.createExact"
        ? createServiceActionRegistryV7
        : createServiceActionRegistryV3
  )({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const originalName = (request as { body?: { name?: unknown } } | null)?.body?.name;
  const name = typeof originalName === "string" ? originalName.trim() : undefined;
  let conflictCause: unknown;
  const registry = {
    ...serviceRegistry,
    async execute(...args: Parameters<typeof serviceRegistry.execute>) {
      try {
        return await serviceRegistry.execute(...args);
      } catch (cause) {
        // Remember only failures from the handler. Capture hooks keep their own errors.
        if (
          [
            "layers.create",
            "layers.rename",
            "partitions.create",
            "partitions.rename",
            "scopes.create",
            "scopes.rename",
          ].includes(kind) &&
          !(cause instanceof UnavailableError) &&
          isUniqueConstraintError(cause)
        )
          conflictCause = cause;
        throw cause;
      }
    },
  };
  const id = recording ? suppliedId! : uuidv7();
  const bindings = recording
    ? suppliedBindings!
    : createActionBindings({
        mode: "record",
        allocateId: uuidv7,
        now: () => Math.floor(Date.now() / 1000),
      });
  const schemaVersion = migrations.at(-1)!.idx;
  const execute = (persistence: CompositionPersistence) =>
    runActionGroup({
      db,
      registry,
      bindings,
      schemaVersion,
      invocation: { id, kind, contractVersion: serviceRegistry.contractVersion, input: request },
      createContext: (actions, db) => ({ actions, db, value }),
      enter: persistence.enter && retainHookFailure(persistence.enter),
      leave: persistence.leave && retainHookFailure(persistence.leave),
      complete: persistence.complete && retainHookFailure(persistence.complete),
    });
  return async () => {
    const host = serviceActionHost(db);
    if (!host && serviceWorkspaceFile(db))
      throw Error("Managed service writes require an enrolled action host");
    if (host && recording) throw Error("Managed service actions do not accept recording overrides");
    const group = await (
      host
        ? host({
            id,
            beforeLocal: startLocal,
            completeLocal: finishLocal,
            execute,
          })
        : execute(persistence)
    ).catch((cause: unknown) => {
      // Adapters may normalize SQL-shaped hook failures after rollback.
      for (const failure of hookFailures) if (causedBy(cause, failure)) throw failure;
      if (cause instanceof UnavailableError) throw cause;
      // The root latch retains the SQL failure before the service adds its name-specific error.
      if (name !== undefined && conflictCause !== undefined && causedBy(cause, conflictCause))
        throw new ConflictError(`A ${family.toLowerCase()} named "${name}" already exists`, {
          cause,
        });
      throw cause;
    });
    return { result: group.result as ServiceActionResults[K], group };
  };
}

/** Prepare managed adapters with capture owned by their connection's host. */
export function prepareHostedServiceAction<K extends keyof ServiceActionResults>({
  db,
  context,
  kind,
  input,
  beforeLocal,
  completeLocal,
}: Omit<Parameters<typeof prepareServiceAction<K>>[0], "recording">) {
  const execute = prepareServiceAction({ db, context, kind, input, beforeLocal, completeLocal });
  return async () => {
    if (!serviceActionHost(db))
      throw Error("Managed service writes require an enrolled action host");
    return execute();
  };
}
