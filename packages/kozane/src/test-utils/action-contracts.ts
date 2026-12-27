import { actionContracts, type ActionInputs } from "../../../core/src/actions/contracts.js";

import { createServiceActionRegistry } from "../../../core/src/actions/service-registry.js";

const namespace = { namespaceId: "namespace" };
const card = { ...namespace, cardId: "card" };
const layer = { ...namespace, layerId: "layer" };
const partition = { ...namespace, partitionId: "partition" };
const scope = { ...namespace, scopeId: "scope" };
const area = { ...scope, areaId: "area" };
const warp = { ...namespace, warpId: "warp" };
const inventory = { ...namespace, inventoryId: "inventory" };
const taskspace = { ...namespace, taskspaceId: "taskspace" };
const position = { posX: 1, posY: 2 };
const cards = { cardIds: ["card"] };
const name = { name: "Original caller name" };
export const actionInputSamples = {
  "system.compose": { args: {}, body: { children: [] } },
  "system.repair": { args: {}, body: { target: "inventories" } },
  "system.import": {
    args: {},
    body: {
      tables: Object.fromEntries(
        [
          "namespace",
          "scope",
          "scope_area",
          "partition",
          "layer",
          "warp",
          "inventory",
          "taskspace",
          "card",
          "glue",
          "glue_rel",
          "scope_rel",
        ].map((table) => [table, []]),
      ),
    },
  },
  "cards.create": { args: namespace, body: { partitionId: "partition", content: "Original" } },
  "cards.createBatch": {
    args: namespace,
    body: { partitionId: "partition", layerId: "layer", contents: ["Original"] },
  },
  "cards.update": { args: card, body: { content: "Original" } },
  "cards.updatePositions": {
    args: namespace,
    body: { positions: [{ cardId: "card", ...position }] },
  },
  "cards.remove": { args: namespace, body: cards },
  "cards.removeOne": { args: card },
  "cards.move": { args: namespace, body: { ...cards, targetNamespaceId: "destination" } },
  "cards.setLayer": { args: namespace, body: { ...cards, layerId: "layer" } },
  "cards.setPartition": { args: namespace, body: { ...cards, partitionId: "partition" } },
  "cards.setStacking": { args: namespace, body: { ...cards, direction: "front" } },
  "cards.squash": { args: namespace, body: { cardId: "card" } },
  "glues.create": { args: namespace, body: { cardIds: ["first", "second"] } },
  "glues.remove": { args: namespace, body: cards },
  "layers.create": { args: namespace, body: name },
  "layers.rename": { args: layer, body: name },
  "layers.remove": { args: layer },
  "layers.reorder": { args: namespace, body: { layerIds: ["layer"] } },
  "partitions.create": { args: namespace, body: name },
  "partitions.rename": { args: partition, body: name },
  "partitions.remove": { args: partition },
  "scopes.create": { args: namespace, body: name },
  "scopes.rename": { args: scope, body: name },
  "scopes.remove": { args: scope },
  "scopes.addMembers": { args: scope, body: cards },
  "scopes.removeMembers": { args: scope, body: cards },
  "scopes.createArea": { args: scope, body: { ...position, width: 3, height: 4 } },
  "scopes.updateArea": { args: area, body: { ...position, width: 3, height: 4 } },
  "scopes.removeArea": { args: area },
  "scopes.removeWorkspace": { args: { scopeId: "scope" } },
  "warps.create": { args: namespace, body: position },
  "warps.update": { args: warp, body: position },
  "warps.remove": { args: warp },
  "inventories.create": { args: namespace, body: position },
  "inventories.update": { args: inventory, body: name },
  "inventories.remove": { args: inventory },
  "inventories.stow": { args: inventory, body: cards },
  "inventories.take": { args: namespace, body: { cards: [{ cardId: "card" }] } },
  "namespaces.create": { args: {}, body: name },
  "namespaces.rename": { args: namespace, body: name },
  "namespaces.remove": { args: namespace },
  "namespaces.setDefault": { args: namespace },
  "taskspaces.create": { args: namespace, body: { ...name, scopeId: "scope" } },
  "taskspaces.createExact": { args: namespace, body: { ...name, scopeId: null } },
  "taskspaces.rename": { args: taskspace, body: name },
  "taskspaces.remove": { args: taskspace },
  "taskspaces.prune": { args: { taskspaceId: "taskspace" } },
  "taskspaces.reattach": {
    args: { taskspaceId: "taskspace" },
    body: { ...name, namespaceId: null },
  },
  "taskspaces.createFile": { args: taskspace, body: { path: "file.md" } },
  "taskspaces.saveFile": {
    args: taskspace,
    body: { path: "file.md", content: "Original", signature: null },
  },
  "taskspaces.createDirectory": { args: taskspace, body: { path: "directory" } },
  "taskspaces.renameEntry": { args: taskspace, body: { path: "file.md", name: "renamed.md" } },
  "taskspaces.removeEntry": { args: { ...taskspace, path: "file.md" } },
} satisfies ActionInputs;

export function actionContractRegistries(
  recover = async (): Promise<unknown> => {
    throw new Error("Inventory checks must not perform file recovery");
  },
) {
  const recovery = { recover };
  const fileRecovery = {
    "taskspaces.createFile": recovery,
    "taskspaces.saveFile": recovery,
    "taskspaces.createDirectory": recovery,
    "taskspaces.renameEntry": recovery,
    "taskspaces.removeEntry": recovery,
  };
  return [{ contracts: actionContracts, registry: createServiceActionRegistry(fileRecovery) }];
}
