# Action execution scopes

Action execution scopes keep a root and its children inside one rollback
boundary. Normal CLI and server startup establish
[mandatory enrollment and capture](action-workspace-enrollment.md#normal-application-startup).
Portable embeddings supply their own trusted capture and recovery host.

## Use the public opt-in boundary

`@kozane/core/actions` exposes version 3 service execution through the package
export map. It provides `createServiceActionRegistryV3`, `createActionBindings`,
`runActionGroup`, `composeActionsV3`, `withActionRecordingTransaction` and
`withActionReplayTransaction`, with their public context, result, binding and error
types. `CompositionOptionsV3` and
`CompositionAccessV3` pin typed composition dispatch to version 3 inputs and
syncable kinds.

Contract version 4 adds `cards.createBatch` on schema 39. Use
`createServiceActionRegistryV4` and `composeActionsV4` with `ActionInputsV4`,
`CompositionOptionsV4`, `CompositionAccessV4` and `LocalRecoveryHandlersV4`.
It inherits version 3 intents and uses the same binding providers, root runner
and replay sessions. Earlier contracts reject the new kind. The handler accepts
full namespace, partition, layer and optional scope IDs, parsed string fragments
and optional coordinates. It creates an inventory and the complete card batch
atomically, with bound IDs and one creation timestamp across insert chunks.
See [CLI batch creation](action-composition.md#cli-batch-card-creation) for the
adapter boundary and replay rules.

Contract version 8 keeps version 7's envelopes and binds namespace-move identities
to the destination namespace and exact source name. Use
`createServiceActionRegistryV8` and `composeActionsV8` with `ActionInputsV8`,
`CompositionOptionsV8`, `CompositionAccessV8` and `LocalRecoveryHandlersV8`.
It supports schemas 39–49. New CLI and HTTP namespace moves select version 8.
Earlier contracts retain their original allocation paths for historical replay.

Contract version 5 adds `taskspaces.prune` on schema 39. Use
`createServiceActionRegistryV5` and `composeActionsV5` with `ActionInputsV5`,
`CompositionOptionsV5`, `CompositionAccessV5` and `LocalRecoveryHandlersV5`.
Its envelope is `{args: {taskspaceId}}` without a body or namespace argument.
The shared service clears card links and removes the selected record while
retaining local attachments. An already-absent record succeeds without row
effects. It works for unplaced taskspaces even when no namespace exists.
Contracts 1–4 reject pruning and retain their existing meanings. Version 5
inherits batch creation, shared imports and the other earlier intents.
Filesystem discovery belongs to the host. See
[CLI scan cleanup](action-composition.md#cli-taskspace-scan-cleanup).

Contract version 6 adds `taskspaces.reattach` on schema 39. Use
`createServiceActionRegistryV6` and `composeActionsV6` with `ActionInputsV6`,
`CompositionOptionsV6`, `CompositionAccessV6` and `LocalRecoveryHandlersV6`.
Its arguments contain the full `taskspaceId`. Its body contains an exact `name`
and an explicit `namespaceId` string or null. The service inserts the discovered
identity with one bound creation timestamp and no local attachment. Existing
identities fail, and a missing recorded namespace does not select a fallback.
Contracts 1–5 reject the new kind. See
[CLI scan reattachment](action-composition.md#cli-taskspace-scan-reattachment)
for host selection, atomic local updates and marker publication.

Register all five local recovery handlers when creating the service registry.
Each handler belongs to the host's explicit file recovery workflow. Local-only
operations remain unavailable through normal root execution and composition
dispatch.

Pass a registered adapter, service context and trusted capture hooks to the
boundary. Allocate a fresh binding provider for each root attempt.

Application layer services use prepared version 3 roots for the existing
HTTP endpoints. The managed host owns capture and rejects optional recording
overrides. Portable embeddings supply trusted hooks through `@kozane/core/actions`.
Optional wrapper arguments remain temporarily for low-level fixtures while
[CL-02](action-stamping-cleanup-tasks.md#remove-compatibility-and-duplicate-paths)
continues. Request body fields do not select the recording provider.
See [HTTP layer writes](action-composition.md#http-layer-writes)
for response compatibility, capture errors and replay behavior.

Application partition services use the same prepared boundary for version 3
creation, rename and removal roots. Creation binds its ID, while removal keeps
the existing current-default reassignment semantics. See
[HTTP partition writes](action-composition.md#http-partition-writes) for replay,
retained card fields and endpoint compatibility.

Application warp services use prepared version 3 creation, position update and
removal roots through the same service preparation code. Creation binds its ID.
Position handling retains the service context's configured canvas limits and
rounding rules. Replay uses the destination's context without rewriting original
inputs. See [HTTP warp writes](action-composition.md#http-warp-writes).

Application inventory services use prepared version 3 roots for creation,
updates, removal, stowing and taking. Creation binds its ID, and storage changes
retain their card, slot and glue semantics in the owning transaction. Original
nested inputs remain available for replay, which uses the destination context's
position limits. See [HTTP inventory writes](action-composition.md#http-inventory-writes).

Application glue services use prepared version 3 creation and removal roots.
Creation binds the group ID and keeps the explicit card selection. Both methods
retain orphan cleanup and cleared-card replies while preserving card fields.
See [HTTP glue writes](action-composition.md#http-glue-writes) for group survival,
replay and rollback behavior.

Application scope services use prepared version 3 roots for creation, rename,
board removal, membership changes and area changes. Creation and rename remain
global, board removal retains other references, and area writes keep configured
limits and ownership checks. See
[HTTP scope writes](action-composition.md#http-scope-writes) for invocation routing,
replay, replies and rollback behavior.

Application namespace creation uses one prepared version 3 root with empty
routing arguments. It binds namespace, default partition and default layer IDs
and preserves duplicate names and default selection. See
[HTTP namespace creation](action-composition.md#http-namespace-creation) for
replay, atomic creation, capture requirements and endpoint compatibility.

Application card position, layer, partition and front/back stacking services use
prepared version 3 roots with original arrays and namespace route IDs. They
preserve card timestamps, storage and other links while retaining position limits
and current-stack rules. See
[HTTP card positions, assignments and stacking](action-composition.md#http-card-positions-assignments-and-stacking)
for replay, no-op history, replies and rollback behavior.

Application card namespace moves use one prepared version 3 root through the
same boundary. Exact name remapping binds missing partitions and layers while
retaining storage release, glue cleanup, taskspace ownership and timestamps. See
[HTTP card namespace moves](action-composition.md#http-card-namespace-moves)
for allocation paths, replay and rollback behavior.

Application card splitting uses a prepared version 3 squash root. It binds the
inventory and piece IDs and one nonzero clock while retaining inheritance,
layout, stacking, scope transfer and source deletion in the same transaction. See
[HTTP card splitting](action-composition.md#http-card-splitting) for replay,
complete replies and failure rollback.

Application card creation uses a prepared version 3 root with a bound card ID
and creation clock. An owned host callback completes upload pins before capture
publication in the same transaction. Shared replay leaves destination pins
untouched. See [HTTP card creation](action-composition.md#http-card-creation)
for storage, replies, local completion and rollback behavior.

Application card updates use a prepared version 3 root with full namespace and
card IDs. Text requests bind a clock while field-only edits preserve historical
timestamps without clocks. Upload completion remains local and runs before
capture publication. See [HTTP card updates](action-composition.md#http-card-updates)
for restacking, storage refits, replay, replies and rollback behavior.

```ts
import {
  createActionBindings,
  createServiceActionRegistryV3,
  runActionGroup,
} from "@kozane/core/actions";

const registry = createServiceActionRegistryV3(recoveryHandlers);
const group = await runActionGroup({
  db,
  registry,
  schemaVersion,
  invocation: {
    id: rootId,
    kind: "system.repair",
    contractVersion: 3,
    input: { args: {}, body: { target: "inventories" } },
  },
  bindings: createActionBindings({
    mode: "record",
    allocateId: () => crypto.randomUUID(),
    now: () => Math.floor(Date.now() / 1000),
  }),
  createContext: (actions, db) => ({ actions, db, value: context }),
  ...captureHooks,
});
```

The host supplies `rootId`, the supported `schemaVersion`, `context` and
`captureHooks`. Use the numeric migration index for `schemaVersion`. For a
database with complete bundled migration history, that index is
`migrations.at(-1)!.idx` from `@kozane/core/migrations`.
Hooks use the provided transaction for log, execution-context and
local image-protection bookkeeping. A failed hook rolls back the action with
its captured records. The entry does not install persistent capture tables or
guards. Without persistence hooks it returns execution metadata without storing
an action log.

Replay sessions run roots sequentially with separate savepoints. Supply recorded
bindings through `createActionBindings({mode: "replay", bindings})` for intent
replay. The [workspace recovery boundary](action-workspace-recovery.md) owns durable
selections and production activation. Hosts still own outcomes and failure
classification. Network reconciliation remains in the
[later sync checklist](action-sync-tasks.md). Browser runtime checks run in CI.

## Dispatch real service actions

`actions/service-registry.ts` provides `createServiceActionRegistryV1`.
It installs handlers for every declared syncable database service kind and
the built-in `system.compose` interpreter. Each database handler forwards its
complete routing arguments and body to the corresponding `InTx` service.
The registry supports schemas 19–49.

Supply a complete `LocalRecoveryHandlersV1` map when constructing the registry.
Missing handlers, wrong handler roles, unknown kinds and attempts to replace a
database handler are refused. Local-only kinds remain excluded from recording
and intent replay. The registry invokes host recovery callbacks only through
its explicit `recover` operation. The
[filesystem boundary](action-stamping-production-routing.md#filesystem-separation)
keeps durable local recovery separate from shared handlers.

Use the registry with `runActionGroup`, `composeActions` or a replay session.
Each execution context supplies the guarded `db`, current `actions` frame and
`value` containing a `ServiceContext`. Create those limits with
`createServiceContext`. The context type can include additional host fields.
Replay validates against the executing host's limits and resolves layout against
its current rows while retaining the original envelope and recorded bindings.

Service registry dispatch verifies that the transaction handle belongs to a live
execution frame and uses that frame's binding provider. Direct calls with an
ordinary transaction or a different provider raise `ActionScopeRequiredError`.
Closed or suspended frames fail ownership checks. Registry validation and mode
errors share the frame's failure latch even when a named handler catches them.
Explicit host recovery remains a separate operation.

Handler semantics, invocation shapes and allocation paths belong to contract
version 1. Incompatible service changes require a new registry version. This
factory selects handlers without installing history or guards. Shipping Node
hosts add those through [managed enrollment](action-workspace-enrollment.md).

Registry catalogs read each registration's version once and require a positive
safe integer. The retained version controls duplicate checks, lookup and
compatibility reports. A later getter value cannot overwrite an earlier
registration. Selection returns the registered instance without preparing input
or invoking a handler.

## Replay shared taskspace actions with version 2

`createServiceActionRegistryV2` supports schemas 20–40 and action contract 2. It keeps
the existing database handlers and adds shared taskspace creation, label changes
and removal through `services/taskspaces.ts`. Supply `LocalRecoveryHandlersV2`
with exactly the five file operation recovery handlers. Lifecycle recovery
overrides are refused.

The lifecycle envelopes keep their routing and body shapes. Creation requires
`namespaceId`, a nonblank name and an existing workspace scope. Rename and removal
require an existing namespace and a taskspace visible there. Unplaced taskspaces
remain visible on each existing namespace. Shared service results contain identity,
placement, label and timestamps without local attachment fields.

Creation and label inputs refuse extra fields, including paths and observations.
These handlers read and mutate only shared rows. They do not consult directory
configuration, read local metadata or invoke host filesystem callbacks. A label
may contain characters that would be invalid in a directory name. Removal clears
card references through the existing foreign key and preserves local metadata.

Version 1 retains five local-only file declarations. Shared taskspace lifecycle
handlers start with version 2. Its five file methods also remain local-only.
Select the contract explicitly through the registry catalog. Version 2 refuses
schema 19 before entering handlers.

Use `composeActionsV2` to record shared taskspace children. Both composition
wrappers refuse the wrong registry version before running the callback.
`replayComposition` accepts either matching registry and interprets its stored
child list. Every descendant uses the root's contract and binding provider.

Libsql and Node WASM tests cover local metadata independence, retained attachments,
scope and namespace validation, cascades, caught failures, replay and nested
compositions. The current HTTP client sends label changes to
`PATCH /[namespaceId]/api/taskspaces/[taskspaceId]/label`. The Node wrapper uses the
shared service and reads attachment fields for the existing response inside the
same transaction. It does not consult directory configuration or touch disk.
The combined label and directory rename endpoint has been removed. Creation,
removal and CLI lifecycle workflows use the
[production filesystem boundary](action-stamping-production-routing.md#filesystem-separation)
for shared capture and durable local recovery.

## Request an inventory repair

`system.repair` is a syncable version 1 action with an explicit repair target.
Its current envelope is workspace-wide.

```json
{ "args": {}, "body": { "target": "inventories" } }
```

The handler accepts only that target and refuses extra body or routing fields.
`actions/repair.ts` validates the request and calls the inventory repair service
inside the owning action transaction. It clears legacy half placements, moves
overlapping cards and removes stored cards from glue groups. Placement and glue
changes roll back together if SQL, a child or history persistence fails.

Repair reads current rows during intent replay. It may change different cards or
find nothing to do. Each execution retains the original request and bindings,
including no-op executions. Inventory repair allocates no IDs or clock readings
and preserves card timestamps. It can run as a named composition child or inside
a root replay savepoint.

Exact restoration does not invoke this handler. Keep requested repair separate
from loading recorded row images. Live `inventory repair` uses a version 3
`system.repair` root through `cli/lib/inventory-repair-action.ts`. Managed imports
record repair after import as ordered children of one captured composition. See
[CLI inventory repair](action-composition.md#cli-inventory-repair) for transaction
and output behavior.

## Import shared rows inside an action

`actions/import-shared.ts` provides the internal `importSharedRowsInTx` executor.
It requires a live action handle and its owning binding provider.
`createServiceActionRegistryV3` registers `system.import` on schemas 20–49 with
the envelope `{args: {}, body: {tables}}`. The `tables` field is the complete map
described below. Version 3 inherits the version 2 database handlers and requires
the same five local recovery registrations. Versions 1 and 2 refuse imports as
roots and serialized children. Managed imports use
[production capture](action-workspace-enrollment.md#capture-json-imports).

`prepareSharedImportInput` from `@kozane/core` builds that envelope from decoded
export tables. It selects shared SQL columns, reads selected fields through data
descriptors and returns a deeply frozen copy. Local tables and unrelated export
fields are excluded without invoking their accessors. Card timestamp omissions,
zero values and boolean cells remain unchanged for action execution.

The internal CLI `prepareDbJsonActionImport` helper validates supported dump
versions, references and local path permissions before returning a plan. Its
`input` field contains the version 3 shared envelope. Its `localTables` field
contains separately owned local row groups, with counts for every portable table.
Legacy inline taskspace paths are split into local rows. Only explicit permission
allows absolute paths, and that permission is captured before dump validation.
Preparation opens no database and performs no filesystem work. The live CLI
now uses one version 3 root and replaces local rows in owned host completion.
See [CLI JSON import](action-composition.md#cli-json-import) for the transaction
and replay boundary.

`sharedImportAssetNames` validates a version 3 input and returns sorted, unique
managed image names for incoming shared references. The CLI plan exposes this
list as `requiredImages`, derived from its owned `input`. Local metadata and
discarded export columns cannot add requirements. This list supports staging
before execution. Capture adds references from replaced and intermediate row
images when publishing the completed effect manifest.

`stageDbJsonSharedActionImport` connects JSON preparation to the host image
staging workflow. Pass the destination database, workspace root, root action ID,
dump and an optional image catalog. It validates the dump before reserving
protection and returns the owned shared input with its verified staging owner. Failed image
verification leaves the reservation available for retry after database reopen.

When the catalog is omitted, the bridge discovers current local image identities
under the image writer lock and commits their complete pending manifest before
retention. Existing reservations keep their expected hashes on retry. See
[local image discovery](action-asset-manifests.md#discover-local-image-identities)
for discovery failures, archive handling and cleanup serialization.

This shared-only bridge returns `localPolicy` as `preserve-existing`. Its
`sharedCounts` cover the 12 shared tables, and `ignoredLocalCounts` report the 14
portable local tables. The result omits transported local payloads. Existing
taskspace paths, filesystem journals, upload pins, retained owners and recovery
catalogs remain on the destination. Destination installation authority also
remains intact. Legacy dump validation and explicit absolute-path permission
checks still apply before staging.

The bridge prepares and protects an import without executing it. A trusted caller
must run its `input` through the version 3 action registry and publish the
[image ownership handoff](action-asset-manifests.md#publish-staged-import-images)
with captured history. Node tests exercise that path and verify exact local and
destination-authority preservation through successful publication and rollback,
including historical values outside JavaScript's safe integer range. The
[managed CLI importer](action-workspace-enrollment.md#capture-json-imports) joins
this staging bridge to production capture and image publication.

### Run standalone inventory repair through capture

Managed CLI repair uses its enrolled action host. The internal
`cli/lib/action-repair.ts` runner and its session variant are removed. Portable
hosts record `system.repair` through the public action API with trusted capture
and image publication. Register all five local recovery handlers, supply fresh
recording bindings and use the matching registry contract version.

For a Node host, record repair inside the production image boundary. The host's
`commitImages` callback must reserve and verify the selected manifest, retain its
effect-set owner and return the ownership receipt in the supplied transaction.

```ts
const group = await withActionRecordingTransaction(db, async (session) => {
  await trustedPreflight(session.db);
  return runWithCapturedActionImages({
    root,
    effectSetId,
    capture: captureFactory,
    commitImages,
    execute: (persistence) =>
      session.record({
        registry: createServiceActionRegistryV3(recoveryHandlers),
        schemaVersion: actionSchemaVersion,
        bindings: freshRecordingBindings,
        invocation: {
          id: actionId,
          kind: "system.repair",
          contractVersion: 3,
          input: { args: {}, body: { target: "inventories" } },
        },
        createContext: (actions, db) => ({ actions, db, value: context }),
        ...persistence,
      }),
  });
});
```

The trusted factory supplies `enter`, `leave` and `complete` hooks. Completion
must await exactly one image publication for the declared effect set in its own
transaction. The host retains the complete captured manifest and commits it with
repair rows and history. It preserves
existing local metadata, upload records, other owners and card timestamps.
Repair requests no generated ID or clock bindings. A no-op still records one
execution and publishes an empty image manifest.

The session records through the caller's root savepoint and retains images in
that same transaction. Preflight reads can use `session.db` before recording.
A root result remains provisional until the outer recording transaction resolves.
An outer callback or commit failure rolls back repair, canonical history and image
ownership together. See [recording sessions](#record-roots-inside-one-transaction)
for sequential calls, savepoint failure handling and session lifetime.

For existing local image files without a supplied catalog, pass
`createDiscoveredActionHistoryImageCapture(trustedCaptureMetadata, root)` as
`capture`. The [Node discovery factory](action-history-storage.md#discover-existing-image-descriptors)
describes required live or archived bytes under the owning writer lock. Repair
then reserves and verifies those descriptors in the same transaction. Existing
immutable name identities continue to apply. Discovery installs no files.

Managed repair, portable Node hosts and staged import share the host publication guard in
`lib/server/captured-action-images.ts`. It binds the workspace directory across
the attempt, holds the image writer lock before capture entry, preserves exact
protection evidence and drains pending publication before rollback. Missing,
duplicate, misrouted, early or late publications refuse the whole group even when
caught by capture code. Failed image verification, capture or commit preserves
the prior rows and history for a retry with fresh bindings.

Native tests execute real repair and no-op requests, preserve opaque local values
across all 14 local tables and three destination authorities, and verify image,
SQL, publication and commit rollback.

Native process tests terminate repair at six acknowledged boundaries from root
entry through commit. Fresh connections verify complete durable schema and rows,
integrity, foreign keys and persistent guards. Death before commit preserves the
prior repair state, history and ownership for a fresh-process retry. Death after
commit retains one complete execution, repaired placements and its image owner.
Both cases preserve signed 64-bit card timestamps, opaque local observations,
queued deletion requests and unchanged image files. Competing cleanup is refused
while the writer is paused. Reusing the completed capture identity refuses another
execution. Prototype outcome lookup remains pending.

For canonical capture, match the original repair request through
[`inspectActionHistoryOrigin`](action-history-storage.md#match-a-retained-origin-request).
Retain its trusted capture stamp and invocation independently before attempting
repair. The original version 3 `system.repair` input targets `inventories` and
requires an empty generated binding map. In a verified recovery destination,
[CLI origin matching](recovery-epoch-activation.md#match-an-original-request-from-the-cli)
also reports the current selection without printing the request payload.
These readers inspect canonical history and do not read prototype capture logs
or recover handler replies. Keep automatic retry separate from inspection.

Managed CLI repair uses [production capture](action-workspace-enrollment.md#capture-cli-action-roots).
Browser runtime verification runs in CI.

### Run staged JSON imports through capture

The internal `runStagedDbJsonSharedActionImport` runner executes a staged import
through the public version 3 service boundary. Pass the staged result, a numeric
schema index, the declared effect-set ID, fresh recording bindings and the five
local recovery registrations. The shared-only policy preserves existing local
metadata. Inventory repair runs only when explicitly requested.

```ts
const group = await runStagedDbJsonSharedActionImport({
  db,
  staged,
  schemaVersion: actionSchemaVersion,
  effectSetId,
  bindings: createActionBindings({
    mode: "record",
    allocateId: () => crypto.randomUUID(),
    now: () => Math.floor(Date.now() / 1000),
  }),
  recoveryHandlers,
  capture: captureFactory,
});
```

Pass `repair: "inventories"` to record a `system.compose` root with ordered
`system.import` and `system.repair` children at the stable paths `["import"]` and
`["repair"]`. Supply recording bindings that can allocate the child IDs. The
composition returns the repair result and commits both children, capture and
image ownership together. A repair, publication or commit failure rolls back the
whole group and keeps staging retained for a retry with fresh bindings. Omitting
the option records only the import and preserves imported inventory placements.
Unknown repair targets are refused before capture preparation.

The trusted `captureFactory` opens existing capture state without changing rows.
It receives an image publisher and returns callable `enter`, `leave` and
`complete` hooks. Its completion hook must await exactly one publisher call in
the provided transaction. Pass `{kind: "effect-set", id: effectSetId, manifest}`
with the complete manifest derived from captured history. Replaced and
intermediate images can add requirements beyond the incoming staging manifest.
Text-only imports still publish an explicit empty manifest and transfer their
staging owner.

The runner owns staged input and metadata before asynchronous preparation. It
binds the workspace directory throughout the attempt and verifies retained
incoming bytes before root capture entry, child ID or clock allocation. It retains
the original protection receipt across all children. Hooks use the provided
transaction for history and execution context. Image protection changes go
through the supplied publisher. Changed workspace roots, missing hooks, altered
staging evidence or unsupported schemas refuse execution.

Publication is bound to the declared effect-set ID and owning completion
transaction. Duplicate, early or late calls are refused. Caught publication
failures still abort the root. If completion fails or returns with publication
pending, the runner settles that work before rollback. It then checks the final
owner receipts and every owner and upload record without decoding unrelated SQL
timestamps. Completion callbacks cannot silently change earlier protection.

Import rows, captured history and image ownership commit together. Failed byte
verification, capture publication or commit preserves the earlier staging owner
and newer disk contents. Retry with fresh recording bindings. The runner returns
the root input, generated bindings and execution records. It does not install
capture tables or provide an enrollment workflow. Native tests use production
workspace enrollment and canonical history with actual image files. The
[managed importer](action-workspace-enrollment.md#capture-json-imports) supplies
production enrollment, canonical history and CLI routing.

Native process tests terminate workers at eleven acknowledged boundaries across
reservation, retained verification, root entry, import, repair, image handoff,
capture completion and commit. Fresh connections compare complete durable rows
and schema, check database integrity and foreign keys, and verify persistent
guards. Pending and retained owners protect queued images from cleanup, including
cleanup attempted by another process while the writer lock is held. Files retain
their bytes and filesystem identities.

Death before the root commit leaves the original shared rows, local metadata and
history intact. A fresh process resumes staging and executes with fresh bindings.
Death after commit preserves one complete group, repaired rows, retained history
images and released staging. Reusing that released staging owner is refused
without adding another group. Durable outcome lookup remains pending.

### Verify import effects and rows

The import capture fixture verifies image bytes and retains an effect owner
before releasing incoming staging in the same transaction. Replaced and
intermediate images stay protected after all live rows disappear. Missing
manifests, changed bytes, publication failures and failed commits preserve the
pending stage and earlier history. Restoration verifies retained bytes before
changing rows and does not rerun import handlers or allocate clocks.

Pass a complete map of the 12 shared SQL table names to row arrays, including
empty tables. Every row supplies its SQL columns except optional card timestamps.
Unknown tables, local metadata, destination authority and migration history are
refused. Keys must be nonempty strings and unique within each table. Cells accept
null, well-formed strings, finite numbers and booleans. Unsafe integers are
refused, and booleans bind as SQLite integers. Supplied card timestamps must be
safe integer numbers, including the zero sentinel. Envelope validation checks
the map before the import handler runs or allocates clocks.

The executor owns the whole map before resolving card timestamps. Missing or
zero `created_at` values use bindings keyed by card ID. Missing or zero
`updated_at` values use the resolved creation time. Supplied nonzero timestamps
remain exact. Original envelopes retain the caller's values, while generated
clocks are recorded separately and reused if replay changes row order.

Shared rows are deleted in reverse dependency order and inserted in bounded
batches with business triggers active. The helper preserves IDs, local rows and
recovery authority. It runs no inventory repair and never performs filesystem
work. A caught validation or SQL error still fails the owning root and rolls back
earlier writes and captured history. Use exact restoration for recorded row
images, which must preserve historical zero timestamps without import defaults.

## Root boundary and failure handling

`packages/core/src/actions/execution.ts` runs a selected registry inside one adapter
write transaction. It checks the root contract against the schema before entering
handlers. The selected version applies to every descendant. Recording and intent
replay use the same registered intent handler with different binding providers.
File recovery remains a separate registry operation. The
[composition API](action-composition.md) uses this scope to record direct child
IDs and enforce callback and reader access.

Before copying the root input, the boundary reads and retains the registry's
contract version, schema check, eligibility check and recording and replay
methods. It validates that retained version and the required callable methods.
Calls keep the original registry as their receiver. Input preparation, capture
hooks and handlers cannot replace those methods for the root or its descendants.
The schema predicate runs once, and compatibility errors use that same result.
Malformed fields and getter failures reject before writes or provider ownership.

The selected registry checks syncable eligibility before the root opens its
transaction. Child dispatch checks eligibility before allocating a child ID,
creating a frame or calling persistence hooks. Unknown and local-only kinds
fail in recording and replay, including calls from named handlers and generic
compositions. Catching a child rejection leaves the root's failure latch set,
so earlier application writes and history still roll back. The registry's
`assertSyncable` check uses its copied definitions without preparing input or
invoking replay or file recovery handlers.

Before entering a handler, the scope enables and verifies `foreign_keys` and
`recursive_triggers` on its transaction connection. The host must enable foreign
keys before opening the transaction because SQLite cannot change that flag within
one. The scope checks both flags again after the completion hook. A failed check
rolls back application data and completed history. New roots repeat the setup so
connections recycled by the driver retain recursive trigger behavior.

A root owns a failure latch outside SQLite. The first child dispatch, validation,
service or SQL failure is retained even when a handler catches it. SQL savepoint
rollback cannot clear the latch. Later child calls fail with the same cause, and
the adapter transaction rolls back before the group rejects. Each new root gets
a fresh scope.

A handler must finish its outstanding children, service operations and SQL before
it returns. Otherwise the scope fails the root and waits for that work to settle
before rollback. Ignored child and service failures are observed by the scope.
Callbacks are never retried automatically.

Native and Node WASM regression tests cover registry replacement during input
copying, root entry and parent execution in recording and replay savepoints.
They also check single field reads, method receivers, compatibility reports and
reuse of unused providers after preparation failures. These cases are required
in the browser capture gate. The
[managed host](action-workspace-enrollment.md#capture-node-resource-services)
connects these execution scopes to production capture.

## Handler ownership

Each handler receives its own guarded transaction handle and child dispatcher.
Children run sequentially. A suspended parent cannot dispatch another child,
allocate values or execute SQL while its child owns the frame. Queries built
before the child started are checked again when executed. Child entry is also
refused while parent SQL remains outstanding.

Child admission reserves the parent's frame before copying input, reading the
child path or calling the ID source. Reentrant child dispatch, guarded SQL and
scoped allocations fail during admission. A caught failure still rolls back the
root before a child handler or completion hook can run.

The guarded handle supports query builders, relational reads and
transaction-bound resource services. It hides raw transaction internals and
nested transaction callbacks. Handles retained after their frame closes cannot
execute SQL. Trusted persistence hooks receive the raw transaction for log and
context updates. The completion hook receives all execution records and generated
bindings before commit, so persistence can remain atomic with application data.
A completion-hook failure rolls back the entire group.

The [capture integration suite](../packages/kozane/src/db/api/action-capture-integration.test.ts)
uses these hooks to persist parent and child attribution, finalized invocation
inputs and bindings on all application tables. It verifies the full projection
before commit and tests rollback of data and history together. It uses
[canonical history](action-history-storage.md) and persistent enrollment guards.

`actions/service-frame.ts` connects every core service function ending in `InTx`
to its active execution frame. The bridge catches validation failures before SQL
and tracks the Promise returned to the caller. Ordinary transactions without an
execution frame retain their existing behavior on unenrolled adapters. Enrolled
services and shared record writers require their owning captured handler,
including operations that return without changing rows. See
[record admission](action-workspace-enrollment.md#guard-shared-record-writers).

Stacking, squash, layer and partition removal, board scope removal and namespace
administration now expose service and record variants that reuse the caller's
transaction. Their service wrappers share the current failure latch. The ordinary
service entry points open one adapter transaction and call those same variants.

## Guard ORM writes

`actions/write-policy.ts` checks inserts and updates constructed through guarded
handles, including builders returned by `with`. Inserts require explicit primary
keys and values for columns with runtime defaults. Every row in a batch is checked
before query construction can invoke a generator. Generated fields cannot use SQL
expressions. Card insert timestamps must be valid Dates whose stored seconds are
nonzero. Row accessors are refused, and Dates are copied before the query retains
them.

ORM updates cannot assign primary-key columns, including composite keys and table
aliases. Insert-select and conflict clauses are refused. Tables with ORM update
generators cannot be updated through guarded handles because this Drizzle version
evaluates those generators even when an explicit value is supplied. Remove those
generators and supply values through action bindings before using such tables.

Violations latch a root failure before the unsupported SQL runs. Ordinary
transactions retain their existing defaults, generators and conflict behavior.
These checks supplement the persistent SQL guards required before activation.
Raw SQL and trusted persistence hooks remain internal interfaces. Persistent
capture guards enforce primary-key and write-mode rules on enrolled workspaces.

## Invocations and allocations

The original root envelope and each execution's child envelope are copied and
frozen. Handlers receive private input copies for validation and normalization.
Execution records include parent IDs, the contract version, handler-entry ordinals
and the bindings used by that handler. Children with no row changes still get
execution records.

Standalone execution retains its database before preparing the root invocation.
The invocation reference and input are read once, and metadata is retained before
copying the input. Dynamic getters cannot mix envelope sources or redirect the
transaction during preparation. A getter failure rejects before entry hooks or
provider ownership, so the unused provider remains available for a corrected
attempt.

Child IDs use handler-defined stable keys and the full invocation hierarchy.
Each hierarchy level is encoded separately so a multipart key cannot collide
with a deeper tree. Entity IDs and clock paths are scoped to their handler.
Duplicate child paths or allocated action IDs fail the root.

Replay may reorder or skip existing bindings but cannot allocate a new value.
The full original binding map remains available. Replayed child arguments and
entry order belong to the new execution records. Earlier returned records and
the root invocation remain unchanged.

Action kinds, root IDs and allocated entity and child IDs use the same identity
rules as recovery. Values must be nonblank, well-formed Unicode strings of at
most 1,000 UTF-16 code units and contain no NUL characters. Accepted values retain
their exact spelling, including surrounding spaces. Invalid roots fail before
the transaction opens. Invalid recorded allocations fail before they enter the
binding map, and their errors remain latched if a handler catches them. Replay
refuses invalid ID bindings when its provider is created. Registry construction
also refuses invalid action kinds.

Binding providers read their initial mode once and retain it with copied
allocation callbacks. Invalid modes are refused before source fields are read.
Recording requires callable ID and clock sources, which are checked at
construction without invoking them.

Changing the caller's options after creation cannot switch replay into recording or
replace the sources used for recorded IDs and clock readings. Replay also copies
its original binding map. An unbound replay allocation fails the root even when
the handler catches the error after earlier writes.

While an allocation source runs, its path cannot be resolved again through any
allocation role. Reentrant calls fail before invoking another source or retaining
a value, so recording cannot return two values for one path. The pending path is
released even if the source throws. Sources may resolve other paths, and existing
bindings remain available. A reentrant error through the handler's provider
latches root failure even when the handler catches it.

Scoped entity and clock allocations recheck frame ownership after their source
returns. A source that starts a child cannot return an allocation to the
suspended parent. Allocations through the provider at other paths remain
available.

Each root attempt requires a fresh binding provider. The scope claims it after
contract, identity and eligibility checks pass, before opening the root boundary.
Reusing it for another root fails before handlers or persistence hooks, including
concurrent attempts and reuse after rollback or a failed commit. Preflight
rejection leaves an unused provider available. To retry, construct a new provider.
For replay, pass the original immutable binding map to the new provider so it
retains the recorded values without calling allocation sources. A rejected reuse
does not change earlier returned records.

Replay binding maps and entries require plain objects with enumerable data
fields. Entries contain exactly `type` and `value`. Arrays, inherited fields,
hidden fields, symbols and accessors are refused without invoking getters or
serialization hooks. Null-prototype objects and property-like paths remain
supported. Allocation paths must be nonempty strings.

Each provider uses recovery's limits of 100,000 nodes and 8,388,608 UTF-16 string
units. The map counts as one node, and each entry adds its object and two scalar
nodes. String units include paths, field names, roles and string values. Recording
refuses overflow before retaining a value and checks known costs before calling
allocation sources. Existing bindings remain available when the budget is full.
Failed allocations leave the provider's earlier map intact. A caught limit error
still rolls back the action's earlier writes and history.

`actions/allocations.ts` connects guarded handles to their handler's binding
provider. Covered record helpers supply IDs and card timestamps explicitly before
SQL execution. Handles outside an action retain their existing defaults. A closed
handle keeps its allocation binding so later calls fail ownership checks before
they can fall back to a new ID or clock reading.

The following allocation keys are scoped by the selected contract, handler and
invocation hierarchy.

| Write                                                                                        | Key passed to the handler's provider                                 |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| One namespace, partition, layer, scope, scope area, warp, inventory, glue, card or taskspace | `["entity", table]`                                                  |
| Cards supplied as a batch                                                                    | `["entity", "card", "batch", inputIndex]`                            |
| One card's creation time                                                                     | `["clock", "card", "create"]`                                        |
| A batch's shared creation time                                                               | `["clock", "card", "batch"]`                                         |
| A card's text update                                                                         | `["clock", "card", "update", cardId]`                                |
| A squash inventory                                                                           | `["entity", "inventory", "squash", sourceCardId]`                    |
| A squash piece                                                                               | `["entity", "card", "squash", sourceCardId, segmentIndex]`           |
| A squash's shared creation time                                                              | `["clock", "card", "squash", sourceCardId]`                          |
| One taskspace's shared creation time                                                         | `["clock", "taskspace", "create"]`                                   |
| A taskspace label request                                                                    | `["clock", "taskspace", "update", taskspaceId]`                      |
| Taskspace reattachment with an explicit ID                                                   | `["clock", "taskspace", "reattach", taskspaceId]`                    |
| An imported card with a missing or zero creation time                                        | `["system.import", "card", cardId, "created_at"]`                    |
| A missing destination partition or layer in contract 8                                       | `["entity", table, "move", targetNamespaceId, JSON.stringify(name)]` |

Namespace-move keys in version 8 stay the same when replay finds some destination
names already present. Reuse those rows and retain the original bindings for the
remaining names. Names include historical whitespace and empty strings, encoded
as JSON. Creation order follows card IDs rather than database read order.
Unrecorded names or destinations refuse allocation and roll back the full move.
No move allocates a clock.

Contracts 1–7 retain `["entity", table]` for a single missing name and
`["entity", table, "move", JSON.stringify(name)]` for multiple missing names.
Their replay can refuse when a changed set of matching names requires a different
path. Select the recorded contract for old history instead of interpreting it
with version 8.

Keys are encoded as JSON tuples. Batch indexes identify the original supplied
input before chunking and database reads. Use stable child action paths for
multiple independent creates of the same table within one named handler.
Creation reads the clock once for both timestamp columns, and once per batch.
Text updates bind a clock even when the existing text matches, so replay can use
that binding if the current row differs. The SQL comparison still preserves the
old timestamp for unchanged text. Geometry-only updates allocate no clock.
Squash segment indexes identify the text's segment roles for the selected source
card. Replay may skip existing segment bindings but cannot add a segment or
substitute a different source without a matching recorded binding.

The binding audit covers every generated shared ID and clock in the
[write inventory](action-stamping-write-inventory.md#allocations-clocks-and-conflict-modes).
Namespace defaults use separate table roles. Batch and squash indexes identify
original input or source segment roles. Taskspace reattachment retains its
caller-supplied identity. Composition children use explicit paths and retain
their generated IDs when query results reorder or replay skips a branch.
Local file-operation IDs, image names and recovery receipt clocks belong to host
bookkeeping rather than shared intent replay. The
[production routing audit](action-stamping-production-routing.md) accounts for
shared writer admission. Migration 0046 replaces the SQL timestamp fallback with admission
validation without changing these binding paths.

Bound card times must be nonzero and fit a JavaScript Date. New card inserts in
record mode require explicit nonzero integer seconds for both timestamp columns.
Migration 0046 replaces 0019's wall-clock trigger with validation under the same
name. It leaves existing timestamps unchanged. Trusted restore and migrate modes
preserve exact historical timestamps, including zero and signed 64-bit values.
Invalid times and unbound allocations latch
the root failure even when a direct record caller catches the error. Valid
historical timestamps before the Unix epoch remain supported.

The [timestamp migration checks](../packages/kozane/src/db/api/card-timestamp-migration.test.ts)
verify raw SQL refusal, populated upgrades, migration rollback, exact shared
installation and restoration cleanup on each adapter. The fixed capture gates
require this suite, with browser runtime verification in CI. Import normalization
remains in the binding resolver and does not run during exact restoration.

Taskspace record creation binds one ID and one timestamp for both creation columns.
Label requests bind a clock even when the name is unchanged. Their SQL comparison
preserves the old timestamp until the stored label changes, including during
intent replay. Taskspaces have no SQL timestamp sentinel, so a representable
recorded Unix epoch is valid.

`records.taskspace.addTaskspaceInTx` accepts identity placement and a label without
a local path. `updateTaskspaceNameInTx` changes only the label and its timestamp.
`updateTaskspaceLocationInTx` changes only path and observation fields without
allocating a shared clock. `deleteTaskspaceInTx` reuses the owning transaction.
These APIs and the legacy record wrappers share the action failure latch, including
pre-SQL validation failures. The legacy combined update still changes its requested
fields in one statement, and path-only calls preserve both shared timestamps.

Migration 0020 moves paths, path kinds and observations into `taskspace_local`.
That table has no foreign key to shared taskspaces. Deletion and restoration
retain its rows, and ordinary readers hide attachments for absent identities.
`getAllTaskspaceLocalMetadata` includes retained rows for local recovery. Shared
capture and restoration exclude local metadata. Legacy combined writes now
commit shared and local changes in one adapter transaction. Explicit `InTx`
calls reuse their caller's handle, including on adapters that reuse a connection
object. Core supplies a distinct transaction handle for each write callback.

Host creation now records a local directory claim before disk work and confirms
the attachment in a second transaction. Migration 0021 keeps this journal outside
the shared projection, without foreign keys to shared identities. See
[local filesystem operation records](local-file-operations.md) for failure
boundaries, `doctor` inspection and local recovery exports. Migration 0022 journals
the five file mutation methods with affected paths and intended content hashes.
These local operations leave shared application rows unchanged and retain pending
evidence after statement and commit failures.
Version 1 no longer declares taskspace lifecycle kinds. Versions 2–8 provide
shared lifecycle routing. File operations remain local-only in every version. The
[filesystem inventory](action-filesystem-coverage.md) accounts for production
journals and image protection. Migration 0046 replaced migration 0019's timestamp
fallback, and [normal startup](action-workspace-enrollment.md#normal-application-startup)
enables mandatory guards before production writes.

## Record roots inside one transaction

Use `withActionRecordingTransaction` from `@kozane/core/actions` to record roots
and trusted host bookkeeping under one outer commit. The callback receives
`session.db` and `session.record`. Supply a fresh recording binding provider and
the registry, invocation, context factory and persistence hooks for each root.

```ts
const result = await withActionRecordingTransaction(db, async (session) => {
  await preflight(session.db);
  const first = await session.record(firstRootOptions);
  await session.record(secondRootOptions);
  return first.invocation.id;
});
```

Each awaited call uses an independent savepoint and fresh execution scope.
Replay providers are refused before handler entry. A failed root rolls its SQL
and publication records back before rejecting. A caller can handle that failure
and explicitly record a later root with fresh bindings. Caught child failures
still abort their whole root. No callback or root is retried automatically.

Successful roots and host bookkeeping commit when the outer callback finishes.
An uncaught callback failure or failed outer commit rolls them all back. Savepoint
creation, release or cleanup failures latch an outer failure even when caught.
`ActionRecordingCleanupError` preserves the root cause and cleanup failure with
code `action-recording-cleanup`.

Await roots sequentially and keep orchestration SQL outside active root calls.
Reentrant or overlapping admission fails the outer transaction. An outstanding
root is drained before rollback, and retained recording functions refuse calls
after the callback ends. Connection flags are verified before outer commit.

The transaction handle is trusted orchestration access for preflight and host-local
bookkeeping. Captured roots still need their canonical hooks and owning image
publication boundary. A recorded origin seen inside the callback remains subject
to the outer commit. Default capture, enrollment, durable reply storage and sync
policy remain separate work.

## Replay roots inside one transaction

`@kozane/core/actions` provides the opt-in `withActionReplayTransaction` boundary.
Its callback receives a trusted transaction handle and a `replay` function. Pass
the selected registry, root invocation, recorded binding provider, context factory
and persistence hooks to `replay`. Each call uses a root savepoint and a fresh
execution scope. Recording bindings are refused.

Root admission reserves the session before reading caller-supplied options or
copying invocation input. Each option is retained once, so execution uses the
same binding provider checked at admission. Reentrant roots fail the outer
transaction even when their errors are caught. The session checks this failure
before opening a savepoint and again after its creation, before any handler runs.
Ordinary preflight errors release admission so a corrected root can still run.

Await roots sequentially. A failed root drains its outstanding work, rolls back
data and history, releases its savepoint and then rejects. The caller can handle
the error and run a later root with a fresh failure latch. A caught child failure
still aborts its entire root, even after a handler rolls back its own SQL savepoint.
Successful roots and orchestration bookkeeping commit together when the callback
finishes. An uncaught error or failed outer commit rolls them all back.

Savepoint creation, release or cleanup failures latch an outer transaction failure.
`ActionReplayCleanupError` retains the root cause and cleanup failure. Catching a
boundary failure cannot permit commit or another root.
Overlapping roots also fail the outer transaction. If the callback returns with
an outstanding root, the boundary waits for it before rolling back. Retained
replay functions refuse calls after the callback ends. Connection settings are
verified again before outer commit.

The callback's transaction handle is trusted orchestration access for installing
shared rows and updating reconciliation state between roots. Handlers receive
guarded handles from their execution scope. Keep orchestration SQL outside active
root calls. Failure classification, rejection receipts and hub or spoke policy
remain separate work. This helper never retries callbacks or records outcomes.

## Verify the scope

The shared regression fixture uses real transaction tables on libsql and SQLite
WASM. It tests caught errors, savepoint rollback, pending work, parent ownership,
relational reads, resource services, changed replay branches and marker cleanup.
Replay tests also cover root isolation, fresh scopes, composition descendants,
cleanup failure, overlapping roots, unfinished work and outer commit failure.
Allocation tests call real record and service writes on both adapters. They cover
stable IDs, creation and edit clocks, changed child order, SQL chunking, changed
replay branches, retained handles and ordinary defaults outside action scopes.
Composite service tests cover enclosing rollback, caught failures, namespace
defaults and squash replay, including late SQL failures and changed segment counts.
The service registry fixture records and replays every database kind on both
adapters. It checks namespace ownership, local-only refusal, host limits,
composition rollback and unchanged original envelopes.
Repair tests cover explicit targets, changed replay results, no-op execution
records, half placements, late failures and savepoint isolation.
Write-policy tests cover default refusal, conflict modes, primary keys, aliases,
batch validation and copied timestamps. Registry tests also refuse unscoped,
mismatched and retained execution contexts.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-execution.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-execution.test.ts
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-replay.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-replay.test.ts
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-allocations.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-allocations.test.ts
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-composite-services.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-composite-services.test.ts
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-service-registry.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-service-registry.test.ts
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-repair.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-repair.test.ts
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-write-policy.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-write-policy.test.ts
```

The [production host](action-workspace-enrollment.md) supplies persistent history
hooks, scoped handlers and bound service values. Native, Node WASM and browser
capture and restoration checks run in CI. Connecting replay transactions to the
network protocol remains in the [later sync checklist](action-sync-tasks.md).

Version 7 adds exact-name taskspace creation with explicit nullable scope selection.
See [CLI taskspace creation with exact names](action-composition.md#cli-taskspace-creation-with-exact-names)
for bindings, local claim publication and shared replay.
