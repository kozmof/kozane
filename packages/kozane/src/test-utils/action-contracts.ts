import { actionContractsV1 } from "../../../core/src/actions/contracts.js";
import { actionContractsV2 } from "../../../core/src/actions/contracts-v2.js";
import { actionContractsV3 } from "../../../core/src/actions/contracts-v3.js";
import { actionContractsV4 } from "../../../core/src/actions/contracts-v4.js";
import { actionContractsV5 } from "../../../core/src/actions/contracts-v5.js";
import { actionContractsV6 } from "../../../core/src/actions/contracts-v6.js";
import { actionContractsV7 } from "../../../core/src/actions/contracts-v7.js";
import { actionContractsV8, type ActionInputsV8 } from "../../../core/src/actions/contracts-v8.js";
import {
  createServiceActionRegistryV1,
  createServiceActionRegistryV2,
  createServiceActionRegistryV3,
  createServiceActionRegistryV4,
  createServiceActionRegistryV5,
  createServiceActionRegistryV6,
  createServiceActionRegistryV7,
  createServiceActionRegistryV8,
} from "../../../core/src/actions/service-registry.js";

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
} satisfies ActionInputsV8;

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
  return [
    {
      contracts: actionContractsV1,
      registry: createServiceActionRegistryV1({
        ...fileRecovery,
        "taskspaces.create": recovery,
        "taskspaces.rename": recovery,
        "taskspaces.remove": recovery,
      }),
    },
    { contracts: actionContractsV2, registry: createServiceActionRegistryV2(fileRecovery) },
    { contracts: actionContractsV3, registry: createServiceActionRegistryV3(fileRecovery) },
    { contracts: actionContractsV4, registry: createServiceActionRegistryV4(fileRecovery) },
    { contracts: actionContractsV5, registry: createServiceActionRegistryV5(fileRecovery) },
    { contracts: actionContractsV6, registry: createServiceActionRegistryV6(fileRecovery) },
    { contracts: actionContractsV7, registry: createServiceActionRegistryV7(fileRecovery) },
    { contracts: actionContractsV8, registry: createServiceActionRegistryV8(fileRecovery) },
  ];
}
