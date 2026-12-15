/** Resolve the selected namespace's warp before recording its deletion. */
import { asc, eq } from "drizzle-orm";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import { namespaceTable, warpTable } from "../../db/schema.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveShortId } from "./short-id.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

type Request = { warp: string; namespace?: string };
type Resolution = { namespaceId: string; warpId: string; ids: string[] };

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (
    !value ||
    typeof value.warp !== "string" ||
    (value.namespace !== undefined && typeof value.namespace !== "string")
  )
    throw Error("Invalid warp deletion request");
  return {
    warp: value.warp,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
  };
}

const readers = {
  warpTarget: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Resolution> {
      const namespaces = await db
        .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
        .from(namespaceTable);
      const namespaceId = pickNamespaceId(namespaces, request.namespace);
      const warps = await db
        .select({ id: warpTable.id })
        .from(warpTable)
        .where(eq(warpTable.namespaceId, namespaceId))
        .orderBy(asc(warpTable.id));
      const ids = warps.map(({ id }) => id);
      return { namespaceId, ids, warpId: resolveShortId(request.warp, ids, "Warp") };
    },
  }),
};

export async function deleteWarpWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly warp: string;
  readonly namespace?: string;
  readonly recording?: CliActionRecording;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, warp, namespace, recording } = options;
  const request = ownRequest({ warp, namespace });
  const runtime = prepareCliReferenceAction(context, recording);
  let resolved: Resolution | undefined;
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      operation: async (actions) => {
        resolved = await actions.read("warpTarget", request);
        await actions.dispatch(["delete"], "warps.remove", {
          args: { namespaceId: resolved.namespaceId, warpId: resolved.warpId },
        });
      },
    }),
  );
  return { ...resolved!, group };
}
