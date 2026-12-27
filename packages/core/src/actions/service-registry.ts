import { actionSchemaVersions } from "./schema-policy.js";
import {
  actionContracts,
  type ActionInputs,
  type ActionKind,
  type SyncableActionKind,
} from "./contracts.js";
import { createCompositionRegistry, type CompositionContext } from "./composition.js";
import {
  type ActionHandlers,
  type ActionHandlerContext,
  type defineActionRegistry,
} from "./registry.js";
import { type ServiceContext } from "../services/context.js";
import * as taskspaces from "../services/internal/taskspaces.js";
import * as cardBatch from "../services/internal/card-batch.js";
import * as cardHandlers from "../services/internal/cards.js";
import * as glues from "../services/internal/glues.js";
import * as layers from "../services/internal/layers.js";
import * as partitions from "../services/internal/partitions.js";
import * as scopes from "../services/internal/scopes.js";
import * as warps from "../services/internal/warps.js";
import * as inventories from "../services/internal/inventories.js";
import * as namespaces from "../services/internal/namespaces.js";
import { importSharedRowsInTx } from "./import-shared.js";
import { runRequestedRepairInTx } from "./repair.js";
import { requireActionAllocations } from "./allocations.js";
import { withActionService } from "./service-frame.js";
export type ServiceActionContext<C extends ServiceContext = ServiceContext> = CompositionContext<C>;
export type LocalRecoveryHandlers<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlers<ServiceActionContext<C>>,
  Exclude<ActionKind, SyncableActionKind>
>;
type ServiceHandlers<C extends ServiceContext> = Pick<
  ActionHandlers<ServiceActionContext<C>>,
  Exclude<SyncableActionKind, "system.compose">
>;
function databaseHandlers<C extends ServiceContext>(): ServiceHandlers<C> {
  return {
    "system.repair": {
      replay: ({ body }, { context }) => runRequestedRepairInTx(context.db, context.value, body),
    },
    "cards.create": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.update": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.updateInTx(context.db, context.value, args.namespaceId, args.cardId, body),
    },
    "cards.updatePositions": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.updatePositionsInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.remove": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.removeInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.removeOne": {
      replay: ({ args }, { context }) =>
        cardHandlers.removeOneInTx(context.db, context.value, args.namespaceId, args.cardId),
    },
    "cards.move": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.moveInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.setLayer": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.setLayerInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.setPartition": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.setPartitionInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.setStacking": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.setStackingInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.squash": {
      replay: ({ args, body }, { context }) =>
        cardHandlers.squashInTx(context.db, context.value, args.namespaceId, body),
    },
    "glues.create": {
      replay: ({ args, body }, { context }) =>
        glues.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "glues.remove": {
      replay: ({ args, body }, { context }) =>
        glues.removeInTx(context.db, context.value, args.namespaceId, body),
    },
    "layers.create": {
      replay: ({ args, body }, { context }) =>
        layers.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "layers.rename": {
      replay: ({ args, body }, { context }) =>
        layers.renameInTx(context.db, context.value, args.namespaceId, args.layerId, body),
    },
    "layers.remove": {
      replay: ({ args }, { context }) =>
        layers.removeInTx(context.db, context.value, args.namespaceId, args.layerId),
    },
    "layers.reorder": {
      replay: ({ args, body }, { context }) =>
        layers.reorderInTx(context.db, context.value, args.namespaceId, body),
    },
    "partitions.create": {
      replay: ({ args, body }, { context }) =>
        partitions.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "partitions.rename": {
      replay: ({ args, body }, { context }) =>
        partitions.renameInTx(context.db, context.value, args.namespaceId, args.partitionId, body),
    },
    "partitions.remove": {
      replay: ({ args }, { context }) =>
        partitions.removeInTx(context.db, context.value, args.namespaceId, args.partitionId),
    },
    "scopes.create": {
      replay: ({ body }, { context }) => scopes.createInTx(context.db, context.value, body),
    },
    "scopes.rename": {
      replay: ({ args, body }, { context }) =>
        scopes.renameInTx(context.db, context.value, args.namespaceId, args.scopeId, body),
    },
    "scopes.remove": {
      replay: ({ args }, { context }) =>
        scopes.removeInTx(context.db, context.value, args.namespaceId, args.scopeId),
    },
    "scopes.addMembers": {
      replay: ({ args, body }, { context }) =>
        scopes.addMembersInTx(context.db, context.value, args.namespaceId, args.scopeId, body),
    },
    "scopes.removeMembers": {
      replay: ({ args, body }, { context }) =>
        scopes.removeMembersInTx(context.db, context.value, args.namespaceId, args.scopeId, body),
    },
    "scopes.createArea": {
      replay: ({ args, body }, { context }) =>
        scopes.createAreaInTx(context.db, context.value, args.namespaceId, args.scopeId, body),
    },
    "scopes.updateArea": {
      replay: ({ args, body }, { context }) =>
        scopes.updateAreaInTx(
          context.db,
          context.value,
          args.namespaceId,
          args.scopeId,
          args.areaId,
          body,
        ),
    },
    "scopes.removeArea": {
      replay: ({ args }, { context }) =>
        scopes.removeAreaInTx(
          context.db,
          context.value,
          args.namespaceId,
          args.scopeId,
          args.areaId,
        ),
    },
    "scopes.removeWorkspace": {
      replay: ({ args }, { context }) =>
        scopes.removeWorkspaceInTx(context.db, context.value, args.scopeId),
    },
    "warps.create": {
      replay: ({ args, body }, { context }) =>
        warps.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "warps.update": {
      replay: ({ args, body }, { context }) =>
        warps.updateInTx(context.db, context.value, args.namespaceId, args.warpId, body),
    },
    "warps.remove": {
      replay: ({ args }, { context }) =>
        warps.removeInTx(context.db, context.value, args.namespaceId, args.warpId),
    },
    "inventories.create": {
      replay: ({ args, body }, { context }) =>
        inventories.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "inventories.update": {
      replay: ({ args, body }, { context }) =>
        inventories.updateInTx(context.db, context.value, args.namespaceId, args.inventoryId, body),
    },
    "inventories.remove": {
      replay: ({ args }, { context }) =>
        inventories.removeInTx(context.db, context.value, args.namespaceId, args.inventoryId),
    },
    "inventories.stow": {
      replay: ({ args, body }, { context }) =>
        inventories.stowInTx(context.db, context.value, args.namespaceId, args.inventoryId, body),
    },
    "inventories.take": {
      replay: ({ args, body }, { context }) =>
        inventories.takeInTx(context.db, context.value, args.namespaceId, body),
    },
    "namespaces.create": {
      replay: ({ body }, { context }) => namespaces.createInTx(context.db, context.value, body),
    },
    "namespaces.rename": {
      replay: ({ args, body }, { context }) =>
        namespaces.renameInTx(context.db, context.value, args.namespaceId, body),
    },
    "namespaces.remove": {
      replay: ({ args }, { context }) =>
        namespaces.removeInTx(context.db, context.value, args.namespaceId),
    },
    "namespaces.setDefault": {
      replay: ({ args }, { context }) =>
        namespaces.setDefaultInTx(context.db, context.value, args.namespaceId),
    },
    "taskspaces.create": {
      replay: ({ args, body }, { context }) =>
        taskspaces.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "taskspaces.rename": {
      replay: ({ args, body }, { context }) =>
        taskspaces.renameInTx(context.db, context.value, args.namespaceId, args.taskspaceId, body),
    },
    "taskspaces.remove": {
      replay: ({ args }, { context }) =>
        taskspaces.removeInTx(context.db, context.value, args.namespaceId, args.taskspaceId),
    },
    "system.import": {
      replay: ({ body }, { context, bindings }) =>
        importSharedRowsInTx(context.db, bindings, body.tables),
    },
    "cards.createBatch": {
      replay: ({ args, body }, { context }) =>
        cardBatch.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "taskspaces.prune": {
      replay: ({ args }, { context }) =>
        taskspaces.pruneInTx(context.db, context.value, args.taskspaceId),
    },
    "taskspaces.reattach": {
      replay: ({ args, body }, { context }) =>
        taskspaces.reattachInTx(context.db, context.value, args.taskspaceId, body),
    },
    "taskspaces.createExact": {
      replay: ({ args, body }, { context }) =>
        taskspaces.createExactInTx(context.db, context.value, args.namespaceId, body),
    },
  };
}

/** One contract with shared lifecycle intents and explicit filesystem recovery. */
export function createServiceActionRegistry<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlers<C>,
) {
  for (const kind of Object.keys(recoveryHandlers))
    if (
      !Object.hasOwn(actionContracts, kind) ||
      actionContracts[kind as ActionKind] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  const registry = createCompositionRegistry<C>(actionSchemaVersions, {
    ...recoveryHandlers,
    ...databaseHandlers<C>(),
  });
  return scopedServiceRegistry<C, ActionInputs>(registry);
}
function scopedServiceRegistry<C extends ServiceContext, Inputs extends object>(
  registry: ReturnType<typeof defineActionRegistry<Inputs, ServiceActionContext<C>>>,
) {
  const scoped = (
    execution: ActionHandlerContext<ServiceActionContext<C>>,
    operation: () => Promise<unknown>,
  ): Promise<unknown> => {
    try {
      requireActionAllocations(execution.context.db, execution.bindings);
      return withActionService(execution.context.db, operation);
    } catch (cause) {
      const rejected = Promise.reject(cause);
      void rejected.catch(() => {});
      return rejected;
    }
  };
  return Object.freeze({
    ...registry,
    execute<K extends keyof Inputs & string>(
      kind: K,
      input: unknown,
      execution: ActionHandlerContext<ServiceActionContext<C>>,
    ) {
      return scoped(execution, () => registry.execute(kind, input, execution));
    },
    replay<K extends keyof Inputs & string>(
      kind: K,
      input: unknown,
      execution: ActionHandlerContext<ServiceActionContext<C>>,
    ) {
      return scoped(execution, () => registry.replay(kind, input, execution));
    },
  });
}
