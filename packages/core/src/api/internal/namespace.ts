import { withActionService } from "../../actions/service-frame.js";
import { boundEntityId } from "../../actions/allocations.js";
import { partitionTable, cardTable, glueRelTable, namespaceTable } from "../../schema.js";
import { and, asc, eq } from "drizzle-orm";
import type { ReadsNamespace, NeedsDB, Namespace, NeedsReader } from "../../database-types.js";
import { assertFound, assertNameWithinLimit } from "../utils.js";
import { withTx, type DB, type Tx } from "../../database.js";
import { addPartition } from "../partition.js";
import { addLayer } from "../layer.js";
import { DEFAULT_PARTITION_NAME, DEFAULT_LAYER_NAME } from "../../constants/index.js";
// Importing glue is safe because card does not import this module.
import { dissolveOrphanGlueGroupsInTx } from "./glue.js";

export async function getAllNamespaces({ db }: NeedsReader): Promise<Namespace[]> {
  return db.select().from(namespaceTable);
}

type GetNamespace = ReadsNamespace;
export async function getNamespace({
  db,
  namespaceId,
}: GetNamespace): Promise<Namespace | undefined> {
  return db.select().from(namespaceTable).where(eq(namespaceTable.id, namespaceId)).get();
}

type AddNamespace = NeedsDB & { name: string; isDefault?: boolean };
export async function addNamespace({ db, name, isDefault = false }: AddNamespace): Promise<string> {
  return withActionService<string>(db, async () => {
    assertNameWithinLimit(name, "Namespace name");
    const [row] = await db
      .insert(namespaceTable)
      .values({ id: boundEntityId(db, "namespace"), name, isDefault })
      .returning({ id: namespaceTable.id });
    return row.id;
  });
}

type CreateNamespace = { db: DB; name: string; isDefault?: boolean };
/** Create the namespace, default partition, and default layer in one transaction. */
export async function createNamespace({ db, ...fields }: CreateNamespace): Promise<string> {
  return withActionService<string>(db, async () => {
    return withTx(db, (tx) => createNamespaceInTx({ ...fields, db: tx }));
  });
}

export async function createNamespaceInTx({
  db: tx,
  name,
  isDefault = false,
}: Omit<CreateNamespace, "db"> & { db: Tx }): Promise<string> {
  return withActionService<string>(tx, async () => {
    const namespaceId = await addNamespace({ db: tx, name, isDefault });
    await addPartition({ db: tx, namespaceId, name: DEFAULT_PARTITION_NAME, isDefault: true });
    await addLayer({ db: tx, namespaceId, name: DEFAULT_LAYER_NAME, isDefault: true });
    return namespaceId;
  });
}

export async function setDefaultNamespace({
  db,
  namespaceId,
}: {
  db: DB;
  namespaceId: string;
}): Promise<void> {
  return withActionService<void>(db, async () => {
    return withTx(db, (tx) => setDefaultNamespaceInTx({ db: tx, namespaceId }));
  });
}

export async function setDefaultNamespaceInTx({
  db: tx,
  namespaceId,
}: {
  db: Tx;
  namespaceId: string;
}): Promise<void> {
  return withActionService<void>(tx, async () => {
    await tx
      .update(namespaceTable)
      .set({ isDefault: false })
      .where(eq(namespaceTable.isDefault, true));
    const updated = await tx
      .update(namespaceTable)
      .set({ isDefault: true })
      .where(eq(namespaceTable.id, namespaceId))
      .returning({ id: namespaceTable.id });
    assertFound(updated, `Namespace namespaceId=${namespaceId}`);
  });
}

/** The glue groups this namespace's cards belong to, read before the cascade removes them. */
async function namespaceGlueIds(tx: Tx, namespaceId: string): Promise<string[]> {
  const rows = await tx
    .select({ glueId: glueRelTable.glueId })
    .from(glueRelTable)
    .innerJoin(cardTable, eq(glueRelTable.cardId, cardTable.id))
    .innerJoin(
      partitionTable,
      and(
        eq(cardTable.partitionId, partitionTable.id),
        eq(partitionTable.namespaceId, namespaceId),
      ),
    );
  return rows.map((row) => row.glueId);
}

type DeleteNamespace = { db: DB; namespaceId: string };
export async function deleteNamespace({ db, namespaceId }: DeleteNamespace): Promise<void> {
  return withActionService<void>(db, async () => {
    await withTx(db, (tx) => deleteNamespaceInTx({ db: tx, namespaceId }));
  });
}

export async function deleteNamespaceInTx({
  db: tx,
  namespaceId,
}: {
  db: Tx;
  namespaceId: string;
}): Promise<void> {
  return withActionService<void>(tx, async () => {
    const namespace = await tx
      .select()
      .from(namespaceTable)
      .where(eq(namespaceTable.id, namespaceId))
      .get();
    assertFound(namespace ? [namespace] : [], `Namespace namespaceId=${namespaceId}`);

    // Collect glue IDs before namespace deletion cascades to their members.
    const glueIds = await namespaceGlueIds(tx, namespaceId);
    await tx.delete(namespaceTable).where(eq(namespaceTable.id, namespaceId));
    // Preserve surviving members of groups that span namespaces.
    await dissolveOrphanGlueGroupsInTx({ db: tx, glueIds });

    if (namespace?.isDefault) {
      // Choose the oldest surviving namespace consistently using UUIDv7 creation order.
      const replacement = await tx
        .select({ id: namespaceTable.id })
        .from(namespaceTable)
        .orderBy(asc(namespaceTable.id))
        .limit(1)
        .get();
      if (replacement) {
        await tx
          .update(namespaceTable)
          .set({ isDefault: true })
          .where(eq(namespaceTable.id, replacement.id));
      }
    }
  });
}

type UpdateNamespaceName = NeedsDB & { namespaceId: string; name: string };
export async function updateNamespaceName({
  db,
  namespaceId,
  name,
}: UpdateNamespaceName): Promise<void> {
  return withActionService<void>(db, async () => {
    assertNameWithinLimit(name, "Namespace name");
    const updated = await db
      .update(namespaceTable)
      .set({ name })
      .where(eq(namespaceTable.id, namespaceId))
      .returning({ id: namespaceTable.id });
    assertFound(updated, `Namespace namespaceId=${namespaceId}`);
  });
}
