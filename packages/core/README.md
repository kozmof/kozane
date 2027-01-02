# @kozane/core

Kozane core provides shared rules for reading and changing Kozane data.
Use it in Node or a browser to apply the same validation, placement rules,
and database schema.

Core owns domain types, errors, services, and schema migrations. Your host supplies
the database driver, transaction handling, filesystem access, and presentation.
Each host can choose its environment and reuse the same domain rules.

Image reference helpers (`imagePath`, `imageReference`, and `IMAGE_MAX_BYTES`)
are exported from the root entry. Hosts validate and store image bytes. Core
stores the card reference and does not access image files.

## What core is for

Core supports three main tasks.

- Build application features with services that validate inputs and change domain data.
- Share types and pure helpers between hosts, including placement previews and tag parsing.
- Create, upgrade, and inspect databases against the bundled migrations and schema.

The package includes JavaScript and TypeScript declarations. Drizzle and UUID are
runtime dependencies. Database drivers belong to the host.

## Where to start

Connect your application to core with the following steps.

1. Create a Drizzle database handle using the exported schema and your chosen driver.
2. Register the handle with `createDatabaseAdapter` and supply read and write transaction hooks.
3. Create a service context with `createServiceContext` to apply configured write limits.
4. Dispatch shared writes through registered actions with trusted capture. Use resource services for reads and inside registered handlers.
5. Keep filesystem operations and other host I/O in your application.

If core will also apply migrations, provide the optional migration hook described below.
Use pure helpers directly when a feature only needs a local calculation or preview.

### Choose a read or write boundary

| Task                                  | Entry point                                  | Guarantees and host responsibilities                                                                                                |
| ------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Read domain data                      | Resource services                            | Use the registered database and validated service context. Use snapshot helpers for related reads that must agree.                  |
| Change shared data                    | Registered actions with trusted capture      | Validate inputs, bind allocations and publish history in the owning transaction. Establish enrollment or recovery activation first. |
| Complete local image work             | Host callbacks inside the action transaction | Verify and retain image bytes through host-owned workflows. Propagate callback failures.                                            |
| Resolve records or integrate a driver | Low-level records from the database entry    | Supply configured validation and action capture at the owning boundary. Records alone do not provide either guarantee.              |

Read namespaces through the service API.

```ts
import { createServiceContext } from "@kozane/core/database";
import { namespaces } from "@kozane/core/services";

const context = createServiceContext();
const entries = await namespaces.list(db, context);
```

For a captured write, follow the complete
[action execution example](../../docs/actions/action-execution-scopes.md#use-the-public-opt-in-boundary).
It supplies a registry, fresh bindings, the schema version and trusted capture hooks.
For card creation with local image work, follow
[HTTP card creation](../../docs/actions/action-composition.md#http-card-creation).
The Node host completes upload pins before history publication in the same transaction.
Use the host's prepared service action rather than calling a resource writer directly
on an enrolled workspace. Request data must never select capture authority.

### Public entry points

Import from these seven entry points. Private module paths are unsupported and may change.

| Entry point               | Purpose                                                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `@kozane/core`            | Domain types, errors, limits, and pure helpers                                                                                      |
| `@kozane/core/database`   | Adapter registration, transactions, service context, and low-level records                                                          |
| `@kozane/core/schema`     | Drizzle tables and relations                                                                                                        |
| `@kozane/core/services`   | Resource operations and domain input validation                                                                                     |
| `@kozane/core/actions`    | Opt-in version 1–7 service groups, bindings, composition and recording/replay savepoints                                            |
| `@kozane/core/migrations` | Migration application, history checks, and schema comparison                                                                        |
| `@kozane/core/recovery`   | Shared reconstruction, content binding and projection validation, local snapshot capture, descriptor storage and asset requirements |

The actions entry exposes contract 1 service execution for trusted hosts. Use
`createServiceActionRegistry`, `composeActions`, `ActionInputs` and
`ActionKind` for imports, card batches, shared taskspace lifecycle, pruning,
reattachment, exact creation and the other shared services. Namespace moves bind
new identities to the destination and exact source name. The five filesystem
kinds remain local-only and require explicit host recovery handlers.

Supply fresh bindings for each root attempt. Use persistence hooks to publish
captured history in the owning transaction. Import `createActionHistoryCaptureHooks`
from `@kozane/core/actions` and pass its hooks to the group or composition.
Migration 0049 supplies persistent capture triggers and guarded transaction
buffers. Publication writes canonical history and clears the buffers atomically.
An optional trusted callback receives an immutable `ActionHistoryCaptureReceipt`
for local publication in the same transaction. Propagate every hook failure.
`effectAssetNames` and `selectAssetManifest` select image descriptors from
invocations and full before and after images. Hosts still supply trusted
metadata, verify files and own commit. Hosts establish workspace enrollment or
baseline activation before shared writes. Managed CLI and HTTP hosts supply
capture automatically. Sync queues remain pending.
`readActionHistoryRoot` reads immutable originals and completed execution sets
in one snapshot. It preserves exact sequence strings and full tagged effects
and refuses pending or malformed history. Replay uses the original root
invocation and its complete binding map. Hosts still select the baseline and
materialization order and validate the complete projection.
`withActionRecordingTransaction` groups sequential recording roots and trusted
host preflight under one outer commit. Each root has its own savepoint. Escaping
failures and failed commits roll back all roots, while failed savepoint cleanup
prevents commit even when caught. See
[recording sessions](../../docs/actions/action-execution-scopes.md#record-roots-inside-one-transaction)
for binding, ordering and lifetime rules.
`inspectActionHistoryOrigin` matches an independently retained original invocation,
complete bindings and capture metadata in one read snapshot. It reports matching
recorded history or unused root and effect-set IDs and refuses conflicting
requests. See [origin inspection](../../docs/actions/action-history-storage.md#match-a-retained-origin-request)
for retry and snapshot limits.
`captureActionHistoryCheckpoint` in the recovery entry captures matching local
rows, selected canonical effects, actual executions and original actions in one
read snapshot. Supply a trusted baseline and ordered expected counts. The helper
verifies exact live reconstruction before hashing four existing descriptors.
See [canonical checkpoint capture](../../docs/recovery/recovery-checkpoint-capture.md#capture-from-canonical-action-history)
for the existing parent-relation limit and host responsibilities.
`captureActionHistoryArchives` also captures broader originals and independent
run contexts on that snapshot. Supply explicit original and run inventories and
a complete trusted before-state for each run. The result uses existing archive
formats and leaves registration, SQL endpoint validation and image protection
to the host. See [canonical archive capture](../../docs/recovery/action-history-archives.md).
`rememberActionHistoryCheckpoint` registers all four trusted descriptors in one
transaction. It completes matching partial chains, preserves existing metadata
and refuses conflicting contents or changed SQL receipts. Retain payloads and
images separately. See [checkpoint registration](../../docs/recovery/recovery-checkpoint-capture.md#register-a-complete-checkpoint).
`describeActionHistoryCheckpointAssets` derives the existing recovery asset
payload from all four verified contents, independently trusted descriptors and
an image catalog. It includes transient effects, skipped original inputs and
active local requirements. It performs no SQL or image reads. See
[checkpoint image protection](../../docs/recovery/action-history-checkpoint-images.md)
for the Node save, reserve and verify sequence and broader-history limits.
`describeActionHistoryArchiveAssets` derives both current and broader image
manifests from the six archive sources and their independently trusted
descriptors. It keeps per-run baselines, full effects, actual inputs and every
archived original input beside current local requirements. See
[canonical archive images](../../docs/recovery/action-history-archive-images.md) for the
eight-file save and protected verification workflow.
`parseRecoveryBundleSources` owns and freezes the eight payloads used by
`describeRecoveryBundleIndex`. Parsing checks structure without authenticating
source contents or publication state. The Node host can
[assemble the registered canonical bundle](../../docs/recovery/action-history-recovery-bundles.md)
and return only after published files and image protection pass a fresh read.
`installRecoveryActionHistory` restores originals and sealed runs into matching
staged destinations after isolated SQL validation. It preserves exact sequence
integers, tagged attribution and later receiving edits on retry. The Node host
also verifies destination artifacts and protected images under the writer lock.
See [canonical history restoration](../../docs/recovery/recovery-action-history.md).
`inspectRecoveryMaterialization` checks restored history and current shared rows
in one read snapshot, then returns the original baseline and ordered selection.
It prepares bookkeeping without persisting a selection or authorizing activation.
`installRecoveryMaterialization` then persists that initial baseline and ordered
selection once. Matching retries preserve later receiving edits. Read the
immutable metadata with `readRecoveryMaterializationInstallation`. The Node host
rechecks artifacts and images before publication. See
[initial recovery bookkeeping](../../docs/recovery/recovery-materialization-installation.md).
`verifyRecoveryActivation` checks that bookkeeping against the exact restored
ledger, sequence head and current shared rows under the writer lock. The Node
preflight also checks staged artifacts and image bytes. The returned snapshot
does not grant epoch or write authority.
`blockRecoveryWrites` persists a verified destination's write block. SQL guards
hold shared rows and canonical history across connections and restarts while
local observations remain writable. Read intent with `readRecoveryWriteBlock`.
Continue with [recovery epoch activation](../../docs/recovery/recovery-epoch-activation.md)
after [recovery write blocking](../../docs/recovery/recovery-write-block.md).
Opt-in capture records its transaction-owned handler and publication scope in
schema 43 and clears it before success. Recovery refuses an unfinished scope.
See [capture scope ownership](../../docs/actions/action-capture-scope.md).
`activateRecoveryEpoch` verifies a blocked destination and commits captured-write
authority. Handlers can change shared rows and publication can append history.
Direct writes stay blocked, and matching retries preserve later captured work.
Read initial metadata with `readRecoveryEpochActivation`. See
[recovery epoch activation](../../docs/recovery/recovery-epoch-activation.md).
`readActiveRecoveryMaterialization` verifies the initial baseline and ordered
applied runs against the live shared projection. Use it inside the checkpoint
reader's supplied snapshot, or call `captureActiveRecoveryCheckpoint` with the
trusted activation identity and a new checkpoint ID. The helper captures all four
formats in one snapshot without a selection callback. See
[current recovery materialization](../../docs/recovery/current-recovery-materialization.md).
See [durable history storage](../../docs/actions/action-history-storage.md) and
[opt-in action execution](../../docs/actions/action-execution-scopes.md#use-the-public-opt-in-boundary).

The recovery entry provides portable staging, activation and checkpoint operations
for trusted hosts. Workspace enrollment and complete bundle file publication
remain host responsibilities.
Hosts retain the expected descriptor independently of received snapshot data and
own filesystem access and validation database disposal. See
[local recovery snapshots](../../docs/recovery/local-recovery-snapshots.md) and
[shared recovery projections](../../docs/recovery/shared-recovery-projections.md) for the
current contracts and remaining integration work.

[Combined checkpoint capture](../../docs/recovery/recovery-checkpoint-capture.md) reads
local rows and complete selected shared history in one consistent snapshot.
It verifies exact current shared rows against the reconstruction and hashes both
existing payload formats after successful read completion.

[Shared recovery executions](../../docs/recovery/shared-recovery-executions.md) prepare
selected scope records and effect attribution without invoking handlers. Their
descriptors preserve no-op children and invocation image requirements beside the
shared row checkpoint. Trusted descriptors can be retained in a local catalog.
The Node host can retain [saved execution payloads](../../docs/recovery/shared-recovery-execution-payloads.md)
after validating both saved source payloads and their original catalog bindings.

[Original recovery actions](../../docs/recovery/shared-recovery-actions.md) preserve
first-recorded inputs, bindings, local sequence values and provenance beside
selected executions. Their verification permits changed child inputs while
requiring the original root input and provider map. Trusted action expectations
can be retained in a local catalog with their original source bindings. Original
payloads can be retained by the [Node host](../../docs/recovery/shared-recovery-action-payloads.md).
The host can check original invocation images against saved manifests and carry
all five original expectations through image protection.

[Action archives](../../docs/recovery/shared-recovery-action-archives.md) prepare
first-recorded roots and descendants outside the current materialization. Their
trusted inventory preserves current originals exactly while retaining additional
inputs, bindings, sequence strings and provenance. Trusted archive descriptors
can be registered with all four original source bindings. Catalog verification
rechecks all five expectations after hashing. The Node host can retain
[saved archive payloads](../../docs/recovery/shared-recovery-action-archive-payloads.md)
after validating all four saved sources.
[Run archives](../../docs/recovery/shared-recovery-run-archives.md) bind additional roots'
origin, rebase and authoritative runs to those originals. They check each run's
independent context and both SQL endpoints while preserving current selected
contents. Trusted run descriptors can be registered locally with all five
original source bindings. Catalog verification rechecks all six expectations
after hashing. The Node host can retain
[saved run payloads](../../docs/recovery/shared-recovery-run-archive-payloads.md) after
validating all saved sources and independent SQL endpoints.
[Run archive asset checkpoints](../../docs/recovery/run-archive-asset-checkpoints.md) retain
trusted descriptors in a local catalog and bind per-run and first-recorded input
requirements to those original expectations and the current assets. The Node host can retain
[saved broader manifests](../../docs/recovery/run-archive-asset-payloads.md) after validating
all seven saved sources. The
[broader image workflow](../../docs/recovery/recovery-checkpoint-images.md#check-saved-broader-run-images)
reserves and verifies their combined requirements while checking all eight
original catalog bindings and files.
[Recovery bundle indexes](../../docs/recovery/recovery-bundle-indexes.md) bind all eight
payload references and their exact combined image requirements to an independent
content descriptor. The Node host can
[publish registered bundles](../../docs/recovery/recovery-bundles.md) after verifying all
source contents, exact original bindings and protected image bytes. Destination
image installation and canonical history restoration are described below.
Continue with initial bookkeeping, write blocking and captured epoch activation
as described in [recovery epoch activation](../../docs/recovery/recovery-epoch-activation.md).

[One-time local installation](../../docs/recovery/local-recovery-installation.md) stages
exact local rows and a destination-owned record in one commit. It requires an
empty canonical destination and complete migration history. The Node host can
validate a published bundle before this step. Matching retries preserve later
edits. Continue with [shared projection staging](../../docs/recovery/shared-recovery-installation.md)
after matching local installation. It preserves current local metadata and commits
exact shared rows with its own immutable destination record. Continue with
destination images below. Canonical history restoration follows artifact
retention. Continue with initial bookkeeping and captured epoch activation above.
[Shared-only staging](../../docs/recovery/shared-only-recovery-installation.md) uses an
independently trusted receiving identity and starts without source-device local
attachments. It requires a new empty destination and preserves later edits on
matching retries.
[Destination image installation](../../docs/recovery/recovery-image-installation.md)
copies required bytes under committed manifest protection, preserves interrupted
evidence and reuses verified files on retry. History, bookkeeping and activation
remain separate requirements.
[Staged bundle retention](../../docs/recovery/staged-recovery-bundles.md) preserves all
eight payloads and their index beside the destination images. The Node loader
revalidates those artifacts without source catalogs or files. History restoration,
initial bookkeeping and captured epoch activation follow these checks.
[Staged pending-operation inspection](../../docs/recovery/recovery-file-operation-inspection.md)
reads exact journal evidence without replay or confirmation. It requires matching
local installation authority and preserves values outside the JavaScript date range.

[Retained recovery history](../../docs/recovery/shared-recovery-retained-history.md)
prepares origin, superseded rebase and authoritative runs for selected roots.
It checks each run against its own complete before-state and can validate both
endpoints in isolated SQL databases. Durable complete history retention remains
pending.

Trusted retained-history descriptors can be registered locally with all four
original source bindings. Catalog-backed verification rechecks all five records
after hashing. The Node host can retain
[saved retained-history payloads](../../docs/recovery/shared-recovery-retained-payloads.md)
after validating all saved sources and each run's before and after SQL states.
Complete bundles remain pending.

[Retained asset checkpoints](../../docs/recovery/retained-recovery-asset-checkpoints.md)
bind per-run and original-input manifests to the retained history and current
asset descriptor. Verification checks all six source payloads and independent
row and invocation coverage before accepting the combined image requirements.
Trusted descriptors can be registered with all six original source bindings.
Catalog-backed verification rechecks all seven records after hashing. The Node
host can retain [saved manifest files](../../docs/recovery/retained-recovery-asset-payloads.md)
after validating all six saved sources. The
[image workflow](../../docs/recovery/recovery-checkpoint-images.md#check-saved-retained-run-images)
can reserve and verify their combined requirements while checking all seven
original catalog bindings and files. Complete bundles remain pending.

## Application operations

Resource services own domain validation, configured limits and mutations inside
registered action handlers. The `validation` and `guards` namespaces expose checks for
host filesystem adapters. The `rejection` namespace supplies batch validation errors
and messages.

`composeWrite` has been removed from `@kozane/core/database`. Use `composeActions`
with a service registry, registered readers, fresh bindings and trusted capture
hooks for shared writes that must commit together. Use
`withActionRecordingTransaction` when a host needs several recorded roots and
local bookkeeping under its own outer commit. See the
[write boundary migration guide](../../docs/actions/core-write-boundaries.md).

The `records` export provides table-level access through namespaces such as
`records.namespace`, `records.partition`, and `records.card`. It supports reference
lookups and Node compatibility, but does not apply configured service validation
or record history. `withTx` remains available for adapter infrastructure and local
bookkeeping. It does not replace captured shared writes.

Inventory repair uses the registered `system.repair` action with
`{ args: {}, body: { target: "inventories" } }`. The service exports
`inventories.repair` and `inventories.repairInTx` are removed. The record writers
`repairInventories` and `repairInventoriesInTx` are also removed from
`records.inventory` and `records.inventoryRepair`. Both retain
`findInventoryConflicts`, `InventoryConflicts` and `InventoryRepair`. Dispatch repair
through the captured registry, including when an import and repair must share a
transaction. See the [repair migration guidance](../../docs/actions/core-write-boundaries.md#request-inventory-repair-through-an-action).

All published service `*InTx` exports are removed. Dispatch registered action kinds through a captured
composition or caller-owned recording session. Internal registry handlers retain
domain validation, configured limits and cleanup in the owning action. DB-level
methods, namespace readers and input types remain available. See the
[removed export list](../../docs/actions/core-write-boundaries.md#replace-transaction-bound-service-calls)
for each method and its replacement.

Application card creation and editing keep upload completion in the owning
transaction. Portable hosts supply trusted local completion through their
captured boundary. The test-only raw card fixture refuses managed connections,
enrollment, canonical history and recovery authority. Shared record transaction writers are internal.
Ordinary service entry points open one adapter transaction and call the same
implementation. Use captured actions or recording sessions for shared writes.

Scope membership helpers now separate database and transaction handles.
`records.scopeRel.addScopeRel` and `addScopeRels` accept a `DB` and open one
write transaction. The public `addScopeRelInTx`, `addScopeRelsInTx`,
`addScopeMembersInTx` and `removeScopeMembersFromNamespaceInTx` exports are
removed. Record `scopes.addMembers` or `scopes.removeMembers`. Pass `scopeId`
to `cards.create` or `cards.createBatch` for membership during creation.
Use a recording session for a caller-owned commit. Existing memberships still
produce no extra insert or capture. Duplicate IDs in a recorded request remain
invalid. All six DB-level methods, four readers and both result types remain public. See the
[record migration guidance](../../docs/actions/core-write-boundaries.md#replace-transaction-bound-record-calls).

Layer and partition cascade transaction exports and layer transaction reordering
are removed. The two reassignment transaction exports are removed from both
`records.composite` and `records.compositeReassign`. Record `layers.remove`,
`partitions.remove` and `layers.reorder`. Recorded removal moves cards to
namespace defaults and protects default layers and partitions. Record explicit
card deletion in the same composition when cards should be deleted. DB-level
helpers, readers and reorder and count types remain public. Use the
[record migration guidance](../../docs/actions/core-write-boundaries.md#replace-transaction-bound-record-calls)
for the affected exports and caller-owned commits.

The remaining shared record transaction exports are also removed, including
namespace, scope, taskspace, glue, card, inventory and composite writers.
`reassignPartitionCards` and `writePlacements` are private transaction kernels.
DB-level helpers, readers and types remain public. `nextLayerZIndexInTx` only
reads stacking bounds. `updateTaskspaceLocationInTx` only changes local
attachments. Recovery metadata and image journals retain their own explicit
transaction APIs. See the
[complete migration list](../../docs/actions/core-write-boundaries.md#replace-transaction-bound-record-calls).

Input preparation accepts up to 64 nested object or array containers, counting the
root. Deeper inputs fail with `ValidationError` before dispatch. JSON input preparation
uses stricter prototype checks than the root `isPlainObject` helper, which accepts
non-null objects other than arrays without inspecting their prototypes.

### Taskspace database records

Use `records.taskspace.addTaskspaceInTx` to create a taskspace label and placement
inside your transaction. Attach directory information separately through
`updateTaskspaceLocationInTx`. Change the label with `updateTaskspaceNameInTx`,
and delete the database record with `deleteTaskspaceInTx`. Your host owns directory
creation, movement and removal.

Location and observation updates preserve `createdAt` and `updatedAt`. A label
request changes `updatedAt` only when the stored name changes. The existing
`addTaskspace` and combined `updateTaskspace` methods remain available. Path-only
calls to the combined update also preserve both timestamps.

Migration 0020 moves paths, path kinds and observations into `taskspace_local`.
The `taskspaceTable` schema export contains shared fields only. Read host views
through taskspace record readers, which join the device's local attachment.
Raw schema consumers can use `taskspaceLocalTable` for local fields.
Deletion retains local metadata for absent taskspaces. Ordinary readers hide
those attachments, and `getAllTaskspaceLocalMetadata` includes them for recovery.
Legacy methods that change both tables use one adapter transaction.

Use the `taskspaces` namespace from `@kozane/core/services` for validated shared
lifecycle operations. `create` requires a namespace, a label and an existing
workspace scope. `rename` and `remove` require namespace visibility. Their `InTx`
variants are removed. Dispatch registered taskspace actions through a captured
composition or recording session for caller-owned commits. Creation and rename return `SharedTaskspace`
without local attachment fields, and reject path and observation inputs.
These services change shared database rows, and your host owns filesystem work.

The `cardBatch` namespace retains the `CardBatchCreateInput` type. Its
`createInTx` writer is removed. Dispatch `cards.createBatch` to create its
inventory, cards and optional scope memberships through captured execution.

## Shared data and helpers

Use the root entry to share domain behavior across application features.

| Need                                    | Exports                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| Describe application data               | Entity, board snapshot, taskspace-file, tag, and service input types            |
| Preview inventory placement             | `cardSpan`, `planStow`, and other inventory geometry and layout helpers         |
| Preview splitting and squash placement  | Card splitting and squash placement helpers                                     |
| Parse and group tags                    | `scanTagLines`, `tagMatches`, `buildTagTree`, and related tag helpers           |
| Find text boundaries and display values | `scanUrls`, `applyPalette`, and `compareIds`                                    |
| Apply domain bounds                     | `CONTENT_MAX`, `BATCH_MAX`, `CARD_WIDTH_RANGE`, canvas bounds, and `PATH_KINDS` |
| Validate host file operations           | Taskspace listing/export bounds and `taskspaceNameIssue`                        |
| Share adapter checks                    | `byteLength`, `entryNameIssue`, `errorMessage`, and `isPlainObject`             |

Placement helpers allow previews to follow the same rules as services. Persist changes
through services. Hosts own server settings, gesture thresholds, and filesystem work.
Core's portable domain bounds do not depend on presentation configuration.

## Implement a database adapter

Register each database handle once with `createDatabaseAdapter`. Registration rejects
invalid handles, missing required hooks, and duplicate registration before changing
adapter state. Core owns adapter state and database failure normalization.

The driver hooks define the transaction guarantees on which services depend.

- Resolve only after commit and cleanup finish. Reject failed commits.
- On callback failure, roll back and finish cleanup before rejecting. Preserve the callback error.
- If rollback fails, invalidate the connection before accepting more work.
- Provide one consistent snapshot for the entire read callback.
- Serialize operations that share a connection.
- Never retry callbacks automatically. Callbacks may have external effects.

`ReadTx` exposes query builders without mutation builders or nested transactions.
Raw SQL readers remain trusted interfaces and can execute arbitrary SQL. Hosts must
enforce read-only access through driver or connection configuration. Type brands
separate handles at compile time, while registration and dispatch check required
reader methods at runtime.

For action capture, call `configureActionConnection(execute)` from
`@kozane/core/database` on each native connection before opening a transaction.
Pass an async callback that executes one SQL statement and returns rows with
numeric column indexes. The helper enables and reads back `foreign_keys` and
`recursive_triggers`. SQLite cannot enable foreign keys after a transaction begins.
Use `verifyActionConnection(execute)` to check the settings without changing them.
An unavailable setting raises `ActionConnectionError` with its `pragma` and
`observed` value. Driver failures propagate unchanged. Opt-in action scopes repeat
setup on their transaction connection and verify settings after completion.
Production action capture remains gated on adapter verification and write coverage.

### Reuse verified history

A captured write normally verifies the complete action history. Pass a `PersistentWriter` as the
second argument of the `write` operation when consecutive writes keep the same connection. Later
captured writes on that connection then verify only the new action and the rows it touched.

```ts
write: (operation) =>
  transaction((handle, committed) =>
    operation(handle, { connection, afterCommit: (callback) => committed.push(callback) }),
  ),
```

- `connection` — An object that identifies the open connection. Pass another object after replacing it.
- `afterCommit` — Runs synchronous callbacks after a successful commit. Never run them after a failure.

Replace the connection after any failed write. Omit the writer when writes can move between
connections. Each write then verifies the complete history. Any other change to the database also
causes a complete verification.

These functions work only with a `PersistentWriter`. Without one they do nothing.

- `prepareActionHistoryCapture(db, identity)` — Verifies an enrolled workspace before its first captured write. It writes nothing and reads without the write lock. Import it from `@kozane/core/actions`.
- `readForWriter(db, steps)` — Reads committed contents without the write lock, then lets you remember them if nothing was committed meanwhile. Import it from `@kozane/core/actions`.
- `keepCommitted(tx, rows)` — Keeps the verified history across a transaction that changed only local rows, such as an upload record. Call it last, after reading those rows back. Pass the exact number of changed rows.
- `rememberCommitted(tx, key, read)` — Keeps your own value that describes committed contents.
- `recallCommitted(tx, key)` — Returns that value while nothing else was written, or `undefined`.

### Migration hook

Migration application requires a separate `migrate(prepare)` hook. Ordinary write
transactions cannot provide its driver-owned boundary.

Invoke `prepare` with the database handle before opening the migration transaction.
It initializes the history table and returns ordered SQL statements with bound arguments.
Execute those statements atomically, disabling foreign keys before the transaction
begins. Restore foreign keys after commit or rollback. Resolve only after commit and
cleanup. Keep preparation and the batch exclusive to that migration operation, and
preserve statement boundaries and bound arguments.

Without this hook, migration application rejects before preparation. Failures propagate without
automatic retries or history repair. Preparation creates the history table outside
the atomic batch, so a failure may leave an empty table. Schema changes and history
inserts within the batch roll back together. Inspect failures before explicitly retrying.
The Node adapter uses the existing native migration batch operation.

## Manage database compatibility

Migration history and schema validation answer different questions. History checks
verify which bundled migrations were recorded. Schema checks verify the database's
actual structure. Integrity and foreign-key checks remain separate requirements.

### Apply and validate migrations

Call `applyMigrations(db)` to apply pending migrations and verify complete history
after commit. Its result includes `schemaVersion` and the IDs applied by that call.
`schemaVersion` is the final bundled migration ID.

Call `validateDatabaseMigrationHistory(db, mode)` to read and validate history in one
read transaction. A missing history table counts as empty and is never created by validation.
Choose the mode explicitly.

| Mode       | Purpose                                                                            |
| ---------- | ---------------------------------------------------------------------------------- |
| `prefix`   | Accept an empty history or a matching contiguous prefix and return pending records |
| `complete` | Require every bundled migration, including when validating a restoration           |

For custom history reads, pass rows ordered by `created_at`, including `hash` and
`created_at`, to `validateMigrationHistory(rows, mode)`. Both modes reject duplicates,
gaps, unknown timestamps, and hash mismatches. The helper never sorts, writes, or
repairs history. `MigrationHistoryError.reason` identifies the failure. The ordinary
Node workspace compatibility path remains separate from these strict checks.

Bundled records preserve journal metadata, original SQL, SHA-256 hashes, and ordered
statements. Statements split only at Drizzle breakpoint markers to preserve trigger bodies.

### Validate the schema

Call `validateDatabaseSchema(db)` to compare the entire database in one read transaction.
It returns a frozen successful comparison or throws `SchemaMismatchError` with
`reason: "schema_mismatch"`. The error's `comparison` lists missing, unexpected, and
altered object keys. Other read failures propagate unchanged. Validation never repairs
or migrates a database.

For custom inspection, pass an async SQL-to-row-array callback to `readSchemaManifest`
inside the driver's read transaction. Compare the result with
`compareSchemaManifests(actual, expected)`. Omitting `expected` uses the deeply frozen
`canonicalSchemaManifest`, generated from a fresh database with all bundled migrations,
including the history table.

The manifest covers tables, columns, declared types, nullability, defaults, primary
and foreign keys, constraints, indexes, triggers, and views. Objects use SQLite binary
ordering by type and name. Columns retain ordinal order, foreign keys use ID and
sequence order, and index shapes sort by their JSON representation. Index shapes omit
implicit names but retain ordered columns, uniqueness, origin, and partial flags.
SQLite-owned objects whose names begin with `sqlite_` are excluded. Other extra objects
are rejected.

`normalizeSchemaSql` removes whitespace and comments outside quoted tokens and trailing
statement terminators. It preserves token spelling, case, quoting, literals, operators,
and expressions. Declared types and defaults use the same normalization. Constraints,
partial predicates, triggers, and views retain their normalized SQL definitions.

## Develop and verify core

Run commands from the repository root.

| Task                                                      | Command                                                  |
| --------------------------------------------------------- | -------------------------------------------------------- |
| Check committed migration inputs and build core           | `pnpm build:core`                                        |
| Generate SQL and refresh core inputs after schema changes | `pnpm db:generate`                                       |
| Refresh core inputs from existing SQL                     | `pnpm --filter @kozane/core migrations:refresh`          |
| Check committed migration records                         | `pnpm --filter @kozane/core check:migrations`            |
| Check the canonical schema manifest                       | `node packages/core/scripts/generate-schema.mjs --check` |
| Verify the installed core package and adapter contracts   | `pnpm check:core-package`                                |
| Verify client package compatibility                       | `pnpm test:client-package`                               |

Run `pnpm check:core-package` for every adapter change. Add host-specific failure
injection checks for commit and rollback. Before releasing API boundary changes, run
both package checks, review exported declarations, and record intentional changes in
a changeset. Removing or changing exports requires a compatibility review.

The core package check installs an isolated tarball with declared dependencies and
explicit driver dependencies. It checks public types and runtime exports, browser
bundles, migrations, schema compatibility, upgrades, relation preservation, rollback,
and driver commit boundaries. Packed libsql and sqlite-wasm consumers exercise public
adapter hooks, writes, nullable updates, missing reads, and rollback. Schema checks
also run against native SQLite. Packed checks reject UI configuration in the archive.

The repository builds core before checking, testing, or building consumers. Node
builds keep core external and check that schema objects, adapter state, and error
constructors are shared with the installed package. Package smoke checks install the
core candidate alongside the CLI candidate for local and global installs.

### Release preparation

`prepublishOnly` runs `release:check:core`. It packs isolated core and client candidates,
checks retained corpus bytes and outcomes through both packages, and runs client style
and restoration Chromium suites. This requires repository development dependencies,
the pinned Chromium installation, and full Git history for corpus retention checks.
Earlier corpus records must remain unchanged.

See the [corpus workflow](../../tests/compatibility/README.md),
[verification guidance](../../docs/testing/verification.md), and
[local release guide](../../docs/guides/releases.md) for maintenance and publication procedures.
