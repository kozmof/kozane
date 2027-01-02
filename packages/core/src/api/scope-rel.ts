import { eq, getTableColumns, inArray } from "drizzle-orm";
import { partitionTable, cardTable, glueRelTable, scopeRelTable } from "../schema.js";
import type { NeedsDB, ReadsNamespace, NeedsScope, Card, ScopeRel } from "../database-types.js";
import type { BatchResult } from "./utils.js";

export {
  addScopeRel,
  removeScopeRel,
  addScopeRels,
  addScopeMembers,
  removeScopeMembers,
  removeScopeMembersFromNamespace,
} from "./internal/scope-rel.js";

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

/**
 * Distinguish a missing scope from cards outside the namespace so routes can report the
 * correct failure.
 */
export type ScopeMemberResult = BatchResult<"foreign-cards" | "foreign-scope">;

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
