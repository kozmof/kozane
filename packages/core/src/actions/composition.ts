import { type DB, type Tx } from "../database.js";
import { ValidationError } from "../errors.js";
import { prepareInput } from "../services/prepare-input.js";
import { createActionBindings, type ActionBindingMap, type ActionBindings } from "./bindings.js";
import { type ActionInputs, type SyncableActionKind } from "./contracts.js";
import {
  freezeActionInput,
  runActionGroup,
  type ActionFrameAccess,
  type ActionGroupResult,
  type ActionExecutionRecord,
  type ActionInvocation,
} from "./execution.js";
import { prepareActionInput } from "./invocation.js";
import { actionInputLimits } from "./input-limits.js";
import {
  createActionRegistry,
  type ActionHandlers,
  type defineActionRegistry,
} from "./registry.js";
import { type ActionReplaySession } from "./replay.js";
import { withActionServiceFrame } from "./service-frame.js";

export type CompositionReadHandle = Pick<Tx, "select" | "selectDistinct" | "query">;
export interface CompositionReader<I, O> {
  prepare(input: unknown): I;
  read(db: CompositionReadHandle, input: I): Promise<O>;
}
export function defineCompositionReader<I, O>(
  reader: CompositionReader<I, O>,
): CompositionReader<I, O> {
  return Object.freeze({ ...reader });
}
export type CompositionReaders = Record<
  string,
  {
    prepare(input: unknown): unknown;
    read(db: CompositionReadHandle, input: never): Promise<unknown>;
  }
>;
export interface CompositionAccess<
  R extends CompositionReaders,
  Inputs extends object = ActionInputs,
  Kind extends keyof Inputs & string = Extract<SyncableActionKind, keyof Inputs & string>,
> {
  read<K extends keyof R & string>(
    kind: K,
    input: Parameters<R[K]["read"]>[1],
  ): Promise<Awaited<ReturnType<R[K]["read"]>>>;
  dispatch<K extends Kind>(path: readonly string[], kind: K, input: Inputs[K]): Promise<unknown>;
}
export interface CompositionContext<C> {
  readonly value: C;
  readonly db: Tx;
  readonly actions: ActionFrameAccess;
  readonly recordComposition?: () => Promise<unknown>;
}

/** Install the registered list interpreter once for the whole contract version. */
export function createCompositionRegistry<C>(
  schemaVersions: readonly number[],
  handlers: Omit<ActionHandlers<CompositionContext<C>>, "system.compose">,
) {
  if (Object.hasOwn(handlers, "system.compose"))
    throw new TypeError("Composition owns the system.compose handler");
  return createActionRegistry<CompositionContext<C>>(schemaVersions, {
    ...handlers,
    "system.compose": {
      replay: async (input, execution) => {
        const { context } = execution;
        if (execution.bindings.mode === "record" && context.recordComposition)
          return context.recordComposition();
        for (const child of input.body.children) {
          await context.actions.dispatch(child.path, child.kind, child.input, child.id);
        }
      },
    },
  });
}
type Registry<C, Inputs extends object = ActionInputs> = ReturnType<
  typeof defineActionRegistry<Inputs, CompositionContext<C>>
>;
export interface CompositionPersistence {
  readonly enter?: (db: Tx, execution: Omit<ActionExecutionRecord, "generated">) => Promise<void>;
  readonly leave?: (db: Tx, actionId: string, parentId: string | null) => Promise<void>;
  readonly complete?: (db: Tx, group: ActionGroupResult) => Promise<void>;
}
type RecordedChild = {
  readonly id: string;
  readonly path: readonly string[];
  readonly kind: string;
  readonly input: unknown;
};
export type CompositionOptions<
  C,
  R extends CompositionReaders,
  Inputs extends object = ActionInputs,
  Kind extends keyof Inputs & string = Extract<SyncableActionKind, keyof Inputs & string>,
> = CompositionPersistence & {
  readonly db: DB;
  readonly id: string;
  readonly schemaVersion: number;
  readonly registry: Registry<C, Inputs>;
  readonly bindings: ActionBindings;
  readonly value: C;
  readonly readers: R;
  readonly operation: (access: CompositionAccess<R, Inputs, Kind>) => Promise<unknown>;
};
function readHandle(db: Tx, actions: ActionFrameAccess): CompositionReadHandle {
  const handle = Object.freeze({
    select: db.select.bind(db),
    selectDistinct: db.selectDistinct.bind(db),
    query: db.query,
  });
  const forbidden = new Set([
    "db",
    "insert",
    "update",
    "delete",
    "run",
    "all",
    "get",
    "values",
    "records",
    "transaction",
    "$client",
    "session",
  ]);
  return new Proxy(handle, {
    get(target, property, receiver) {
      if (forbidden.has(String(property)))
        actions.fail(new ValidationError("Composition readers expose query builders only"));
      return Reflect.get(target, property, receiver);
    },
  });
}
function finalizedGroup(
  group: ActionGroupResult,
  children: readonly RecordedChild[],
  prepareComposition: (input: unknown) => unknown,
): ActionGroupResult {
  const input = freezeActionInput(prepareComposition({ args: {}, body: { children } }));
  const invocation = Object.freeze({ ...group.invocation, input });
  const executions = Object.freeze(
    group.executions.map((entry) =>
      entry.parentId === null ? Object.freeze({ ...entry, input }) : entry,
    ),
  );
  return Object.freeze({ ...group, invocation, executions });
}

/** Record the callback's direct calls once. The public facade never exposes a transaction handle. */
export function composeActions<C, R extends CompositionReaders>(
  options: CompositionOptions<C, R>,
): Promise<ActionGroupResult> {
  return composeActionsForContract<C, R, ActionInputs, SyncableActionKind>(options, 1, (input) =>
    prepareActionInput("system.compose", input),
  );
}

/** Shared execution machinery; each wrapper supplies its pinned envelope validator. */
export async function composeActionsForContract<
  C,
  R extends CompositionReaders,
  Inputs extends object,
  Kind extends keyof Inputs & string,
>(
  options: CompositionOptions<C, R, Inputs, Kind>,
  contractVersion: number,
  prepareComposition: (input: unknown) => unknown,
): Promise<ActionGroupResult> {
  const { db, id, schemaVersion, registry, bindings, value, operation, enter, leave, complete } =
    options;
  if (registry.contractVersion !== contractVersion)
    throw new TypeError(`Composition requires action contract ${contractVersion}`);
  if (bindings.mode !== "record") throw new TypeError("Composition callbacks are recording-only");
  if (typeof operation !== "function") throw new TypeError("Composition requires a callback");
  const readers = new Map(
    Object.entries(options.readers).map(([name, input]) => {
      const reader = { ...input };
      if (typeof reader?.prepare !== "function" || typeof reader.read !== "function")
        throw new TypeError(`Invalid composition reader: ${name}`);
      return [name, Object.freeze(reader)] as const;
    }),
  );
  const children: RecordedChild[] = [];
  let output: ActionGroupResult | undefined;
  await runActionGroup({
    db,
    registry,
    schemaVersion,
    bindings,
    invocation: {
      id,
      kind: "system.compose",
      contractVersion: registry.contractVersion,
      input: { args: {}, body: { children: [] } },
    },
    createContext: (actions, handle): CompositionContext<C> => {
      if (actions.id !== id) return Object.freeze({ value, db: handle, actions });
      let dispatching = false;
      let preparing = false;
      function prepare<T>(operation: () => T): T {
        actions.check();
        if (preparing || dispatching)
          actions.fail(new ValidationError("Composition calls must be awaited sequentially"));
        preparing = true;
        try {
          const prepared = operation();
          actions.check();
          return prepared;
        } finally {
          preparing = false;
        }
      }
      // Reserve preparation synchronously before input copying can reenter.
      // Dispatched shared services enforce capture in their own handler frames.
      const methods: CompositionAccess<R, Inputs, Kind> = Object.freeze({
        read: <K extends keyof R & string>(kind: K, input: Parameters<R[K]["read"]>[1]) =>
          withActionServiceFrame<Awaited<ReturnType<R[K]["read"]>>>(
            handle,
            async (): Promise<Awaited<ReturnType<R[K]["read"]>>> => {
              const { reader, prepared } = prepare(() => {
                const reader = readers.get(kind);
                if (!reader) throw new ValidationError(`Unknown composition reader: ${kind}`);
                return { reader, prepared: reader.prepare(prepareInput(input)) };
              });
              return (await reader.read(readHandle(handle, actions), prepared as never)) as Awaited<
                ReturnType<R[K]["read"]>
              >;
            },
          ),
        dispatch: <K extends Kind>(path: readonly string[], kind: K, input: Inputs[K]) => {
          let reserved = false;
          const work = withActionServiceFrame(handle, async () => {
            const { copied, keys } = prepare(() => ({
              copied: prepareInput(input, actionInputLimits(kind)),
              keys: prepareInput([...path]),
            }));
            dispatching = true;
            reserved = true;
            const child = await actions.dispatch(keys, kind, copied);
            children.push({ id: child.id, path: keys, kind, input: copied });
            return child.result;
          });
          void work.then(
            () => {
              if (reserved) dispatching = false;
            },
            () => {
              if (reserved) dispatching = false;
            },
          );
          return work;
        },
      });
      const forbidden = new Set([
        "db",
        "insert",
        "update",
        "delete",
        "run",
        "all",
        "get",
        "values",
        "select",
        "selectDistinct",
        "query",
        "records",
        "transaction",
        "$client",
      ]);
      const access = new Proxy(methods, {
        get(target, property, receiver) {
          if (forbidden.has(String(property)))
            actions.fail(
              new ValidationError("Composition callbacks use registered readers and dispatch"),
            );
          return Reflect.get(target, property, receiver);
        },
      });
      return Object.freeze({
        value,
        db: handle,
        actions,
        recordComposition: () => operation(access),
      });
    },
    enter,
    leave,
    complete: async (handle, group) => {
      const finalized = finalizedGroup(group, children, prepareComposition);
      await complete?.(handle, finalized);
      output = finalized;
    },
  });
  if (!output) throw new Error("Composition did not complete");
  return output;
}

/** Interpret the frozen list with no callback or recording-time read helper execution. */
export async function replayComposition<C, Inputs extends object = ActionInputs>(
  options: CompositionPersistence &
    (
      | { readonly db: DB; readonly session?: never }
      | { readonly session: ActionReplaySession; readonly db?: never }
    ) & {
      readonly schemaVersion: number;
      readonly registry: Registry<C, Inputs>;
      readonly invocation: ActionInvocation;
      readonly generated: ActionBindingMap;
      readonly value: C;
    },
): Promise<ActionGroupResult> {
  const { schemaVersion, registry, invocation, generated, value, enter, leave, complete } = options;
  const session = options.session;
  const db = session ? undefined : options.db;
  const { input, ...envelope } = invocation;
  if (envelope.kind !== "system.compose")
    throw new TypeError("Expected a system.compose invocation");
  const prepared = Object.freeze({
    ...envelope,
    input: freezeActionInput(prepareInput(input, actionInputLimits(envelope.kind))),
  });
  const groupOptions = {
    schemaVersion,
    registry,
    invocation: prepared,
    bindings: createActionBindings({ mode: "replay", bindings: generated }),
    createContext: (actions: ActionFrameAccess, handle: Tx) =>
      Object.freeze({ value, db: handle, actions }),
    enter,
    leave,
    complete,
  };
  if (session) return session.replay(groupOptions);
  if (!db) throw new TypeError("Composition replay requires a database or session");
  return runActionGroup({ ...groupOptions, db });
}
