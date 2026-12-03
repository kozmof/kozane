/** Prepare HTTP layer writes as shared service actions with owned routing and capture hooks. */
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV3,
  runActionGroup,
  type ActionBindings,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { ConflictError, UnavailableError, layers, prepareInput } from "@kozane/core/services";
import { isUniqueConstraintError } from "./api/utils.js";
import { createServiceContext, type DB, type ServiceContext } from "./database.js";

type LayerActionResults = {
  "layers.create": Awaited<ReturnType<typeof layers.create>>;
  "layers.rename": Awaited<ReturnType<typeof layers.rename>>;
  "layers.remove": Awaited<ReturnType<typeof layers.remove>>;
  "layers.reorder": Awaited<ReturnType<typeof layers.reorder>>;
};
export type LayerActionRecording = {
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
export function prepareLayerAction<K extends keyof LayerActionResults>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: LayerActionRecording;
}) {
  const { db, context, kind, input, recording } = options;
  if (!["layers.create", "layers.rename", "layers.remove", "layers.reorder"].includes(kind))
    throw Error("Invalid layer action kind");
  const request = prepareInput(input);
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("Layer recording requires enter, leave and complete hooks");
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
  const persistence = {
    enter: hooks.enter && retainHookFailure(hooks.enter),
    leave: hooks.leave && retainHookFailure(hooks.leave),
    complete: hooks.complete && retainHookFailure(hooks.complete),
  };
  const value = createServiceContext(context);
  const recover = async () => {
    throw Error("Layer actions do not perform filesystem recovery");
  };
  const serviceRegistry = createServiceActionRegistryV3({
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
          (kind === "layers.create" || kind === "layers.rename") &&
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
  return async () => {
    const group = await runActionGroup({
      db,
      registry,
      bindings,
      schemaVersion,
      invocation: { id, kind, contractVersion: 3, input: request },
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence,
    }).catch((cause: unknown) => {
      // Adapters may normalize SQL-shaped hook failures after rollback.
      for (const failure of hookFailures) if (causedBy(cause, failure)) throw failure;
      if (cause instanceof UnavailableError) throw cause;
      // The root latch retains the SQL failure before the service adds its name-specific error.
      if (name !== undefined && conflictCause !== undefined && causedBy(cause, conflictCause))
        throw new ConflictError(`A layer named "${name}" already exists`, { cause });
      throw cause;
    });
    return { result: group.result as LayerActionResults[K], group };
  };
}
