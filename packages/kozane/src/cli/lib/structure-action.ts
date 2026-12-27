/** Resolve namespaces and structure references before recording lifecycle changes. */
import { asc, eq } from "drizzle-orm";
import { ConflictError, UnavailableError } from "@kozane/core";
import {
  composeActions,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import { type DB, type ServiceContext } from "../../db/database.js";
import { isUniqueConstraintError } from "../../db/api/utils.js";
import { namespaceTable, layerTable, partitionTable } from "../../db/schema.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveLayerRef } from "./layer-ref.js";
import { resolveShortId } from "./short-id.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";

type Request = { kind: "layer" | "partition"; namespace?: string } & (
  | { operation: "create"; name: string }
  | { operation: "rename"; target: string; name: string }
  | { operation: "delete"; target: string }
);
type Target = { namespaceId: string; ids: string[]; targetId: string | null };

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (
    !value ||
    !["layer", "partition"].includes(value.kind) ||
    !["create", "rename", "delete"].includes(value.operation) ||
    (value.namespace !== undefined && typeof value.namespace !== "string") ||
    (value.operation !== "create" && typeof value.target !== "string") ||
    (value.operation !== "delete" && typeof value.name !== "string") ||
    (value.kind === "partition" && value.operation === "rename")
  )
    throw Error("Invalid structure action request");
  const common = {
    kind: value.kind,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
  };
  if (value.operation === "delete") return { ...common, operation: "delete", target: value.target };
  const name = value.name.trim();
  if (!name) throw Error(`${value.kind === "layer" ? "Layer" : "Partition"} name cannot be empty.`);
  return value.operation === "create"
    ? { ...common, operation: "create", name }
    : { ...common, operation: "rename", name, target: value.target };
}

const readers = {
  structureTarget: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Target> {
      const namespaces = await db
        .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
        .from(namespaceTable);
      const namespaceId = pickNamespaceId(namespaces, request.namespace);
      if (request.operation === "create") return { namespaceId, ids: [], targetId: null };
      if (request.kind === "layer") {
        const layers = await db
          .select({ id: layerTable.id, name: layerTable.name })
          .from(layerTable)
          .where(eq(layerTable.namespaceId, namespaceId))
          .orderBy(asc(layerTable.position), asc(layerTable.id));
        return {
          namespaceId,
          ids: layers.map(({ id }) => id),
          targetId: resolveLayerRef(layers, request.target),
        };
      }
      const partitions = await db
        .select({ id: partitionTable.id })
        .from(partitionTable)
        .where(eq(partitionTable.namespaceId, namespaceId))
        .orderBy(asc(partitionTable.id));
      const ids = partitions.map(({ id }) => id);
      return { namespaceId, ids, targetId: resolveShortId(request.target, ids, "Partition") };
    },
  }),
};

export async function changeStructureWithActions(
  options: Request & {
    readonly db: DB;
    readonly context: ServiceContext;
  },
): Promise<{
  readonly namespaceId: string;
  readonly targetId: string;
  readonly ids: string[];
  readonly position: number | null;
  readonly group: ActionGroupResult;
}> {
  const { db, context } = options;
  const request = ownRequest(options),
    runtime = prepareCliReferenceAction(context);
  let resolved: Target | undefined, created: { id: string; position?: number } | undefined;
  let nameConflict = false,
    captureFailed = false;
  function protect<Args extends unknown[]>(hook: ((...args: Args) => Promise<void>) | undefined) {
    return (
      hook &&
      (async (...args: Args) => {
        try {
          await hook(...args);
        } catch (error) {
          captureFailed = true;
          throw error;
        }
      })
    );
  }
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActions({
      db,
      ...runtime,
      ...persistence,
      enter: protect(persistence.enter),
      leave: protect(persistence.leave),
      complete: protect(persistence.complete),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("structureTarget", request);
        try {
          if (request.operation === "create")
            created = (await actions.dispatch(
              ["create"],
              request.kind === "layer" ? "layers.create" : "partitions.create",
              {
                args: { namespaceId: resolved.namespaceId },
                body: { name: request.name },
              },
            )) as { id: string; position?: number };
          else if (request.operation === "rename")
            await actions.dispatch(["rename"], "layers.rename", {
              args: { namespaceId: resolved.namespaceId, layerId: resolved.targetId! },
              body: { name: request.name },
            });
          else if (request.kind === "layer")
            await actions.dispatch(["delete"], "layers.remove", {
              args: { namespaceId: resolved.namespaceId, layerId: resolved.targetId! },
            });
          else
            await actions.dispatch(["delete"], "partitions.remove", {
              args: { namespaceId: resolved.namespaceId, partitionId: resolved.targetId! },
            });
        } catch (error) {
          nameConflict =
            request.operation !== "delete" &&
            isUniqueConstraintError(error) &&
            (!(error instanceof ConflictError) ||
              (error.message === `A ${request.kind} named "${request.name}" already exists` &&
                isUniqueConstraintError(error.cause)));
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    // The action latch retains the SQL error. Restore the service wording after rollback.
    if (
      nameConflict &&
      !captureFailed &&
      !(error instanceof UnavailableError) &&
      isUniqueConstraintError(error) &&
      request.operation !== "delete"
    )
      throw new ConflictError(`A ${request.kind} named "${request.name}" already exists`, {
        cause: error,
      });
    throw error;
  });
  return {
    namespaceId: resolved!.namespaceId,
    ids: resolved!.ids,
    targetId: created?.id ?? resolved!.targetId!,
    position: created?.position ?? null,
    group,
  };
}
