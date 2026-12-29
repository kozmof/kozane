# Move shared writes to recorded actions

`composeWrite` is removed from `@kozane/core/database`. It only opened a write
transaction and did not record action history. Choose the replacement according
to the work that must commit together.

| Work                                                         | Supported boundary                                                               |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Shared resource writes with reference resolution             | `composeActions` with a service registry, registered readers and trusted capture |
| Explicit inventory repair                                    | Dispatch `system.repair` through the captured service registry                   |
| Sequential recorded roots with caller-owned host bookkeeping | `withActionRecordingTransaction` and `session.record`                            |
| Device-local metadata or adapter transaction work            | `withTx`                                                                         |
| Consistent reads                                             | `withReadTx`                                                                     |

## Compose shared writes

Use `composeActions` from `@kozane/core/actions` with
`createServiceActionRegistry`. Supply fresh bindings and the canonical capture
hooks owned by your host. Registered readers resolve references through the
composition's read facade. Dispatch named children with full targets and inputs.
The callback does not receive a raw transaction handle.

For example, given a configured registry, reader named `partition`, fresh binding
provider and trusted capture hooks, record a card creation through the dispatcher.

```ts
await composeActions({
  db,
  id: rootId,
  schemaVersion,
  registry,
  bindings,
  value: context,
  readers,
  ...capture,
  operation: async (actions) => {
    const partition = await actions.read("partition", { namespaceId });
    return actions.dispatch(["card"], "cards.create", {
      args: { namespaceId },
      body: { partitionId: partition.id, content: "Recorded card" },
    });
  },
});
```

See [action composition](action-composition.md) for reader registration, finalized
inputs, failure handling and replay. Managed CLI and HTTP callers use their
existing captured host adapters. Portable integrations supply their own trusted
capture and recovery host.

## Replace version-suffixed action APIs

The unreleased contracts V1–V8 are consolidated into contract 1. Use the
unversioned exports from `@kozane/core/actions`.

| Removed names                                                                                                      | Replacement                                  |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `createServiceActionRegistryV3` through `createServiceActionRegistryV8`                                            | `createServiceActionRegistry`                |
| `composeActionsV3` through `composeActionsV8`                                                                      | `composeActions`                             |
| `ActionInputsV1` through `ActionInputsV8`, `ActionKindV1` through `ActionKindV8`                                   | `ActionInputs`, `ActionKind`                 |
| `SyncableActionKindV3` through `SyncableActionKindV8`                                                              | `SyncableActionKind`                         |
| `CompositionAccessV3` through `CompositionAccessV8`, `CompositionOptionsV3` through `CompositionOptionsV8`         | `CompositionAccess`, `CompositionOptions`    |
| `LocalRecoveryHandlersV3` through `LocalRecoveryHandlersV8`                                                        | `LocalRecoveryHandlers`                      |
| `ACTION_CONTRACT_VERSION_V3` through `ACTION_CONTRACT_VERSION_V8`, `actionContractsV3` through `actionContractsV8` | `ACTION_CONTRACT_VERSION`, `actionContracts` |

Contract 1 includes shared imports, card batches, shared taskspace lifecycle,
exact creation, pruning and reattachment. Namespace-move allocation paths include
the destination namespace and exact source name for every newly created partition
or layer. The five filesystem kinds still require explicit local recovery and
cannot become ordinary roots or composition children.
Remove the `allocationPolicy` option from namespace-move record calls. Named
allocation is now the only behavior.

Persisted `contract_ver` values and generic version-based registry selection
remain. The consolidated registry refuses the removed development contracts.
Do not relabel their original actions or generated bindings. Use fresh enrolled
development workspaces when testing the reset contract. Migrations, archived
history and retained compatibility producers remain unchanged.

## Replace transaction-bound service calls

The following exports are removed from `@kozane/core/services` and their
application aliases. Their handlers are internal to the registry.

| Service namespace | Removed exports                                                                                                                                              | Recorded action kinds                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `namespaces`      | `createInTx`, `renameInTx`, `removeInTx`, `setDefaultInTx`                                                                                                   | `namespaces.create`, `namespaces.rename`, `namespaces.remove`, `namespaces.setDefault`                                                                                                  |
| `layers`          | `createInTx`, `renameInTx`, `removeInTx`, `reorderInTx`                                                                                                      | `layers.create`, `layers.rename`, `layers.remove`, `layers.reorder`                                                                                                                     |
| `partitions`      | `createInTx`, `renameInTx`, `removeInTx`                                                                                                                     | `partitions.create`, `partitions.rename`, `partitions.remove`                                                                                                                           |
| `scopes`          | `createInTx`, `renameInTx`, `removeInTx`, `removeWorkspaceInTx`, `addMembersInTx`, `removeMembersInTx`, `createAreaInTx`, `updateAreaInTx`, `removeAreaInTx` | `scopes.create`, `scopes.rename`, `scopes.remove`, `scopes.removeWorkspace`, `scopes.addMembers`, `scopes.removeMembers`, `scopes.createArea`, `scopes.updateArea`, `scopes.removeArea` |
| `warps`           | `createInTx`, `updateInTx`, `removeInTx`                                                                                                                     | `warps.create`, `warps.update`, `warps.remove`                                                                                                                                          |
| `inventories`     | `createInTx`, `updateInTx`, `removeInTx`, `stowInTx`, `takeInTx`                                                                                             | `inventories.create`, `inventories.update`, `inventories.remove`, `inventories.stow`, `inventories.take`                                                                                |
| `glues`           | `createInTx`, `removeInTx`                                                                                                                                   | `glues.create`, `glues.remove`                                                                                                                                                          |
| `taskspaces`      | `createInTx`, `renameInTx`, `removeInTx`, `pruneInTx`, `reattachInTx`, `createExactInTx`                                                                     | `taskspaces.create`, `taskspaces.rename`, `taskspaces.remove`, `taskspaces.prune`, `taskspaces.reattach`, `taskspaces.createExact`                                                      |
| `cardBatch`       | `createInTx`                                                                                                                                                 | `cards.createBatch`                                                                                                                                                                     |

All registered card handlers also live in the internal module.

| Removed `cards` export | Recorded action kind    |
| ---------------------- | ----------------------- |
| `createInTx`           | `cards.create`          |
| `updateInTx`           | `cards.update`          |
| `updatePositionsInTx`  | `cards.updatePositions` |
| `moveInTx`             | `cards.move`            |
| `setLayerInTx`         | `cards.setLayer`        |
| `setPartitionInTx`     | `cards.setPartition`    |
| `setStackingInTx`      | `cards.setStacking`     |
| `removeInTx`           | `cards.remove`          |
| `removeOneInTx`        | `cards.removeOne`       |
| `squashInTx`           | `cards.squash`          |

Dispatch these kinds through a registered composition with trusted capture. Use
their complete envelopes from the [contract inventory](action-contract-inventory.md).
Layer and partition removal keep card reassignment inside the owning action.
Namespace creation keeps both default rows in that action. Reordering and default
selection keep their existing validation and no-op behavior.

Scope placement removal remains separate from workspace-wide scope deletion.
Warp positions and scope areas use the service context's configured limits.
Inventory transfers retain placement repair and glue cleanup in the action.
Glue changes retain their complete cleared-card results and no-op history.

Card operations retain configured geometry, target validation, card reassignment
and split results. The managed host still captures image references and publishes
deletion work inside the owning transaction, with physical cleanup after commit.

Taskspace actions preserve shared identity, namespace visibility and label rules.
Pruning and shared removal retain local attachments. Exact creation and
reattachment keep the host-selected name without installing a directory path.
Filesystem work and attachment publication remain host responsibilities.

`cardBatch` retains `CardBatchCreateInput` as a type and exposes no runtime writer.
Dispatch `cards.createBatch` to validate parsed contents and record the inventory,
cards, placements and optional scope memberships atomically. Parsing text remains
the caller's responsibility.

For several roots and local bookkeeping under a caller-owned commit, use
`withActionRecordingTransaction` and `session.record` as shown below. Direct
transaction-handler calls have no replacement through a private package subpath.
The handlers and their source paths are not published API.

DB-level service methods, namespace readers and input types are unchanged. The
DB-level methods open their own adapter transaction and do not supply action
capture. They cannot replace the recorded composition or recording session.
All published service `*InTx` exports are removed. Managed card creation and
editing complete uploads in the same transaction as shared writes and history.
Portable hosts supply trusted local completion with their captured action
boundary. The raw card fixture is test-only and refuses managed connections,
enrollment, canonical history and recovery authority. Shared record transaction
writers are also internal, as listed below.

## Replace transaction-bound record calls

The following exports are removed from `records.scopeRel` in
`@kozane/core/database` and their application aliases. The membership writers
share one private module with the retained DB-level methods. Private source paths
are not supported package subpaths.

| Removed export                        | Recorded action kinds                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `addScopeRelInTx`, `addScopeRelsInTx` | `scopes.addMembers`, or `cards.create` and `cards.createBatch` with `scopeId` during creation |
| `addScopeMembersInTx`                 | `scopes.addMembers`                                                                           |
| `removeScopeMembersFromNamespaceInTx` | `scopes.removeMembers`                                                                        |

Dispatch membership changes through the captured registry with complete targets.

```ts
await actions.dispatch(["members"], "scopes.addMembers", {
  args: { namespaceId, scopeId },
  body: { cardIds },
});
```

Use the same envelope for `scopes.removeMembers`. For membership during card
creation, include `scopeId` in the card or batch creation body. Membership and
card writes then share the owning action. Duplicate memberships still produce no
extra insert or capture. Duplicate IDs in a recorded request remain invalid.
Namespace validation and batch rollback are unchanged.

The six DB-level membership methods, four readers, `CardWithPartitionName`
and `ScopeMemberResult` remain public. DB-level methods do not record history.
Use `session.record` for membership roots and local bookkeeping under a
caller-owned commit as shown below.

The following structural record exports are also removed from
`@kozane/core/database` and their application aliases.

| Record namespace                                 | Removed exports                                                  | Recorded action kinds                |
| ------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------ |
| `records.layer`                                  | `deleteLayerCascadingInTx`, `reorderLayersInTx`                  | `layers.remove`, `layers.reorder`    |
| `records.partition`                              | `deletePartitionCascadingInTx`                                   | `partitions.remove`                  |
| `records.composite`, `records.compositeReassign` | `deleteLayerWithReassignInTx`, `deletePartitionWithReassignInTx` | `layers.remove`, `partitions.remove` |

Recorded removal moves cards to namespace defaults, retains their timestamps and
protects default layers and partitions. Layer removal keeps relative card order
above the destination layer's existing cards. Record explicit card deletion in
the same composition when cards should be deleted. Reordering requires the full
namespace layer list and retains duplicate, stale and foreign-target rejection.

DB-level structural helpers and readers remain public, including
`ReorderResult`, `ReorderRejection` and `PartitionCardCount`. They share
the internal handlers and do not supply history capture. Record structural roots
through `session.record` when their writes and local bookkeeping need a
caller-owned commit.

The remaining shared record transaction writers are also removed.

| Record namespaces                              | Removed exports                                                                                                                          | Recorded replacement                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `records.namespace`                            | `createNamespaceInTx`, `setDefaultNamespaceInTx`, `deleteNamespaceInTx`                                                                  | `namespaces.create`, `namespaces.setDefault`, `namespaces.remove`                       |
| `records.scope`                                | `deleteScopeFromNamespaceInTx`                                                                                                           | `scopes.remove`                                                                         |
| `records.taskspace`                            | `addTaskspaceInTx`, `updateTaskspaceNameInTx`, `deleteTaskspaceInTx`                                                                     | `taskspaces.create`, `taskspaces.createExact`, `taskspaces.rename`, `taskspaces.remove` |
| `records.glue`                                 | `dissolveOrphanGlueGroupsInTx`, `unglueCardsInTx`, `glueNamespaceCardsInTx`, `unglueNamespaceCardsInTx`                                  | `glues.create`, `glues.remove`, or the owning card or namespace deletion action         |
| `records.cardCreate`, `records.card`           | `addCardInTx`, `addCardsInTx`                                                                                                            | `cards.create`, `cards.createBatch`                                                     |
| `records.cardUpdate`, `records.card`           | `reassignPartitionCards`, `updateCardInTx`, `updateNamespaceCardPositionsInTx`, `writeCardPositionsInTx`, `reassignCardsToPartitionInTx` | `cards.update`, `cards.updatePositions`, `cards.setPartition`                           |
| `records.cardStacking`, `records.card`         | `reassignCardsToLayerInTx`, `reassignCardsStackOrderInTx`                                                                                | `cards.setLayer`, `cards.setStacking`                                                   |
| `records.inventoryRows`, `records.inventory`   | `addSquashInventoryInTx`, `deleteInventoryInTx`                                                                                          | `cards.createBatch`, `cards.squash`, `inventories.remove`                               |
| `records.inventorySlots`                       | `writePlacements`, `releaseCardsInTx`                                                                                                    | The recorded card or inventory action that owns the placement plan                      |
| `records.inventoryStow`, `records.inventory`   | `refitStoredCardInTx`, `stowCardsInTx`, `takeCardsInTx`                                                                                  | `cards.update`, `inventories.stow`, `inventories.take`                                  |
| `records.compositeCards`, `records.composite`  | `deleteNamespaceCardsInTx`                                                                                                               | `cards.remove`                                                                          |
| `records.compositeMove`, `records.composite`   | `moveCardsToNamespaceInTx`                                                                                                               | `cards.move`                                                                            |
| `records.compositeSquash`, `records.composite` | `squashNamespaceCardInTx`                                                                                                                | `cards.squash`                                                                          |

The `records.inventory` aggregate also loses `releaseCardsInTx`. Storage
slot plans stay inside the recorded operation that owns their card and inventory
changes. Partition-wide reassignment uses `cards.setPartition` with explicit
card IDs. Card deletion retains glue cleanup, image publication and the owning
host's commit boundary. Squash and namespace moves keep their complete results
and timestamp rules. Taskspace shared actions preserve local attachments.
`taskspaces.create` requires an existing scope. For a host-selected exact name
and an optional scope, record `taskspaces.createExact` with `scopeId: null`
when unscoped. Use its matching contract and full envelope from the contract
inventory.

All shared transaction writers are now internal. The retained
`records.card.nextLayerZIndexInTx` and `records.cardStacking.nextLayerZIndexInTx`
only read stacking bounds. `records.taskspace.updateTaskspaceLocationInTx`
only changes local attachment metadata. It does not accept a shared label change.
Use those helpers inside an appropriate adapter transaction. Recovery metadata,
image journals and adapter APIs keep their explicit transaction boundaries.

DB-level record helpers, read helpers and types remain public. They do not
supply history capture. The complete core export removal is a breaking change.
Prototype capture migration, historical contract consolidation and full CI remain
separate cleanup tasks.

## Request inventory repair through an action

`inventories.repair` and `inventories.repairInTx` are removed from
`@kozane/core/services`. The `repairInventories` and `repairInventoriesInTx`
exports are also removed from both `records.inventory` and
`records.inventoryRepair` in `@kozane/core/database` and their application
aliases. Both namespaces retain `findInventoryConflicts`, `InventoryConflicts`
and `InventoryRepair`. The repair kernel is private and has no supported package
subpath. Request a workspace-wide repair through `system.repair`
with the exact target body. Inside a captured composition, dispatch it as a child.

```ts
await actions.dispatch(["repair"], "system.repair", {
  args: {},
  body: { target: "inventories" },
});
```

Managed CLI repair already uses this action through its enrolled host. Imports
can dispatch repair in the same composition as shared replacement. Repair keeps
card timestamps and uses no entity ID or clock bindings. A no-op still records
the requested repair. Exact restoration continues to preserve existing rows
without invoking repair.

For a caller-owned outer transaction, record a `system.repair` root with
`session.record`, its matching registry contract version, fresh bindings and
trusted capture hooks. Use the same envelope shown above. Local host bookkeeping
and repair history commit together through the recording session below.

The application-only `runCapturedInventoryRepair` and
`runCapturedInventoryRepairInSession` runners are removed. Use the managed CLI
repair entry for an enrolled workspace. Portable hosts record the repair envelope
through the public action API and own image publication in that transaction.
The application no longer provides a second repair entry that accepts arbitrary
capture hooks and binding providers.

## Keep a caller-owned outer commit

Use `withActionRecordingTransaction` from `@kozane/core/actions` when a host must
record several roots and commit local bookkeeping with them. The callback owns
`session.db` for trusted preflight and local work between awaited roots. Dispatch
shared mutations through `session.record` with fresh bindings and canonical
persistence hooks for each root.

```ts
await withActionRecordingTransaction(db, async (session) => {
  await session.record(firstRootOptions);
  await session.record(secondRootOptions);
  await finishLocalBookkeeping(session.db);
});
```

Each root has its own savepoint. An uncaught failure or failed outer commit rolls
back the recorded roots and local bookkeeping. Await roots sequentially and keep
orchestration SQL outside active roots. See
[recording sessions](action-execution-scopes.md#record-roots-inside-one-transaction)
for ownership, cleanup failures and lifetime rules.

## Preserve local and filesystem boundaries

`withTx` remains the explicit adapter transaction boundary for local metadata
and other trusted transaction work. It does not provide action capture.
Replacing a shared-write callback with `withTx` alone does not migrate it to the
supported action boundary. Enrolled workspaces still require owning handlers for
shared mutations.

Image maintenance keeps its writer locks, upload pins, retained manifests and
deletion-request checks. Shared deletion records its local completion before
publication and performs cleanup after commit. Do not move filesystem work into
serialized action inputs or repeat file operations during shared replay.

The unused server `withImageDeletion` wrapper is also removed. Managed deletion
continues through captured card and namespace actions. Keep reference capture
and local completion in the owning transaction, then run cleanup after commit.

These export removals and boundary checks complete
[CL-03](../plans/action-stamping-cleanup-tasks.md#remove-compatibility-and-duplicate-paths).
Prototype migration and final full CI remain in later cleanup tasks.
