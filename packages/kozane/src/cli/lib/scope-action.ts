/** Record workspace scope creation and resolve references before scope changes. */
import { eq } from "drizzle-orm";
import { ConflictError, UnavailableError, ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import { namespaceTable, scopeTable, cardTable, partitionTable } from "../../db/schema.js";
import { pickNamespaceId } from "./namespace-selection.js";
import { resolveShortId } from "./short-id.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";
import { ownCardReferences } from "./card-reference-input.js";
import { isUniqueConstraintError } from "../../db/api/utils.js";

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
  const cards =
    value.operation === "delete"
      ? []
      : ownCardReferences(value.cards, "Invalid scope card references");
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

export async function createScopeWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly name: string;
}): Promise<{ readonly id: string; readonly name: string; readonly group: ActionGroupResult }> {
  const { db, context, name: suppliedName } = options;
  if (typeof suppliedName !== "string") throw Error("Invalid scope name");
  const name = suppliedName.trim();
  if (!name) throw Error("Scope name cannot be empty.");
  const runtime = prepareCliReferenceAction(context);
  const conflictMessage = `A scope named "${name}" already exists`;
  let created: { id: string } | undefined;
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
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      enter: protect(persistence.enter),
      leave: protect(persistence.leave),
      complete: protect(persistence.complete),
      readers: {},
      operation: async (actions) => {
        try {
          created = (await actions.dispatch(["create"], "scopes.create", {
            // The legacy routing field is unused by workspace-wide scope creation.
            args: { namespaceId: "" },
            body: { name },
          })) as { id: string };
        } catch (error) {
          nameConflict =
            isUniqueConstraintError(error) &&
            (!(error instanceof ConflictError) || error.message === conflictMessage);
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    // Restore service wording only after rollback, keeping capture and rollback failures intact.
    if (
      nameConflict &&
      !captureFailed &&
      !(error instanceof UnavailableError) &&
      isUniqueConstraintError(error)
    )
      throw new ConflictError(conflictMessage, { cause: error });
    throw error;
  });
  return { id: created!.id, name, group };
}

export async function changeScopeWithActions(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly operation: Operation;
  readonly scope: string;
  readonly cards?: readonly string[];
  readonly namespace?: string;
}): Promise<Resolution & { readonly group: ActionGroupResult }> {
  const { db, context, operation, scope, cards, namespace } = options;
  const request = ownRequest({ operation, scope, cards, namespace });
  const runtime = prepareCliReferenceAction(context);
  let resolved: Resolution | undefined;
  let membershipError: ValidationError | undefined;
  let captureFailed = false;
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
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      enter: protect(persistence.enter),
      leave: protect(persistence.leave),
      complete: protect(persistence.complete),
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
    }),
  ).catch((error: unknown) => {
    // The root rethrows its latched failure, so translate the service error after rollback.
    if (!captureFailed && membershipError && error === membershipError)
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
