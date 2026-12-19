import { prepareImageDeletion } from "../../lib/server/image-assets.js";
import * as namespaceService from "../../services/namespaces.js";
import { createServiceContext } from "../../services/context.js";
import { getUiConfigForRoot } from "../../db/internal/config.js";
import { shortId } from "../lib/short-id.js";
import { runWorkspaceCommand } from "../lib/workspace-command.js";
import { changeNamespaceWithActions, deleteNamespaceWithActions } from "../lib/namespace-action.js";

export async function namespaceCreate(name: string): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const { id: namespaceId } = await changeNamespaceWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      operation: "create",
      name,
    });
    const namespaceIds = (
      await namespaceService.list(db, createServiceContext(getUiConfigForRoot(root)))
    ).map((namespace) => namespace.id);
    console.log(`Namespace created.`);
    console.log(`  id  : ${shortId(namespaceId, namespaceIds)}`);
    console.log(`  name: ${name}`);
  });
}

export async function namespaceList(): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const namespaces = await namespaceService.list(
      db,
      createServiceContext(getUiConfigForRoot(root)),
    );
    if (namespaces.length === 0) {
      console.log("No namespaces found.");
      return;
    }
    const namespaceIds = namespaces.map((namespace) => namespace.id);
    for (const namespace of namespaces) {
      console.log(
        `${shortId(namespace.id, namespaceIds)}  ${namespace.name}${namespace.isDefault ? "  (default)" : ""}`,
      );
    }
  });
}

export async function namespaceDefault(namespaceId: string): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const {
      id: resolvedId,
      ids: namespaceIds,
      name,
    } = await changeNamespaceWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      operation: "default",
      target: namespaceId,
    });
    console.log("Default namespace changed.");
    console.log(`  id  : ${shortId(resolvedId, namespaceIds)}`);
    console.log(`  name: ${name}`);
  });
}

export async function namespaceDelete(namespaceId: string): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const images = prepareImageDeletion(root, db);
    const { id: resolvedId, ids: namespaceIds } = await deleteNamespaceWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      target: namespaceId,
      local: { before: images.capture, complete: images.complete },
    });
    await images.committed();
    console.log(`Namespace deleted.`);
    console.log(`  id: ${shortId(resolvedId, namespaceIds)}`);
  });
}
