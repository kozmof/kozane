/** Prepare the version 7 exact-name shared identity before host directory claiming. */
import { v7 as uuidv7 } from "uuid";
import {
  createActionBindings,
  createServiceActionRegistryV7,
  runActionGroup,
  type ActionGroupResult,
  type CompositionPersistence,
} from "@kozane/core/actions";
import { migrations } from "@kozane/core/migrations";
import { prepareInput, taskspaces } from "@kozane/core/services";
import { createServiceContext, type DB, type Tx, type ServiceContext } from "./database.js";
import type { ServiceActionRecording } from "./service-actions.js";
import { serviceActionHost, serviceWorkspaceFile } from "./service-action-host.js";
export type ExactTaskspaceCreationRecording = ServiceActionRecording;
type Shared = Awaited<ReturnType<typeof taskspaces.createExact>>;
export function prepareExactTaskspaceCreationAction(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly namespaceId: string;
  readonly body: Record<string, unknown>;
  readonly complete: (tx: Tx, shared: Readonly<Shared>) => Promise<void>;
  readonly recording?: ExactTaskspaceCreationRecording;
}): () => Promise<{ result: Shared; group: ActionGroupResult }> {
  const { db, context, namespaceId, body, complete, recording } = options;
  if (typeof complete !== "function")
    throw Error("Exact taskspace creation requires a completion hook");
  const request = prepareInput(body);
  const hooks: CompositionPersistence = recording ? { ...recording.persistence } : {};
  if (
    recording &&
    [hooks.enter, hooks.leave, hooks.complete].some((hook) => typeof hook !== "function")
  )
    throw Error("Exact taskspace recording requires enter, leave and complete hooks");
  const id = recording ? recording.id : uuidv7(),
    bindings = recording
      ? recording.bindings
      : createActionBindings({
          mode: "record",
          allocateId: uuidv7,
          now: () => Math.floor(Date.now() / 1000),
        }),
    value = createServiceContext(context);
  const failures = new Set<unknown>();
  const retain =
    <A extends unknown[]>(hook: (...args: A) => Promise<void>) =>
    async (...args: A) => {
      try {
        await hook(...args);
      } catch (cause) {
        failures.add(cause);
        throw cause;
      }
    };
  const enter = hooks.enter && retain(hooks.enter),
    leave = hooks.leave && retain(hooks.leave),
    publish = hooks.complete && retain(hooks.complete),
    finish = retain(complete);
  const recover = async () => {
    throw Error("Shared exact creation does not perform filesystem recovery");
  };
  const registry = createServiceActionRegistryV7({
    "taskspaces.createFile": { recover },
    "taskspaces.saveFile": { recover },
    "taskspaces.createDirectory": { recover },
    "taskspaces.renameEntry": { recover },
    "taskspaces.removeEntry": { recover },
  });
  const completeLocal = async (tx: Tx, group: ActionGroupResult) => {
    const shared = group.result as Shared;
    await finish(
      tx,
      Object.freeze({
        ...shared,
        createdAt: new Date(shared.createdAt.getTime()),
        updatedAt: new Date(shared.updatedAt.getTime()),
      }),
    );
  };
  const persistence: CompositionPersistence = {
    enter,
    leave,
    complete: async (tx, group) => {
      await completeLocal(tx, group);
      await publish?.(tx, group);
    },
  };
  const execute = (persistence: CompositionPersistence) =>
    runActionGroup({
      db,
      registry,
      bindings,
      schemaVersion: migrations.at(-1)!.idx,
      invocation: {
        id,
        kind: "taskspaces.createExact",
        contractVersion: 7,
        input: { args: { namespaceId }, body: request },
      },
      createContext: (actions, db) => ({ actions, db, value }),
      ...persistence,
    });
  return async () => {
    const host = serviceActionHost(db);
    if (!host && serviceWorkspaceFile(db))
      throw Error("Managed service writes require an enrolled action host");
    if (host && recording) throw Error("Managed service actions do not accept recording overrides");
    const group = await (host ? host({ id, completeLocal, execute }) : execute(persistence)).catch(
      (cause: unknown) => {
        const seen = new Set<unknown>();
        let current = cause;
        while (!seen.has(current)) {
          if (failures.has(current)) throw current;
          seen.add(current);
          if (!(current instanceof Error) || !("cause" in current)) break;
          current = current.cause;
        }
        throw cause;
      },
    );
    return { group, result: group.result as Shared };
  };
}
