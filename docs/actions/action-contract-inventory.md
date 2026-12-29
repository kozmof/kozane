# Action contract inventory

Use this inventory to identify the invocation and handler for each registered
action. The [production routing audit](action-stamping-production-routing.md)
maps these contracts to the shipping CLI, HTTP and system boundaries.
The [write inventory](../archive/stamping/action-stamping-write-inventory.md) maps application callers,
record helpers, migrations and host workflows to these boundaries.

## Envelope rules

Every invocation contains exactly `args` and, when listed, `body`. Routing values
are strings, including full namespace and target IDs. An empty routing cell means
`args: {}`. A body of `none` means the property is absent. Transport options are
excluded. Bodies retain original caller values before service normalization.

The body types below refer to
[`services/inputs.ts`](../../packages/core/src/services/inputs.ts). `SharedImportTables`
is defined by [`import-shared.ts`](../../packages/core/src/actions/import-shared.ts).
Composition children contain `id`, `path`, `kind` and `input`, using the selected
contract version's syncable kinds and complete envelopes.

## Registered kinds

The table describes the consolidated contract numbered 1. Every listed kind
belongs to that contract. Syncable handlers use the owning action transaction. Local-only
handlers enter explicit host journal recovery. Service handler names refer to
`packages/core/src/services`. Namespace, layer, partition, scope, warp, inventory
and glue handlers live in its `internal` directory and are not public service exports.
Taskspace and card batch handlers also live there. Import and
composition handlers refer to `packages/core/src/actions`.

All card handlers also live in `services/internal/cards.ts`. DB-level service
methods delegate to these internal handlers. Published service `*InTx` exports
are removed. Record-level transaction writers are also internal. See the
[write migration guide](core-write-boundaries.md).

| Kind                         | First version | Routing keys                   | Body                           | Eligibility | Replay or recovery handler                              |
| ---------------------------- | ------------- | ------------------------------ | ------------------------------ | ----------- | ------------------------------------------------------- |
| `system.compose`             | 1             |                                | `{children}`                   | syncable    | Versioned composition dispatcher                        |
| `system.repair`              | 1             |                                | `{target: "inventories"}`      | syncable    | `repair.runRequestedRepairInTx`                         |
| `system.import`              | 1             |                                | `{tables: SharedImportTables}` | syncable    | `import-shared.importSharedRowsInTx`                    |
| `cards.create`               | 1             | namespaceId                    | `CardCreateInput`              | syncable    | `cards.createInTx`                                      |
| `cards.createBatch`          | 1             | namespaceId                    | `CardBatchCreateInput`         | syncable    | `card-batch.createInTx`                                 |
| `cards.update`               | 1             | namespaceId, cardId            | `CardUpdateInput`              | syncable    | `cards.updateInTx`                                      |
| `cards.updatePositions`      | 1             | namespaceId                    | `CardUpdatePositionsInput`     | syncable    | `cards.updatePositionsInTx`                             |
| `cards.remove`               | 1             | namespaceId                    | `CardRemoveInput`              | syncable    | `cards.removeInTx`                                      |
| `cards.removeOne`            | 1             | namespaceId, cardId            | none                           | syncable    | `cards.removeOneInTx`                                   |
| `cards.move`                 | 1             | namespaceId                    | `CardMoveInput`                | syncable    | `cards.moveInTx`                                        |
| `cards.setLayer`             | 1             | namespaceId                    | `CardSetLayerInput`            | syncable    | `cards.setLayerInTx`                                    |
| `cards.setPartition`         | 1             | namespaceId                    | `CardSetPartitionInput`        | syncable    | `cards.setPartitionInTx`                                |
| `cards.setStacking`          | 1             | namespaceId                    | `CardSetStackingInput`         | syncable    | `cards.setStackingInTx`                                 |
| `cards.squash`               | 1             | namespaceId                    | `CardSquashInput`              | syncable    | `cards.squashInTx`                                      |
| `glues.create`               | 1             | namespaceId                    | `GlueCreateInput`              | syncable    | `glues.createInTx`                                      |
| `glues.remove`               | 1             | namespaceId                    | `GlueRemoveInput`              | syncable    | `glues.removeInTx`                                      |
| `layers.create`              | 1             | namespaceId                    | `LayerCreateInput`             | syncable    | `layers.createInTx`                                     |
| `layers.rename`              | 1             | namespaceId, layerId           | `LayerRenameInput`             | syncable    | `layers.renameInTx`                                     |
| `layers.remove`              | 1             | namespaceId, layerId           | none                           | syncable    | `layers.removeInTx`                                     |
| `layers.reorder`             | 1             | namespaceId                    | `LayerReorderInput`            | syncable    | `layers.reorderInTx`                                    |
| `partitions.create`          | 1             | namespaceId                    | `PartitionCreateInput`         | syncable    | `partitions.createInTx`                                 |
| `partitions.rename`          | 1             | namespaceId, partitionId       | `PartitionRenameInput`         | syncable    | `partitions.renameInTx`                                 |
| `partitions.remove`          | 1             | namespaceId, partitionId       | none                           | syncable    | `partitions.removeInTx`                                 |
| `scopes.create`              | 1             | namespaceId                    | `ScopeCreateInput`             | syncable    | `scopes.createInTx`                                     |
| `scopes.rename`              | 1             | namespaceId, scopeId           | `ScopeRenameInput`             | syncable    | `scopes.renameInTx`                                     |
| `scopes.remove`              | 1             | namespaceId, scopeId           | none                           | syncable    | `scopes.removeInTx`                                     |
| `scopes.addMembers`          | 1             | namespaceId, scopeId           | `ScopeAddMembersInput`         | syncable    | `scopes.addMembersInTx`                                 |
| `scopes.removeMembers`       | 1             | namespaceId, scopeId           | `ScopeRemoveMembersInput`      | syncable    | `scopes.removeMembersInTx`                              |
| `scopes.createArea`          | 1             | namespaceId, scopeId           | `ScopeCreateAreaInput`         | syncable    | `scopes.createAreaInTx`                                 |
| `scopes.updateArea`          | 1             | namespaceId, scopeId, areaId   | `ScopeUpdateAreaInput`         | syncable    | `scopes.updateAreaInTx`                                 |
| `scopes.removeArea`          | 1             | namespaceId, scopeId, areaId   | none                           | syncable    | `scopes.removeAreaInTx`                                 |
| `scopes.removeWorkspace`     | 1             | scopeId                        | none                           | syncable    | `scopes.removeWorkspaceInTx`                            |
| `warps.create`               | 1             | namespaceId                    | `WarpCreateInput`              | syncable    | `warps.createInTx`                                      |
| `warps.update`               | 1             | namespaceId, warpId            | `WarpUpdateInput`              | syncable    | `warps.updateInTx`                                      |
| `warps.remove`               | 1             | namespaceId, warpId            | none                           | syncable    | `warps.removeInTx`                                      |
| `inventories.create`         | 1             | namespaceId                    | `InventoryCreateInput`         | syncable    | `inventories.createInTx`                                |
| `inventories.update`         | 1             | namespaceId, inventoryId       | `InventoryUpdateInput`         | syncable    | `inventories.updateInTx`                                |
| `inventories.remove`         | 1             | namespaceId, inventoryId       | none                           | syncable    | `inventories.removeInTx`                                |
| `inventories.stow`           | 1             | namespaceId, inventoryId       | `InventoryStowInput`           | syncable    | `inventories.stowInTx`                                  |
| `inventories.take`           | 1             | namespaceId                    | `InventoryTakeInput`           | syncable    | `inventories.takeInTx`                                  |
| `namespaces.create`          | 1             |                                | `NamespaceCreateInput`         | syncable    | `namespaces.createInTx`                                 |
| `namespaces.rename`          | 1             | namespaceId                    | `NamedInput`                   | syncable    | `namespaces.renameInTx`                                 |
| `namespaces.remove`          | 1             | namespaceId                    | none                           | syncable    | `namespaces.removeInTx`                                 |
| `namespaces.setDefault`      | 1             | namespaceId                    | none                           | syncable    | `namespaces.setDefaultInTx`                             |
| `taskspaces.create`          | 1             | namespaceId                    | `{name, scopeId}`              | syncable    | `taskspaces.createInTx`                                 |
| `taskspaces.createExact`     | 1             | namespaceId                    | `TaskspaceExactCreateInput`    | syncable    | `taskspaces.createExactInTx`                            |
| `taskspaces.rename`          | 1             | namespaceId, taskspaceId       | `NamedInput`                   | syncable    | `taskspaces.renameInTx`                                 |
| `taskspaces.remove`          | 1             | namespaceId, taskspaceId       | none                           | syncable    | `taskspaces.removeInTx`                                 |
| `taskspaces.prune`           | 1             | taskspaceId                    | none                           | syncable    | `taskspaces.pruneInTx`                                  |
| `taskspaces.reattach`        | 1             | taskspaceId                    | `TaskspaceReattachInput`       | syncable    | `taskspaces.reattachInTx`                               |
| `taskspaces.createFile`      | 1             | namespaceId, taskspaceId       | `{path}`                       | local-only  | Explicit host registration using `recoverFileOperation` |
| `taskspaces.saveFile`        | 1             | namespaceId, taskspaceId       | `{path, content, signature}`   | local-only  | Explicit host registration using `recoverFileOperation` |
| `taskspaces.createDirectory` | 1             | namespaceId, taskspaceId       | `{path}`                       | local-only  | Explicit host registration using `recoverFileOperation` |
| `taskspaces.renameEntry`     | 1             | namespaceId, taskspaceId       | `{path, name}`                 | local-only  | Explicit host registration using `recoverFileOperation` |
| `taskspaces.removeEntry`     | 1             | namespaceId, taskspaceId, path | none                           | local-only  | Explicit host registration using `recoverFileOperation` |

Shared taskspace lifecycle, exact creation, pruning, reattachment, imports and
card batches all belong to contract 1. The five filesystem kinds remain
local-only. They require explicit host recovery and cannot become normal roots
or composition children. `system.compose` validates every child against the
consolidated eligibility map.

`cards.move` allocation paths include the destination namespace and exact source
name. Matching names can skip allocations during replay without shifting later
identities. See the [binding keys](action-execution-scopes.md#invocations-and-allocations).

`scopes.create` retains the namespace argument for the client contract even though
creation is workspace-wide. CLI creation records a `scopes.create` composition
child with an empty legacy namespace argument. `scopes.remove` removes a scope
from one board. `scopes.removeWorkspace`
deletes the shared scope. Taskspace pruning and reattachment use full IDs without
requiring namespace lookup. Exact creation records nullable scope selection and
preserves the host-selected name.

Local recovery registration requires an independently retained journal operation
ID in the trusted host context. Match routing and supplied body fields to the
original invocation before confirmation. Bind the journal kind, generated
identity, paths and intended outcome to independently retained host intent.
An invocation path alone cannot identify an operation. Refuse recovery when the
original journal evidence is absent or different. The registered handler adapts
the invocation to explicit journal inspection and confirmation, without repeating
the filesystem callback. Installing these adapters remains part of P3-04.

## Host boundaries outside shared replay

These are write boundaries, not additional registered action kinds. Keep local
observations, files and recovery authority outside shared invocations.

| Writer                                                                         | Shared boundary                                                      | Local boundary and remaining integration                                                                                                                                                                 |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP and CLI database edits                                                    | Registered service kind or versioned composition above               | Production capture and write coverage in P3-01 and P3-05                                                                                                                                                 |
| Direct record calls and composite helpers                                      | Owning service kind or named syncable handler with stable bindings   | Require the owning action scope in P3-01 and P3-03                                                                                                                                                       |
| Namespace initialization                                                       | Contract 1 composition of namespace creation and default selection   | Restartable initial baseline activation in P4-02                                                                                                                                                         |
| JSON import and explicit inventory repair                                      | `system.import` and `system.repair`, with separate exact restoration | Enrolled managed imports capture shared replacement, repair and staged image handoff together while preserving local authority. CI confirmation remains in P3-02                                         |
| Taskspace directory claim, attach, rename, removal and recovery                | Versioned shared lifecycle intent where shared rows change           | `taskspace.claim` and `taskspace.directory` journals with explicit evidence inspection in [local file operations](../filesystem/local-file-operations.md). Host registration and routing remain in P3-04 |
| Taskspace file and directory-entry mutations                                   | None                                                                 | `taskspace.file` journal and `taskspace-service/recover-file.ts`. Bind explicit host recovery to the recorded operation ID and intent. Never replay the original disk callback                           |
| Taskspace paths, scan observations and layout moves                            | Prune or reattach only when shared identity changes                  | Device-local metadata, layout journal and explicit recovery. Preserve shared timestamps and destination attachments                                                                                      |
| Config CLI, workspace config and config editor                                 | None                                                                 | Local-only atomic file replacement. The editor checks the original file signature. Implement the local config intent below under P5-01                                                                   |
| Image upload, completion, abandonment and cleanup                              | Owning card edit for references                                      | Upload tracking, staging pins, manifest owners and image writer lock. Production coverage remains in P5-02 through P5-04                                                                                 |
| Migration and repair during epoch transition                                   | Trusted migrate mode, separate from ordinary actions                 | Durable transition gate, atomic migration history and resumable activation in P4-07                                                                                                                      |
| Backup, exact restoration and recovery activation                              | Baseline and complete effect-set selection, not intent replay        | Consistent local snapshot, staged installation, retained history, assets and destination authority in P4-03 through P4-08                                                                                |
| Derived indexes, static output, generated API files and authentication cookies | None                                                                 | Rebuildable output or host session state. Keep outside shared action history                                                                                                                             |

## Local config recovery contract

Phase 5 must add a local `workspace.config` journal intent, version 1, before
enrolling config writes. It is separate from shared action registry versions.
The required envelope contains `args: {path}` and a body with `content`,
`contentHash` and `expectedSource`. `path` is the workspace-relative config path.
`content` contains the exact serialized replacement bytes as UTF-8 text and
`contentHash` is their SHA-256 hash. `expectedSource` is either null for a missing
file or `{identity, signature, contentHash}` for the original file. The identity
contains device and inode numbers as decimal strings. The signature retains the
original inode, nanosecond modification time and byte size. A metadata signature
alone cannot prove unchanged contents.

Bind the journal record to an operation ID and the resolved workspace root's
physical identity. Validate and own the input and commit pending intent before
disk publication. Recheck the original target under the same host serialization
boundary used for publication. Use atomic replacement, then verify the intended
bytes and confirm the local receipt. A failed confirmation preserves pending
evidence and completed disk work.

Explicit recovery inspects the current target without rerunning the write. Matching
replacement bytes can be confirmed only after the journal, root and file evidence
are rechecked. An unchanged original remains pending for an explicit new attempt
or abandonment. A changed target or root blocks confirmation and preserves newer
contents. Keep this intent, config contents and errors device-local. Never add
them to a syncable composition or replay them on another device.

The current writers in
[`cli/lib/config.ts`](../../packages/kozane/src/cli/lib/config.ts) and
[`config-editor/handler.ts`](../../packages/kozane/src/cli/lib/config-editor/handler.ts)
use atomic replacement but do not yet publish this journal. P5-01 covers that
implementation and its interruption checks.

Initial config creation precedes database migration today. P4-02 must retain its
setup intent before publishing the config and carry it into initialization
recovery. Do not require an already active workspace journal for that first write.
An interrupted setup must preserve its config and partial database for inspection
instead of blindly recreating them.

## Local observation boundary

Taskspace scan observations use `updateTaskspaceLocation` or its transaction-bound
variant with `taskspaceId` and the supplied `path`, `pathKind` and `lastSeenAt`
fields. Own those values before queueing. Write only `taskspace_local` and preserve
the shared label and timestamps. Reattachment records shared identity separately
and publishes the attachment in host completion. Path movement that performs disk
work requires a directory journal. Ordinary observations do not rerun disk work
or become shared action kinds. P3-04 and P5-01 cover enforcement and host coverage.

## Coverage evidence

[`action-contract-inventory.test.ts`](../../packages/kozane/src/action-contract-inventory.test.ts)
checks this table against the consolidated contract and real service registry.
It verifies complete routing and body presence, rejects malformed envelopes and
checks shared execution and local recovery eligibility. Service,
capture and host workflow tests cover execution and recovery.

[`action-contract-compatibility.test.ts`](../../packages/kozane/src/db/api/action-contract-compatibility.test.ts)
checks malformed envelopes through the real contract 1 registry. It
verifies that incompatible versions and schemas leave SQL and binding sources
untouched. Persisted roots select their recorded registry and reuse their clocks
when replay changes the card edit branch. Later rebase and authoritative effect
sets preserve the original invocation, bindings and origin effects.

The same portable suite checks imported cards with missing, zero and supplied
timestamps in the consolidated contract. Distinct clocks remain attached to card IDs when the
handler processes a reversed working copy of the imported rows. Original input
and local attachment metadata remain intact. The suite is required by the fixed
native, Node WASM and browser capture gates. Browser runtime verification runs in CI.

Writer execution coverage includes
[`action-service-registry.test.ts`](../../packages/kozane/src/db/api/action-service-registry.test.ts)
for every syncable version 1 kind,
[`action-taskspace-v2.test.ts`](../../packages/kozane/src/db/api/action-taskspace-v2.test.ts)
for shared taskspace lifecycle semantics and
[`action-import-registry.test.ts`](../../packages/kozane/src/db/api/action-import-registry.test.ts)
for registered import and composition replay. The
[binding audit](action-execution-scopes.md#invocations-and-allocations) links
allocation and later-version writer checks.

These checks complete phase 1 contract verification. Production routing, local
journal integration and restoration verification remain in phases 2–5.
