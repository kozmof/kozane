import {
  actionContractsV7,
  type ActionInputsV7,
  type ActionKindV7,
  type SyncableActionKindV7,
} from "./contracts-v7.js";
import { actionContractsV8, type ActionInputsV8, type ActionKindV8 } from "./contracts-v8.js";
import { createCompositionRegistryV8 } from "./composition-v8.js";
import type { ActionHandlersV7 } from "./registry-v7.js";
import { createCompositionRegistryV7 } from "./composition-v7.js";
import * as taskspaces from "../services/internal/taskspaces.js";
import {
  actionContractsV2,
  type ActionInputsV2,
  type ActionKindV2,
  type SyncableActionKindV2,
} from "./contracts-v2.js";
import type { ActionHandlersV2 } from "./registry-v2.js";
import { createCompositionRegistryV2 } from "./composition-v2.js";
import {
  actionContractsV3,
  type ActionInputsV3,
  type ActionKindV3,
  type SyncableActionKindV3,
} from "./contracts-v3.js";
import type { ActionHandlersV3 } from "./registry-v3.js";
import { createCompositionRegistryV3 } from "./composition-v3.js";
import {
  actionContractsV4,
  type ActionInputsV4,
  type ActionKindV4,
  type SyncableActionKindV4,
} from "./contracts-v4.js";
import type { ActionHandlersV4 } from "./registry-v4.js";
import { createCompositionRegistryV4 } from "./composition-v4.js";
import {
  actionContractsV5,
  type ActionInputsV5,
  type ActionKindV5,
  type SyncableActionKindV5,
} from "./contracts-v5.js";
import type { ActionHandlersV5 } from "./registry-v5.js";
import { createCompositionRegistryV5 } from "./composition-v5.js";
import {
  actionContractsV6,
  type ActionInputsV6,
  type ActionKindV6,
  type SyncableActionKindV6,
} from "./contracts-v6.js";
import type { ActionHandlersV6 } from "./registry-v6.js";
import { createCompositionRegistryV6 } from "./composition-v6.js";
import * as cardBatch from "../services/internal/card-batch.js";
import { importSharedRowsInTx } from "./import-shared.js";
import * as cards from "../services/cards.js";
import * as cardHandlers from "../services/internal/cards.js";
import * as glues from "../services/internal/glues.js";
import * as layers from "../services/internal/layers.js";
import * as partitions from "../services/internal/partitions.js";
import * as scopes from "../services/internal/scopes.js";
import * as warps from "../services/internal/warps.js";
import * as inventories from "../services/internal/inventories.js";
import * as namespaces from "../services/internal/namespaces.js";
import type { ServiceContext } from "../services/context.js";
import {
  actionContractsV1,
  type ActionInputsV1,
  type ActionKindV1,
  type SyncableActionKindV1,
} from "./contracts.js";
import { createCompositionRegistryV1, type CompositionContext } from "./composition.js";
import type { ActionHandlersV1, ActionHandlerContext, defineActionRegistry } from "./registry.js";
import { runRequestedRepairInTx } from "./repair.js";
import { requireActionAllocations } from "./allocations.js";
import { withActionService } from "./service-frame.js";

export type ServiceActionContext<C extends ServiceContext = ServiceContext> = CompositionContext<C>;
export type LocalRecoveryHandlersV1<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV1<ServiceActionContext<C>>,
  Exclude<ActionKindV1, SyncableActionKindV1>
>;
type ServiceHandlers<C extends ServiceContext> = Pick<
  ActionHandlersV1<ServiceActionContext<C>>,
  Exclude<SyncableActionKindV1, "system.compose">
>;

function databaseHandlers<C extends ServiceContext>(
  namespaceMoveBindings?: "by-name",
): ServiceHandlers<C> {
  return {
    "system.repair": {
      replay: ({ body }, { context }) => runRequestedRepairInTx(context.db, context.value, body),
    },
    "cards.create": {
      replay: ({ args, body }, { context }) =>
        cards.createInTx(context.db, context.value, args.namespaceId, body),
    },
    "cards.update": {
      replay: ({ args, body }, { context }) =>
        cards.updateInTx(context.db, context.value, args.namespaceId, args.cardId, body),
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
        cardHandlers.moveInTx(
          context.db,
          context.value,
          args.namespaceId,
          body,
          namespaceMoveBindings,
        ),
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
  };
}

/** Registry for schemas 19 through 48. Hosts supply local recovery explicitly. */
export function createServiceActionRegistryV1<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV1<C>,
) {
  for (const kind of Object.keys(recoveryHandlers)) {
    if (
      !Object.hasOwn(actionContractsV1, kind) ||
      actionContractsV1[kind as ActionKindV1] !== "local-only"
    )
      throw new TypeError(`Unexpected local recovery handler: ${kind}`);
  }
  const registry = createCompositionRegistryV1<C>(
    [
      19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
      42, 43, 44, 45, 46, 47, 48,
    ],
    {
      ...recoveryHandlers,
      ...databaseHandlers<C>(),
    },
  );
  return scopedServiceRegistry<C, ActionInputsV1>(registry);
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

export type LocalRecoveryHandlersV2<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV2<ServiceActionContext<C>>,
  Exclude<ActionKindV2, SyncableActionKindV2>
>;
function sharedTaskspaceHandlers<C extends ServiceContext>(): Pick<
  ActionHandlersV2<ServiceActionContext<C>>,
  "taskspaces.create" | "taskspaces.rename" | "taskspaces.remove"
> {
  return {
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
  };
}
/** Version 2 taskspace lifecycle handlers read and change shared rows only. */
export function createServiceActionRegistryV2<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV2<C>,
) {
  for (const kind of Object.keys(recoveryHandlers)) {
    if (
      !Object.hasOwn(actionContractsV2, kind) ||
      actionContractsV2[kind as ActionKindV2] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  }
  const registry = createCompositionRegistryV2<C>({
    ...recoveryHandlers,
    ...databaseHandlers<C>(),
    ...sharedTaskspaceHandlers<C>(),
  });
  return scopedServiceRegistry<C, ActionInputsV2>(registry);
}

export type LocalRecoveryHandlersV3<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV3<ServiceActionContext<C>>,
  Exclude<ActionKindV3, SyncableActionKindV3>
>;
/** Version 3 adds complete shared imports while retaining version 2 database intents. */
export function createServiceActionRegistryV3<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV3<C>,
) {
  for (const kind of Object.keys(recoveryHandlers)) {
    if (
      !Object.hasOwn(actionContractsV3, kind) ||
      actionContractsV3[kind as ActionKindV3] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  }
  const registry = createCompositionRegistryV3<C>({
    ...recoveryHandlers,
    ...databaseHandlers<C>(),
    ...sharedTaskspaceHandlers<C>(),
    "system.import": {
      replay: ({ body }, { context, bindings }) =>
        importSharedRowsInTx(context.db, bindings, body.tables),
    },
  });
  return scopedServiceRegistry<C, ActionInputsV3>(registry);
}

export type LocalRecoveryHandlersV4<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV4<ServiceActionContext<C>>,
  Exclude<ActionKindV4, SyncableActionKindV4>
>;
/** Version 4 adds the atomic parsed-card batch service on schema 39. */
export function createServiceActionRegistryV4<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV4<C>,
) {
  for (const kind of Object.keys(recoveryHandlers))
    if (
      !Object.hasOwn(actionContractsV4, kind) ||
      actionContractsV4[kind as ActionKindV4] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  const registry = createCompositionRegistryV4<C>({
    ...recoveryHandlers,
    ...databaseHandlers<C>(),
    ...sharedTaskspaceHandlers<C>(),
    "system.import": {
      replay: ({ body }, { context, bindings }) =>
        importSharedRowsInTx(context.db, bindings, body.tables),
    },
    "cards.createBatch": {
      replay: ({ args, body }, { context }) =>
        cardBatch.createInTx(context.db, context.value, args.namespaceId, body),
    },
  });
  return scopedServiceRegistry<C, ActionInputsV4>(registry);
}

export type LocalRecoveryHandlersV5<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV5<ServiceActionContext<C>>,
  Exclude<ActionKindV5, SyncableActionKindV5>
>;
/** Version 5 adds workspace-wide pruning, including unplaced and absent taskspaces. */
export function createServiceActionRegistryV5<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV5<C>,
) {
  for (const kind of Object.keys(recoveryHandlers))
    if (
      !Object.hasOwn(actionContractsV5, kind) ||
      actionContractsV5[kind as ActionKindV5] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  const registry = createCompositionRegistryV5<C>({
    ...recoveryHandlers,
    ...databaseHandlers<C>(),
    ...sharedTaskspaceHandlers<C>(),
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
  });
  return scopedServiceRegistry<C, ActionInputsV5>(registry);
}

export type LocalRecoveryHandlersV6<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV6<ServiceActionContext<C>>,
  Exclude<ActionKindV6, SyncableActionKindV6>
>;
/** Version 6 recreates a host-selected shared taskspace identity without local attachment work. */
export function createServiceActionRegistryV6<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV6<C>,
) {
  for (const kind of Object.keys(recoveryHandlers))
    if (
      !Object.hasOwn(actionContractsV6, kind) ||
      actionContractsV6[kind as ActionKindV6] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  const registry = createCompositionRegistryV6<C>({
    ...recoveryHandlers,
    ...databaseHandlers<C>(),
    ...sharedTaskspaceHandlers<C>(),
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
  });
  return scopedServiceRegistry<C, ActionInputsV6>(registry);
}

export type LocalRecoveryHandlersV7<C extends ServiceContext = ServiceContext> = Pick<
  ActionHandlersV7<ServiceActionContext<C>>,
  Exclude<ActionKindV7, SyncableActionKindV7>
>;
/** Version 7 adds exact-name taskspace creation with explicit scope selection. */
export function createServiceActionRegistryV7<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV7<C>,
) {
  for (const kind of Object.keys(recoveryHandlers))
    if (
      !Object.hasOwn(actionContractsV7, kind) ||
      actionContractsV7[kind as ActionKindV7] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  const registry = createCompositionRegistryV7<C>({
    ...recoveryHandlers,
    ...databaseHandlersV7<C>(),
  });
  return scopedServiceRegistry<C, ActionInputsV7>(registry);
}

export type LocalRecoveryHandlersV8<C extends ServiceContext = ServiceContext> =
  LocalRecoveryHandlersV7<C>;

/** Version 8 keeps namespace-move bindings stable when replay skips matching names. */
export function createServiceActionRegistryV8<C extends ServiceContext = ServiceContext>(
  recoveryHandlers: LocalRecoveryHandlersV8<C>,
) {
  for (const kind of Object.keys(recoveryHandlers))
    if (
      !Object.hasOwn(actionContractsV8, kind) ||
      actionContractsV8[kind as ActionKindV8] !== "local-only"
    )
      throw new TypeError("Unexpected local recovery handler: " + kind);
  const registry = createCompositionRegistryV8<C>({
    ...recoveryHandlers,
    ...databaseHandlersV7<C>("by-name"),
  });
  return scopedServiceRegistry<C, ActionInputsV8>(registry);
}

function databaseHandlersV7<C extends ServiceContext>(
  namespaceMoveBindings?: "by-name",
): Pick<
  ActionHandlersV7<ServiceActionContext<C>>,
  Exclude<SyncableActionKindV7, "system.compose">
> {
  return {
    ...databaseHandlers<C>(namespaceMoveBindings),
    ...sharedTaskspaceHandlers<C>(),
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
