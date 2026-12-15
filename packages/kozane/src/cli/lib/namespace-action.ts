/** Record namespace creation, default selection and deletion as version 3 children. */
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, Tx, ServiceContext } from "../../db/database.js";
import { namespaceTable } from "../../db/schema.js";
import { resolveShortId, findById } from "./short-id.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

type Request = { operation: "create"; name: string } | { operation: "default"; target: string };
type Resolution = { id: string; name: string; ids: string[] };

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (!value) throw Error("Invalid namespace action request");
  if (value.operation === "create" && typeof value.name === "string")
    return { operation: "create", name: value.name };
  if (value.operation === "default" && typeof value.target === "string")
    return { operation: "default", target: value.target };
  throw Error("Invalid namespace action request");
}

const readers = {
  defaultNamespace: defineCompositionReader({
    prepare(input: unknown): string {
      if (typeof input !== "string") throw Error("Invalid namespace reference");
      return input;
    },
    async read(db, target: string): Promise<Resolution> {
      const namespaces = await db
        .select({ id: namespaceTable.id, name: namespaceTable.name })
        .from(namespaceTable);
      const ids = namespaces.map(({ id }) => id);
      const id = resolveShortId(target, ids, "Namespace");
      return { id, ids, name: findById(namespaces, id, "Namespace").name };
    },
  }),
};

export async function changeNamespaceWithActions(
  options: Request & {
    readonly db: DB;
    readonly context: ServiceContext;
    readonly recording?: CliActionRecording;
  },
): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, recording } = options;
  const request = ownRequest(options),
    runtime = prepareCliReferenceAction(context, recording);
  let resolved: Resolution | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      operation: async (actions) => {
        if (request.operation === "create") {
          const created = (await actions.dispatch(["create"], "namespaces.create", {
            args: {},
            body: { name: request.name },
          })) as { id: string; name: string };
          resolved = { id: created.id, name: created.name, ids: [] };
        } else {
          resolved = await actions.read("defaultNamespace", request.target);
          await actions.dispatch(["default"], "namespaces.setDefault", {
            args: { namespaceId: resolved.id },
          });
        }
      },
    }),
  );
  return { ...resolved!, group };
}

export type NamespaceDeletionLocalWork = {
  readonly before: (tx: Tx, scope: Readonly<{ namespaceId: string }>) => Promise<void>;
  readonly complete: (tx: Tx) => Promise<void>;
};

/** Resolve one namespace and keep host-local image cleanup outside shared replay. */
export async function deleteNamespaceWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly target: string;
  readonly recording?: CliActionRecording;
  readonly local?: NamespaceDeletionLocalWork;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, target, recording, local } = options;
  if (typeof target !== "string") throw Error("Invalid namespace reference");
  const before = local?.before,
    complete = local?.complete;
  if (local !== undefined && (typeof before !== "function" || typeof complete !== "function"))
    throw Error("Namespace deletion requires before and complete local hooks");
  const runtime = prepareCliReferenceAction(context, recording, complete);
  let resolved: Resolution | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      enter: async (tx, entry) => {
        await persistence.enter?.(tx, entry);
        if (before && entry.parentId === runtime.id && entry.kind === "namespaces.remove")
          await before(tx, Object.freeze({ namespaceId: resolved!.id }));
      },
      readers,
      operation: async (actions) => {
        resolved = await actions.read("defaultNamespace", target);
        await actions.dispatch(["delete"], "namespaces.remove", {
          args: { namespaceId: resolved.id },
        });
      },
    }),
  );
  return { ...resolved!, group };
}
