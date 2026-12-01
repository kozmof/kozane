/** Resolve scope and card references through a reader before dispatching a version 3 child. */
import { eq } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import { namespaceTable, scopeTable, cardTable, partitionTable } from "../../db/schema.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveShortId } from "./short-id.js";
import { prepareCliReferenceAction, type CliActionRecording } from "./reference-action.js";

type Operation = "delete" | "add" | "remove";
type Request = { operation: Operation; scope: string; namespace?: string; cards: string[] };
type Resolution = {
  scopeId: string;
  scopeIds: string[];
  namespaceId: string | null;
  cardIds: string[];
};

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (
    !value ||
    !["delete", "add", "remove"].includes(value.operation) ||
    typeof value.scope !== "string" ||
    (value.namespace !== undefined && typeof value.namespace !== "string")
  )
    throw Error("Invalid scope action request");
  const cards: string[] = [];
  if (value.operation !== "delete") {
    if (!Array.isArray(value.cards)) throw Error("Invalid scope card references");
    const fields = Object.getOwnPropertyDescriptors(value.cards as object);
    const length = fields.length.value;
    if (
      typeof length !== "number" ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > 100_000 ||
      Reflect.ownKeys(fields).length !== length + 1
    )
      throw Error("Invalid scope card references");
    for (let index = 0; index < length; index++) {
      const field = fields[index];
      if (!field || !("value" in field) || typeof field.value !== "string")
        throw Error("Invalid scope card references");
      cards.push(field.value);
    }
  }
  return {
    operation: value.operation,
    scope: value.scope,
    cards,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
  };
}

const readers = {
  scopeTargets: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Resolution> {
      let namespaceId: string | null = null;
      if (request.operation !== "delete") {
        const namespaces = await db
          .select({ id: namespaceTable.id, isDefault: namespaceTable.isDefault })
          .from(namespaceTable);
        namespaceId = pickNamespaceId(namespaces, request.namespace);
      }
      const scopes = await db.select({ id: scopeTable.id, name: scopeTable.name }).from(scopeTable);
      const scopeIds = scopes.map(({ id }) => id),
        scopeId = resolveShortId(request.scope, scopeIds, "Scope");
      if (request.operation === "delete") return { scopeId, scopeIds, namespaceId, cardIds: [] };
      const cards = await db
        .select({ id: cardTable.id, namespaceId: partitionTable.namespaceId })
        .from(cardTable)
        .innerJoin(partitionTable, eq(cardTable.partitionId, partitionTable.id));
      const allIds = cards.map(({ id }) => id);
      return {
        scopeId,
        scopeIds,
        namespaceId,
        cardIds: request.cards.map((id) => resolveShortId(id, allIds, "Card")),
      };
    },
  }),
};

export async function changeScopeWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly operation: Operation;
  readonly scope: string;
  readonly cards?: readonly string[];
  readonly namespace?: string;
  readonly recording?: CliActionRecording;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, operation, scope, cards, namespace, recording } = options;
  const request = ownRequest({ operation, scope, cards, namespace });
  const runtime = prepareCliReferenceAction(context, recording);
  let resolved: Resolution | undefined;
  let membershipError: ValidationError | undefined;
  const group = await composeActionsV3({
    db,
    ...runtime,
    readers,
    operation: async (actions) => {
      resolved = await actions.read("scopeTargets", request);
      if (request.operation === "delete")
        await actions.dispatch(["delete"], "scopes.removeWorkspace", {
          args: { scopeId: resolved.scopeId },
        });
      else {
        try {
          await actions.dispatch(
            ["members"],
            request.operation === "add" ? "scopes.addMembers" : "scopes.removeMembers",
            {
              args: { namespaceId: resolved.namespaceId!, scopeId: resolved.scopeId },
              body: { cardIds: resolved.cardIds },
            },
          );
        } catch (error) {
          if (error instanceof ValidationError) membershipError = error;
          throw error;
        }
      }
      return resolved;
    },
  }).catch((error: unknown) => {
    // The root rethrows its latched failure, so translate the service error after rollback.
    if (membershipError && error === membershipError)
      throw Error(
        membershipError.message === "Some cards do not belong to this namespace"
          ? "Cards must belong to the selected namespace."
          : "Scope not found.",
        { cause: error },
      );
    throw error;
  });
  return { ...resolved!, group };
}
