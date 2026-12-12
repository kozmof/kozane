import { createServiceContext } from "../../services/context.js";
import { getUiConfigForRoot } from "../../db/internal/config.js";
import { getAllPartitions } from "../../db/api/partition.js";
import { resolveNamespaceId } from "../lib/namespace-selection.js";
import { shortId } from "../lib/short-id.js";
import { runWorkspaceCommand } from "../lib/workspace-command.js";
import { changeStructureWithActions } from "../lib/structure-action.js";

type PartitionOptions = { namespace?: string };

export async function partitionList(options: PartitionOptions = {}): Promise<void> {
  await runWorkspaceCommand(async ({ db }) => {
    const namespaceId = await resolveNamespaceId(db, options.namespace);
    const partitions = await getAllPartitions({ db, namespaceId });
    if (partitions.length === 0) {
      console.log("No partitions found.");
      return;
    }
    const ids = partitions.map(({ id }) => id);
    for (const partition of partitions)
      console.log(
        `${shortId(partition.id, ids)}  ${partition.name}${partition.isDefault ? "  (default)" : ""}`,
      );
  });
}

export async function partitionAdd(name: string, options: PartitionOptions = {}): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Partition name cannot be empty.");
    const { namespaceId, targetId: id } = await changeStructureWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      kind: "partition",
      operation: "create",
      namespace: options.namespace,
      name: trimmed,
    });
    const ids = (await getAllPartitions({ db, namespaceId })).map((partition) => partition.id);
    console.log("Partition added.");
    console.log(`  id  : ${shortId(id, ids)}`);
    console.log(`  name: ${trimmed}`);
  });
}

export async function partitionDelete(
  requestedId: string,
  options: PartitionOptions = {},
): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const { targetId: partitionId, ids } = await changeStructureWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      kind: "partition",
      operation: "delete",
      namespace: options.namespace,
      target: requestedId,
    });
    console.log("Partition deleted.");
    console.log(`  id: ${shortId(partitionId, ids)}`);
    console.log("Cards in this partition moved to the namespace's default partition.");
  });
}
