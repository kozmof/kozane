import { withActionService } from "../actions/service-frame.js";
import { and, eq, getTableColumns, inArray } from "drizzle-orm";
import { partitionTable, cardTable, glueRelTable, scopeRelTable, scopeTable } from "../schema.js";
import type { NeedsDB, ReadsNamespace, NeedsScope, Card, ScopeRel } from "../database-types.js";
import { assertFound, columnCount, type BatchResult } from "./utils.js";
import { cardsBelongToNamespace } from "./card.js";
import { withTx, type DB, type Tx } from "../database.js";
import { chunked } from "../constants/index.js";

type ScopeRelKey = NeedsScope & { cardId: string };

export async function getAllCardsByScope({ db, scopeId }: NeedsScope): Promise<Card[]> {
  return db
    .select(getTableColumns(cardTable))
    .from(cardTable)
    .innerJoin(scopeRelTable, eq(scopeRelTable.cardId, cardTable.id))
    .where(eq(scopeRelTable.scopeId, scopeId));
}

export type CardWithPartitionName = Card & { partitionName: string; glueId: string | null };

export async function getCardsByScopeWithPartitionName({
  db,
  scopeId,
}: NeedsScope): Promise<CardWithPartitionName[]> {
  return db
    .select({
      ...getTableColumns(cardTable),
      partitionName: partitionTable.name,
      glueId: glueRelTable.glueId,
    })
    .from(cardTable)
    .innerJoin(scopeRelTable, eq(scopeRelTable.cardId, cardTable.id))
    .innerJoin(partitionTable, eq(cardTable.partitionId, partitionTable.id))
    .leftJoin(glueRelTable, eq(glueRelTable.cardId, cardTable.id))
    .where(eq(scopeRelTable.scopeId, scopeId));
}

export async function addScopeRel(args: {
  db: DB;
  scopeId: string;
  cardId: string;
}): Promise<void> {
  args = { ...args };
  return withActionService<void>(args.db, async () => {
    return withTx(args.db, (tx) => addScopeRelInTx({ ...args, db: tx }));
  });
}

export async function addScopeRelInTx({
  db,
  scopeId,
  cardId,
}: {
  db: Tx;
  scopeId: string;
  cardId: string;
}): Promise<void> {
  return withActionService<void>(db, async () => {
    await addScopeRelsInTx({ db, scopeId, cardIds: [cardId] });
  });
}

export async function removeScopeRel({ db, scopeId, cardId }: ScopeRelKey): Promise<void> {
  return withActionService<void>(db, async () => {
    const deleted = await db
      .delete(scopeRelTable)
      .where(and(eq(scopeRelTable.scopeId, scopeId), eq(scopeRelTable.cardId, cardId)))
      .returning({ scopeId: scopeRelTable.scopeId });
    assertFound(deleted, `ScopeRel scopeId=${scopeId} cardId=${cardId}`);
  });
}

type AddScopeRels = { db: DB; scopeId: string; cardIds: string[] };

/** Check membership and insert only missing rows inside one serialized write transaction. */
export async function addScopeRels(args: AddScopeRels): Promise<void> {
  args = { ...args };
  return withActionService<void>(args.db, async () => {
    return withTx(args.db, (tx) => addScopeRelsInTx({ ...args, db: tx }));
  });
}

export async function addScopeRelsInTx({
  db,
  scopeId,
  cardIds,
}: Omit<AddScopeRels, "db"> & { db: Tx }): Promise<void> {
  return withActionService<void>(db, async () => {
    for (const batch of chunked([...new Set(cardIds)], {
      columnsPerRow: columnCount(scopeRelTable),
    })) {
      const existing = new Set(
        (
          await db
            .select({ cardId: scopeRelTable.cardId })
            .from(scopeRelTable)
            .where(and(eq(scopeRelTable.scopeId, scopeId), inArray(scopeRelTable.cardId, batch)))
        ).map(({ cardId }) => cardId),
      );
      const missing = batch.filter((cardId) => !existing.has(cardId));
      if (missing.length)
        await db.insert(scopeRelTable).values(missing.map((cardId) => ({ scopeId, cardId })));
    }
  });
}

type AddScopeMembers = { db: DB; scopeId: string; namespaceId: string; cardIds: string[] };

/**
 * Distinguish a missing scope from cards outside the namespace so routes can report the
 * correct failure.
 */
export type ScopeMemberResult = BatchResult<"foreign-cards" | "foreign-scope">;

/** Add cards to an existing scope after verifying that every card belongs to the namespace. */
export async function addScopeMembers(args: AddScopeMembers): Promise<ScopeMemberResult> {
  args = { ...args };
  return withActionService<ScopeMemberResult>(args.db, async () => {
    return withTx(args.db, (tx) => addScopeMembersInTx({ ...args, db: tx }));
  });
}
export async function addScopeMembersInTx({
  db: tx,
  scopeId,
  namespaceId,
  cardIds,
}: Omit<AddScopeMembers, "db"> & { db: Tx }): Promise<ScopeMemberResult> {
  return withActionService<ScopeMemberResult>(tx, async () => {
    const scope = await tx
      .select({ id: scopeTable.id })
      .from(scopeTable)
      .where(eq(scopeTable.id, scopeId))
      .get();
    if (!scope) return { ok: false, reason: "foreign-scope" };

    const owned = await cardsBelongToNamespace({ db: tx, namespaceId, cardIds });
    if (!owned.ok) return owned;

    await addScopeRelsInTx({ db: tx, scopeId, cardIds });

    return { ok: true };
  });
}

type RemoveScopeMembers = NeedsScope & { cardIds: string[] };
export async function removeScopeMembers({
  db,
  scopeId,
  cardIds,
}: RemoveScopeMembers): Promise<void> {
  return withActionService<void>(db, async () => {
    await db
      .delete(scopeRelTable)
      .where(and(eq(scopeRelTable.scopeId, scopeId), inArray(scopeRelTable.cardId, cardIds)));
  });
}

type RemoveScopeMembersFromNamespace = {
  db: DB;
  scopeId: string;
  cardIds: string[];
  namespaceId: string;
};
/** Remove cards from an existing scope after verifying card ownership in the namespace. */
export async function removeScopeMembersFromNamespace(
  args: RemoveScopeMembersFromNamespace,
): Promise<ScopeMemberResult> {
  args = { ...args };
  return withActionService<ScopeMemberResult>(args.db, async () => {
    return withTx(args.db, (tx) => removeScopeMembersFromNamespaceInTx({ ...args, db: tx }));
  });
}
export async function removeScopeMembersFromNamespaceInTx({
  db: tx,
  scopeId,
  namespaceId,
  cardIds,
}: Omit<RemoveScopeMembersFromNamespace, "db"> & { db: Tx }): Promise<ScopeMemberResult> {
  return withActionService<ScopeMemberResult>(tx, async () => {
    const scope = await tx
      .select({ id: scopeTable.id })
      .from(scopeTable)
      .where(eq(scopeTable.id, scopeId))
      .get();
    if (!scope) return { ok: false, reason: "foreign-scope" };

    const owned = await cardsBelongToNamespace({ db: tx, namespaceId, cardIds });
    if (!owned.ok) return owned;

    await removeScopeMembers({ db: tx, scopeId, cardIds });
    return { ok: true };
  });
}

type GetScopeRelsByCards = NeedsDB & { cardIds: string[] };

/**
 * Get memberships for a known set of card IDs. For board queries, use {@link
 * getScopeRelsByNamespace}.
 */
export async function getScopeRelsByCards({
  db,
  cardIds,
}: GetScopeRelsByCards): Promise<ScopeRel[]> {
  if (cardIds.length === 0) return [];
  return db.select().from(scopeRelTable).where(inArray(scopeRelTable.cardId, cardIds));
}

/**
 * Read all scope memberships for a namespace using joins, as `getGlueRelsByNamespace` does.
 * The `scope_rel_card` index supports lookup by card because the primary key begins with
 * `scope_id`.
 */
export async function getScopeRelsByNamespace({
  db,
  namespaceId,
}: ReadsNamespace): Promise<ScopeRel[]> {
  return db
    .select(getTableColumns(scopeRelTable))
    .from(scopeRelTable)
    .innerJoin(cardTable, eq(cardTable.id, scopeRelTable.cardId))
    .innerJoin(partitionTable, eq(partitionTable.id, cardTable.partitionId))
    .where(eq(partitionTable.namespaceId, namespaceId));
}
