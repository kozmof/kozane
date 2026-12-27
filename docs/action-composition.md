# Action composition

Managed CLI and HTTP writes require enrollment and host capture. Service and CLI
preparation accept no recording arguments. The host supplies capture hooks and
owns local completion. Portable integrations use the explicit
`@kozane/core/actions` boundary with trusted capture and recovery.

The composition API records a callback's direct action calls and replays the
recorded list. CLI workspace commands automatically capture prepared roots after
[explicit enrollment](action-workspace-enrollment.md#capture-cli-action-roots).
Programmatic compositions still require supplied capture hooks. The removed
`composeWrite` alias is covered by the [write boundary migration guide](core-write-boundaries.md).
Image maintenance uses explicit local transactions. The
[production routing audit](action-stamping-production-routing.md) accounts for
application callers and their captured boundaries.

## Record a composition

`packages/core/src/actions/composition.ts` provides `composeActions` and a
version 1 registry factory with the built-in `system.compose` handler. Supply
registered resource handlers, a fresh recording binding provider, registered
read helpers and the adapter database.

The [service registry](action-execution-scopes.md#dispatch-real-service-actions)
installs the core database handlers together with the composition interpreter.
It requires explicit host recovery handlers for every local-only kind.

The callback receives `read` and `dispatch`. `read` calls a registered helper
with copied JSON-compatible input. A helper receives query builders and relational
reads without raw SQL or mutation methods. `dispatch` takes a stable path, a
syncable action kind and its complete invocation envelope. Await dispatches
sequentially. Returned values and reader results can resolve arguments for later
calls in the same transaction.

Input copying, path iteration and reader preparation reserve the callback facade
until preparation finishes. Reentrant reads or dispatches fail before a reader
or child handler runs. Catching those errors still rolls back earlier children
and history. Independent readers may finish concurrently after preparation, while
the execution scope continues to check SQL and child ownership.

Direct transaction, raw SQL and record access through the callback facade is
refused. Attempted access latches a root failure even when the callback catches
it. Reader validation errors, child errors and outstanding work use the same
[execution-scope failure latch](action-execution-scopes.md). A later failure rolls
back earlier child writes.

Local-only action kinds are excluded from the typed dispatcher and rejected at
runtime. Their recovery handlers are never invoked by composition. Registered
read helpers remain trusted application code. Shared-table read footprints and
production reader registration must be settled before sync activation.

Reader descriptors are copied once, then their preparation and read functions
are validated on that copy. Recording uses the frozen result without rereading
the caller's descriptor. Missing copied functions are refused before the root
starts, so neither the callback nor child writes run. Replay continues to use
the recorded children without invoking recording-time readers.

For shared taskspace lifecycle children, use `composeActionsV2` from
`actions/composition-v2.ts` with `createServiceActionRegistryV2`. This pair uses
contract 2 and supports schemas 20–40. Creation, label changes and removal affect
shared rows only. The five taskspace file methods remain excluded. Version 1
continues to exclude all taskspace lifecycle and file methods. Each wrapper
refuses the other contract's registry before running its callback.
The registry is retained once and checked inside the shared recording boundary.
A changing caller getter cannot substitute a different registry after that check.
See the [version 2 services](action-execution-scopes.md#replay-shared-taskspace-actions-with-version-2).

Use `composeActionsV3` with `createServiceActionRegistryV3` to include
`system.import` children. Contract 3 inherits version 2 database intents and adds
the complete shared import envelope. Imports, edits, shared taskspace lifecycle
operations and explicit repair share the same action transaction. Nested
serialized compositions use the same contract. See
[shared imports](action-execution-scopes.md#import-shared-rows-inside-an-action).

## Freeze the root invocation

The committed root input contains only direct children in invocation order.
Each child includes its action ID, stable path, kind and original envelope.

```json
{
  "args": {},
  "body": {
    "children": [
      {
        "id": "child-action-id",
        "path": ["edit", "card-id"],
        "kind": "cards.update",
        "input": {
          "args": { "namespaceId": "namespace-id", "cardId": "card-id" },
          "body": { "content": "Edited text" }
        }
      }
    ]
  }
}
```

The initial root entry is provisional while the recording callback runs. The
completion hook receives the finalized root invocation and its root execution
record before the adapter commits. Persist those values together with all child
executions, bindings and effects. A completion-hook or commit failure must publish
no group. The helper returns the finalized result only after successful commit.

Input snapshots are copied before dispatch and frozen at completion. Changing a
caller's input while a child is pending cannot change its recorded invocation.
All children use the root registry's contract version.

## Replay the frozen list

`replayComposition` accepts the matching root invocation and recorded binding map.
It supports all three registry versions without rerunning a callback.
It supplies no callback or recording-time reader functions. The registered handler
interprets the list sequentially and checks each bound child ID before entering
that child's handler. New allocations remain forbidden during replay.

Replay retains its selected session or database and checks the kind on its copied
envelope. It owns and freezes input before preparing the recorded bindings.
Caller getters cannot switch to a different root kind or destination, and binding
preparation cannot change the children that will execute. Preparation errors
reject the returned Promise.

Named child handlers own their descendants. Their execution records are retained
for audit, and are not flattened into additional root-list calls. Nested serialized
compositions follow the same rule. A malformed envelope, duplicate ID or path,
local-only child or child-ID mismatch aborts the entire group.

Supply `db` to replay in a standalone adapter transaction. Within
`withActionReplayTransaction`, supply its `session` instead. The composition and
its descendants then share one root savepoint with a fresh execution scope.
A failed descendant rolls back the composition before replay rejects. Later
roots can proceed after the caller handles the error. The outer transaction
commits all successful roots and orchestration bookkeeping together. See
[replay transaction boundaries](action-execution-scopes.md#replay-roots-inside-one-transaction).

Intent replay assumes that the caller has installed the intended starting state.
It does not undo an origin's existing materialized rows. Authoritative and rebase
history selection, baseline restoration and production reconciliation remain
separate integration work.

## Shared service preparation

`db/service-actions.ts` exposes `prepareHostedServiceAction` for resource
adapters. It owns the action kind, input, context and local callbacks before
yielding. The returned operation resolves the connection's host when it runs,
so a host installed after preparation can own the action. An unbound connection
refuses execution before shared writes or local callbacks. The helper accepts
no recording argument and has no uncaptured execution fallback.

The host supplies capture entry, leave and completion hooks. Each root uses a
fresh UUIDv7 ID. The handler supplies entity IDs and clocks through fresh
bindings. Shared resource actions select contract 3, exact taskspace creation
selects contract 7 and card namespace moves select contract 8. Trusted
`beforeLocal` and `completeLocal` callbacks run in the owning transaction through
the host. Their errors and capture-hook errors retain their identity after
adapter normalization. Handler name conflicts retain the existing domain error
and cannot replace hook failures.

The layer action suite checks preparation directly across contracts 3, 7 and 8.
It verifies refusal without a host, host installation after preparation, owned
inputs and callbacks, ignored removed recording options, durable capture and
rollback of shared rows, local SQL and history after completion refusal.
Existing layer checks cover replay, domain conflicts, capture-hook errors and
SQL, publication and commit refusal. Native checks cover managed service
families, local completion, image manifests, host clock ordering, server cached
connections, late host installation and enrollment refusal. Portable integrations
use the explicit `@kozane/core/actions` boundary.

## HTTP layer writes

The layer HTTP endpoints use `services/layers.ts` and
`db/layer-actions.ts` to prepare one version 3 root per request. Shared preparation
in `db/service-actions.ts` serves the HTTP resource adapters.
Creation, rename, removal and reordering dispatch their existing `layers.*` kinds with
the original body and full route IDs. Preparation owns database routing,
context and input arrays. Helpers and services require a bound action host and
accept no recording argument. Service results remain the HTTP replies.

Creation binds its layer ID and appends above the namespace's current maximum
position. Rename preserves trimming and duplicate-name errors. Removal refuses
the default layer and moves cards to the current default layer with the existing
stacking reply. Reordering requires every namespace layer exactly once. These
operations allocate no clocks. Existing card timestamps, local attachments and
other shared state retain their values. Repeating a rename or a contiguous
ordering retains one execution and the existing SQL update effects even when
the final rows do not change.

The application boundary restores duplicate-name wording after rollback only
when the layer handler failed with a matching unique constraint. Capture-hook
failures retain their original identity through adapter normalization. A failed
rollback retains its unavailable-connection error. SQL, capture and commit failures
roll back shared changes and publication together. Portable allocation failure
checks use `@kozane/core/actions` with trusted capture. Each retry requires fresh
bindings.

Native and Node WASM tests cover all four operations, shared replay, no-change
history, exact timestamps, local authorities, owned preparation and failure
rollback. The portable suite is required in browser CI. Separate endpoint tests
exercise captured requests and the existing response and error contracts.
Portable and HTTP fixtures use production enrollment, durable capture and
materialization verification. Request body fields cannot supply recording hooks.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## HTTP partition writes

The partition HTTP endpoints use `services/partitions.ts` and
`db/partition-actions.ts` to prepare one version 3 `partitions.create`,
`partitions.rename` or `partitions.remove` root per request. They share the
owned preparation and error handling used by layer actions. The original body
and full route IDs remain in the invocation. Service results remain the HTTP
replies. Helpers and services require a bound action host and accept no recording
argument. Portable integrations supply trusted capture through
`@kozane/core/actions`.

Creation binds one UUIDv7 partition ID, preserving
creation-based ordering and palette assignment. Rename retains name trimming,
limits, duplicate-name wording and namespace checks. Removal refuses the default
partition and moves its cards to the namespace's current default in the same
transaction. Only the affected cards' partition IDs change. Their layers,
stacking, positions, inventory slots, glue, scope memberships, taskspace links
and exact historical timestamps remain intact.

Replay uses the recorded full target IDs and creation bindings. Removal still
uses the destination's current default, as the existing contract specifies.
Shared replay leaves local attachments and observations untouched. These
operations allocate no clocks. A repeated rename retains one execution and
the existing no-change SQL update effect.

Native and Node WASM tests cover all three operations, replay after default
changes, exact rows, local authorities, owned inputs, missing-host refusals,
getter reads and rollback after SQL, card reassignment, publication,
commit or allocation failures. Failures preserve earlier state and permit fresh
retries. Allocation failure checks use the explicit portable action API.
Portable and HTTP fixtures use production enrollment, durable capture and
materialization verification. Separate endpoint tests verify captured requests
and existing replies and errors. Native-host checks verify captured partition
writes and card reassignment with retained image manifests. The portable suite is
required in browser CI. The schema and contracts remain unchanged. Managed
enrolled workspaces use [production capture](action-stamping-production-routing.md).

## HTTP warp writes

The warp HTTP endpoints use `services/warps.ts` and `db/warp-actions.ts` to
prepare one version 3 `warps.create`, `warps.update` or `warps.remove` root per
request. They share input and context preparation with layer and partition
actions. Helpers and services require a bound action host and accept no recording
argument. The original body and full route IDs remain in the
invocation. Creation and position updates return the whole stored warp row.
Removal retains its existing reply and namespace checks.

Creation binds one UUIDv7 warp ID to preserve creation ordering and marker
numbering. These operations allocate no clocks. Position
validation, configured canvas limits and whole-pixel rounding remain in the
existing shared service. Preparation snapshots the request's service context
before entry. Version 3 replay applies the destination's service context to the
original coordinates, so different canvas limits can produce different stored
positions. The recorded invocation remains unchanged.

Only the selected warp rows change. Shared historical timestamps, card state,
taskspace attachments and other local authorities retain their values. A repeated
position update retains one execution and the existing no-change SQL update
effect. Capture-hook errors keep their identity through adapter normalization.
Warp failures do not use the duplicate-name wording reserved for layers and
partitions.

Native and Node WASM tests cover all three operations, full-ID replay, context
ownership, changed destination limits, exact retained rows, local metadata,
getter reads, no-change updates and SQL, publication, commit and allocation
rollback with fresh attempts. Allocation failure checks use the explicit portable
action API. Portable and HTTP fixtures use production enrollment, durable capture
and materialization verification. Native-host checks verify original coordinates,
configured limits and retained effect-set manifests. Separate endpoint tests
cover captured requests, configured limits, replies and HTTP errors. The portable
suite is required in browser CI. Request bodies do not select recording hooks.
Schema and contracts remain unchanged. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md). Portable integrations
supply trusted capture through `@kozane/core/actions`.

## HTTP inventory writes

The inventory HTTP endpoints use `services/inventories.ts` and
`db/inventory-actions.ts` to prepare one version 3 root per request. They dispatch
the existing `inventories.create`, `inventories.update`, `inventories.remove`,
`inventories.stow` and `inventories.take` kinds through shared service preparation.
The original body, nested card arrays and full route IDs remain in the invocation.
Preparation owns those inputs, database routing and context. Helpers and services
require a bound action host and accept no recording argument. Service results
remain the HTTP replies.

Creation binds one UUIDv7 inventory ID and retains creation-based ordering.
Names keep their existing trimming and length checks.
Empty and duplicate inventory names remain valid. Creation and updates return
the whole stored inventory row. Position changes keep configured canvas limits
and whole-pixel rounding. Version 3 replay applies the destination service context
to original coordinates without rewriting the invocation.

Stowing preserves caller order, explicit and automatic slot planning, displaced
card placements, slot limits and glue cleanup. Taking cards clears both storage
fields and applies supplied clamped positions or keeps previous canvas positions.
Removal releases held cards in the same transaction and retains their canvas
coordinates. The existing placement, cleared-card, released-card and take replies
remain intact. These operations allocate no clocks. Card timestamps, other retained
fields, scope memberships, taskspace attachments and local authorities keep their
exact values.

A same-slot stow still records one execution with no row effects. Repeated name
or position updates retain their existing no-change SQL effects. SQL, storage,
publication, commit and allocation failures roll back rows and history together.
Fresh retries require new bindings. Capture-hook errors retain their identity
through adapter normalization. Inventory failures do not use duplicate-name
wording reserved for layers and partitions.

Native and Node WASM tests cover all five operations, full-ID replay, destination
context, owned nested inputs and hooks, getter reads, exact historical rows,
local metadata, no-change history and rollback with fresh attempts. Allocation
failure checks use the explicit portable action API. Portable and HTTP fixtures
use production enrollment, durable capture and materialization verification.
Native-host checks cover all five roots, card storage and release, clamping,
retained timestamps and effect-set manifests. Separate endpoint tests verify
captured requests, replies and HTTP errors. The portable suite is required in
browser CI. Request bodies do not select recording hooks. Schema and contracts
remain unchanged. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md). Portable integrations
supply trusted capture through `@kozane/core/actions`. Standalone inventory repair
remains for CL-03.

## HTTP glue writes

The glue HTTP endpoints use `services/glues.ts` and `db/glue-actions.ts` to
prepare one version 3 `glues.create` or `glues.remove` root per request. They
share input and context preparation with the other resource adapters. Helpers and
services require a bound action host and accept no recording argument. The
invocation retains the namespace route ID and original card array
in caller order. Service results remain the HTTP replies.

Creation binds one new glue ID and groups exactly the selected cards. It removes
their earlier memberships, dissolves groups left with fewer than two members and
reports cleared leftovers. Groups with at least two surviving members retain
their existing identity. Grouping a whole existing selection still creates a
new bound identity. Creation retains the stored-card refusal, and both methods
retain namespace, minimum selection, uniqueness and batch-limit checks.

Removal returns selected and cleared leftover card IDs. A selected card with no
group still records one execution without row effects. Removing a stored
ungrouped card leaves its inventory and slot intact. Card widths, positions,
stacking, exact historical timestamps, scope memberships, taskspace links and
local authorities retain their values. These operations allocate no clocks.
Ordinary roots and new groups use UUIDv7 IDs.

Native and Node WASM tests cover explicit selections, group replacement and
survival, orphan cleanup, full-ID replay, owned arrays and context, getter reads,
exact rows and local metadata, no-effect history and SQL, publication, commit
and allocation rollback with fresh attempts. Allocation failures after earlier
group removals restore the original memberships through the explicit portable
action API. Portable and HTTP fixtures use production enrollment, durable capture
and materialization verification. Native-host checks cover replacement, orphan
cleanup, retained card rows and recorded removal without row effects. Separate
endpoint tests verify captured requests, cleared-card replies and HTTP
compatibility. The portable suite is required in browser CI. Request bodies do
not select recording hooks. Schema and contracts remain unchanged. Managed
enrolled workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.

## HTTP scope writes

The scope HTTP endpoints use `services/scopes.ts` and `db/scope-actions.ts` to
prepare one version 3 root for creation, rename, board removal, membership
changes or area changes. The shared service boundary owns original bodies,
card arrays, rectangles, full route IDs and context. These helpers and services
require a bound action host and accept no recording argument. Service results
remain the HTTP replies.

Creation remains workspace-wide and works without namespaces. Its invocation
uses an explicit empty `namespaceId` routing argument, as the existing version 3
handler ignores that argument. Rename also remains global and does not require
the routing namespace to exist. Both retain trimmed names and exact duplicate-name
errors. Creation binds the scope ID, and area creation binds the area ID.
These operations allocate no clocks.

Board removal clears only the scope's card memberships and areas in the selected
namespace. It keeps the scope while any card, area or taskspace still references
it, including unplaced taskspaces. It deletes an otherwise unused scope.
Membership changes preserve namespace checks, stored-card eligibility, selection
order, uniqueness and batch limits. Adding existing members or removing absent
members retains an execution without row effects.

Area updates and removal require matching namespace, scope and area IDs.
Creation and updates retain configured canvas limits, minimum sizes and integer
rounding. Replay uses the destination context's limits with the original
rectangle. Repeated rename and area updates retain existing SQL effects even
when their final rows do not change. Card fields, exact historical timestamps,
unrelated scopes and areas, and local authorities retain their values.

Native and Node WASM tests cover every operation, global creation without
namespaces, retained references, full-ID replay, owned inputs, limits and hooks,
getter reads, no-op history and SQL, publication, commit and allocation rollback
with fresh attempts. Allocation failure checks use the explicit portable action
API. Portable and HTTP fixtures use production enrollment, durable capture and
materialization verification. Native-host checks verify all eight operations,
global creation before namespaces exist, unchanged rectangle input and retained
manifests. Separate endpoint tests verify captured requests, area replies and
HTTP compatibility. The portable suite is required in browser CI. Request bodies
do not select recording hooks. Schema and contracts remain unchanged. Managed
enrolled workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.

## Namespace administration services

The outer rename, removal and default-selection methods in
`services/namespaces.ts` use prepared version 3 roots through
`db/namespace-actions.ts`. Preparation owns full namespace IDs, original input
and context. The methods require a bound action host and accept no recording
argument. These operations allocate no entity IDs or clocks. Read methods and
transaction-bound variants retain their existing interfaces.

Renaming keeps trimming, name limits, duplicate names and the complete reply.
Default selection retains the requested full ID and records repeated selections.
Removal retains namespace cascades, orphan glue cleanup, global scopes,
unplaced taskspaces and local attachments. Removing the current default chooses
the oldest surviving ID. Removing another namespace preserves the current
default, and removing the final namespace leaves none. Other shared timestamps
and local authorities retain their exact values. Shared replay uses current
destination rows while retaining the recorded invocation.

The portable namespace suite covers all three outer methods, exact retained
rows, full-ID replay after reversed reads, owned requests, unchanged values,
missing targets and SQL, capture-hook, publication and commit rollback
with fresh attempts on native and Node WASM. It remains required in browser CI.
The fixtures use production enrollment, capture and materialization verification.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md). The CLI namespace deletion
workflow continues to own its separate image callbacks and post-commit cleanup.

## HTTP namespace creation

The namespace creation endpoint uses `services/namespaces.ts` and
`db/namespace-actions.ts` to prepare one version 3 `namespaces.create` root.
Preparation owns the original body, database and context. Execution requires a
bound action host and uses its capture hooks. The helper and service accept no
recording argument. Its invocation uses empty routing arguments. The complete
service result remains the HTTP reply.

Creation binds three distinct entity IDs for the namespace, default partition
and default layer. All three rows commit with capture publication in the same
transaction. The service trims and validates the name, permits duplicate
namespace names and leaves the existing default namespace selected. Even the
first created namespace has `isDefault: false`. Its initial partition and layer
use their existing default names and flags. Creation allocates no clocks and
preserves unrelated shared rows, exact historical timestamps and local authorities.

Native and Node WASM tests cover populated workspaces and workspaces without
namespaces, original input ownership, getter reads, bound-ID replay, absent replay
bindings, identity collisions and SQL failure at each insert. Allocation,
publication and commit failures restore earlier inserts and local work.
Fresh attempts use new binding providers. Capture-hook errors retain their
identity. Namespace identity conflicts do not receive duplicate-name wording.
Native endpoint tests separately verify captured requests, all three IDs,
complete replies, duplicate names, invalid input and ordinary requests.

Portable and HTTP fixtures use production enrollment and durable capture. The
portable suite is required in browser CI. Schema and contracts remain unchanged.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.
Namespace listing and lookup remain reads.

## HTTP card positions, assignments and stacking

The card position, layer, partition and stacking endpoints use
`services/cards.ts` and `db/card-placement-actions.ts` to prepare version 3
`cards.updatePositions`, `cards.setLayer`, `cards.setPartition` and
`cards.setStacking` roots. Each request records its full namespace ID and
original body. The shared service boundary owns nested position rows, card
arrays and context before execution. The helper and services require a bound
action host and accept no recording argument. Service results remain the HTTP
replies.

Positions retain canvas clamping and integer rounding, including return
positions for stored cards. Replay uses the destination context's limits with
the original coordinates. Layer assignment moves arriving cards above the
destination's current stack in relative stacking and ID order. Cards already on
that layer keep their values. Partition assignment changes only the partition
ID. Front and back operations handle each layer separately and preserve relative
order. Repeating a selection already at the requested edge does not drift.
Layer and stacking replies retain the assigned stacking values.

These operations allocate no entity IDs or clocks. Storage slots, glue groups, scope
memberships, taskspace links, content, pinned widths, exact historical timestamps
and local authorities retain their values. Already assigned layers and selections
at a stack edge retain one execution without row effects. Repeated position and
partition assignments retain the existing SQL effects even when rows do not
change. Namespace, target, unique selection, batch-limit and direction checks
remain in the service handlers.

Native and Node WASM tests verify exact rows, full-ID replay, destination limits
and stacks, owned arrays, nested inputs and context, capture errors and getter reads. They
cover no-op history, SQL refusal, later-batch rollback, capture publication and
commit failure with fresh attempts. Separate endpoint tests verify
captured requests, stored positions, stacking replies and HTTP compatibility.
Portable and HTTP fixtures use production enrollment, durable capture and
materialization verification. Native-host checks verify all four placement roots,
original requests, clamped coordinates and unchanged timestamps. The portable
suite is required in browser CI. Request bodies do not select recording hooks.
Schema and contracts remain unchanged. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md). Portable integrations
supply trusted capture through `@kozane/core/actions`.

## HTTP card namespace moves

The card namespace move endpoint uses `services/cards.ts` and
`db/card-placement-actions.ts` to prepare one version 8 `cards.move` root.
It retains the full source namespace ID, destination ID and original card array.
The shared service boundary owns routing, input and context before execution.
The helper and service require a bound action host and accept no recording
argument. The existing `{ok: true}` result remains the HTTP reply.

The move matches destination partitions and layers by their exact source names.
Missing names create bound identities, including blank and padded historical
names. Bindings include the destination namespace and exact name for both single
and multiple missing names. Creation follows card-ID order. Replay can reuse
newly matching names and keep the remaining recorded identities. It recomputes
the destination's current stack bounds. An unrecorded name or destination refuses
allocation and rolls back the full move. Earlier contracts keep their original
[binding paths](action-execution-scopes.md#invocations-and-allocations).

Cards leave their inventories at their retained canvas positions. Selected cards
leave glue groups, groups with at least two surviving members retain their
identity, and orphan memberships are removed. Taskspace links placed outside
the destination are cleared. Unplaced and destination taskspace links remain. Scope memberships,
pinned widths, content, exact historical timestamps, unrelated shared rows and
local authorities retain their values. The move allocates no clocks.

Native and Node WASM tests cover exact name remapping, matching targets, legacy
and multiple-name bindings, full-ID replay after reversed reads, current stacks,
owned inputs and context, capture errors, getter reads and validation. SQL refusals during remapping,
ungluing and storage release restore earlier changes. Allocation, publication,
commit and later-batch failures roll back with fresh attempts. Native
endpoint tests separately verify actual captured requests, bound IDs, matching
targets, replies and HTTP compatibility. The portable suite is required in browser
CI. Request bodies do not select recording hooks. Schema and contracts remain
unchanged. Portable and HTTP fixtures use production enrollment, durable capture
and materialization verification. Custom allocation failure checks use the explicit
portable action API. Native-host checks verify remapped entity bindings, original
selection order, retained coordinates and unchanged timestamps. Managed enrolled
workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.

## HTTP card creation

The card creation endpoint uses `services/cards.ts` and
`db/card-creation-actions.ts` to prepare one version 3 `cards.create` root.
Preparation owns the namespace ID, original body, context and local completion
callback. The helper and service require a bound action host and accept no
recording argument. Creation binds the card ID and one
nonzero clock for both shared timestamps. Existing complete card, inventory and
placement replies remain the HTTP result.

The shared handler retains content normalization and limits, configured position
clamping and rounding, explicit or default layers, current stacking, scope
membership and automatic storage planning. Existing historical rows, timestamps
and unrelated local authorities keep their exact values.

The Node adapter runs upload-pin completion after shared creation succeeds and
before capture publication. Installed pins with current card references complete
inside the same transaction. Their original creation and installation timestamps
remain opaque. Other pins and local authorities retain their values. Upload
completion keeps its existing local clock and consumes no action bindings.
The callback remains outside serialized input. Shared replay creates the card
without running destination upload completion. Replay retains the recorded card
ID and clock while using destination limits and current stacking.

The shared preparation helper accepts an optional trusted local completion
callback. It validates and retains that callback once, runs it before the capture
completion hook and preserves callback errors through adapter normalization.
SQL, local work, capture publication and commit failures roll back shared rows,
pins and history together. Failed attempts require fresh bindings.

Native and Node WASM tests cover exact replies and retained rows, scopes, storage,
clamping, bound replay, local completion ordering, opaque pin timestamps, owned
inputs and callbacks, getter reads and invalid clocks. Native endpoint tests
separately verify captured requests, automatic storage, real pin completion and
HTTP compatibility. Existing resource, creation and upload completion suites
remain required. The portable suite is required in browser CI. Request bodies
do not select recording hooks, local callbacks or clocks. Schema and contracts
remain unchanged. Portable and HTTP creation fixtures use production enrollment,
durable capture and materialization verification. Custom allocation and clock
failure checks use the explicit portable action API. Native-host checks verify
retained image manifests, upload completion and refusal when installed bytes
change. Local storage and deletion fixtures seed cards in an explicit owning
transaction through the existing `createInTx` boundary, which remains for CL-03.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.

## HTTP card deletions

The single-card and batch DELETE endpoints use prepared version 3
`cards.removeOne` and `cards.remove` roots through `services/cards.ts`
and `db/card-deletion-actions.ts`. Preparation owns the full routing IDs,
original input, context and optional host callbacks. The helper and services
require a bound action host and accept no recording argument. Deletions
allocate no entity IDs or clocks. Replies, namespace validation, card removal,
scope membership cleanup and orphan glue cleanup retain their existing behavior.
Surviving cards keep their exact timestamps, and taskspace records and local
attachments remain available.

An owned entry callback captures image references before the shared handler under
the same writer lock. Local completion queues cleanup requests inside the owning
transaction. File cleanup runs only after commit. Failed
transactions can leave harmless retry requests whose workers recheck references,
upload pins and retained history before removing bytes. Shared replay never runs
these host callbacks or queues image cleanup.

Portable native and Node WASM tests cover retained rows, local authorities,
full-ID replay, owned inputs and callbacks, validation and rollback after SQL,
entry, completion, publication and commit failures. Host tests cover
shared image references, retained history, cleanup retries and replay without file
work. Portable, HTTP and image-deletion fixtures use production enrollment,
durable capture and materialization verification. Image fixtures supply their
catalog and physical reader through baseline preparation and activation. Those
baselines retain image protection after the final live reference is deleted.
Native-host checks verify single and batch roots, queue-publication rollback and
retained effect-set manifests. Local storage tests still cover physical cleanup
without retained history through the existing `removeInTx` boundary until CL-03.
Endpoint tests verify both recorded roots and HTTP replies. The portable suite is
required in browser CI.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.

## HTTP card updates

The card update endpoint uses `services/cards.ts` and
`db/card-update-actions.ts` to prepare one version 3 `cards.update` root.
Preparation owns the full namespace and card IDs, original body, context and local
completion callback. The helper and service require a bound action host and accept
no recording argument. The complete content, stacking, inventory and placement
reply remains the HTTP result.

Text requests bind one nonzero clock. Only changed normalized text replaces
`updated_at`. Repeating the same text keeps the stored timestamp and still
records its request clock and existing SQL effects. Field-only edits bind no
clock and preserve both shared timestamps exactly. Updates allocate no entity
IDs. An already assigned layer can retain one execution without row effects.

Position edits keep configured clamping and integer rounding. Width validation
and clearing with null remain unchanged. Layer edits restack against current
destination rows, and explicit stacking values override that restack in both
stored rows and replies. Partition and layer ownership checks stay inside the
transaction. Scope memberships, glue, taskspace links and unrelated fields retain
their values. Longer stored text retains inventory refitting and reports actual
placements while preserving neighboring card timestamps.

The owned host callback completes linked installed upload pins after shared
changes and before capture publication in the same transaction. Original upload
timestamps remain opaque, and other local authorities retain their values.
Shared replay leaves destination upload bookkeeping untouched. It uses recorded
text clocks, current destination stacks and the executing context's limits.

Native and Node WASM tests cover exact retained rows, complete replies, text and
field clocks, no-change effects, no-effect layer history, storage refits, replay,
owned inputs and callbacks, getter reads and validation. SQL refusals after an
earlier restack or text update roll back partial work. Clock, local completion,
publication and commit failures permit fresh attempts after rollback.
Native endpoint tests separately verify captured requests, field edits, refit
replies, real upload-pin completion and HTTP compatibility. The portable suite is
required in browser CI. Request bodies do not select recording hooks, local
callbacks or clocks. Schema and contracts remain unchanged. Portable and HTTP
update fixtures use production enrollment, durable capture and materialization
verification. Custom clock failure checks use the explicit portable action API.
Native-host checks verify pending upload completion, retained image manifests,
field-only no-effect roots and rollback after changed-byte refusal. Local upload
storage tests use the existing `updateInTx` boundary in an explicit owning fixture
transaction until CL-03 removes that boundary. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md). Portable integrations
supply trusted capture through `@kozane/core/actions`.

## HTTP card splitting

The card `squash` endpoint uses `services/cards.ts` and
`db/card-squash-actions.ts` to prepare one version 3 `cards.squash` root.
Preparation owns the namespace ID, original body and context. The helper and
service require a bound action host and accept no recording argument. The
existing inventory, piece and stacking replies remain the HTTP result.

The root binds the new inventory ID, each piece ID and one creation clock.
Every piece uses that clock for both shared timestamps, including across insert
batches. Card clocks must be nonzero and representable as dates. Schema 46 refuses
zero on new record-mode inserts. Trusted exact restoration preserves historical
zeros without reading a clock.

Splitting keeps text order and inherits the source's partition, layer, taskspace,
pinned width and scope memberships. Pieces enter the new inventory unglued.
The source leaves its glue group and is deleted only after the pieces and their
memberships are inserted. Groups with at least two surviving members keep their
identity. Cards above the source on its layer are raised to make room. Retained
card timestamps, unrelated rows and local authorities keep their exact values.

Layout skips occupied canvas positions and keeps stored return positions from
blocking slots. It retains canvas clamping and current namespace inventory
numbering. Replay uses destination rows and limits with recorded identities and
timestamps. Missing or foreign sources, stored cards, indivisible text, excess
pieces and inventory capacity failures retain their service refusals.

Native and Node WASM tests cover complete replies, exact effects and retained
rows, inherited memberships, layout, inventory numbering, glue survival, bound
replay, owned inputs and context, getter reads and invalid clocks. SQL refusals at
stacking, inventory creation, piece insertion, scope insertion, ungluing and
source deletion roll back the whole root. Allocation, clock, later-batch,
publication and commit failures permit fresh attempts after rollback. Custom
allocation and clock failure checks use the explicit portable action API.
Portable and HTTP fixtures use production enrollment, durable capture and
materialization verification. Native-host checks verify one shared creation clock,
pinned width, inherited memberships and retained manifests. Endpoint tests verify
captured requests, generated IDs, complete replies and HTTP compatibility. The
portable suite is required in browser CI. Request bodies do not select recording
hooks or clocks. Schema and contracts remain unchanged. Managed enrolled workspaces
use [production capture](action-stamping-production-routing.md). Portable
integrations supply trusted capture through `@kozane/core/actions`.

## CLI taskspace creation with exact names

CLI taskspace creation now records one version 7 `taskspaces.createExact` root
through `db/taskspace-exact-creation-action.ts`. The envelope owns the selected
full namespace ID, exact name and explicit full scope ID or null. The handler
validates references and the existing name limit without trimming, binds one
identity and clock, and returns shared identity without a directory attachment.
It preserves scope-free creation and exact labels, including blank names and
path separators when the CLI selects a directory explicitly.

The preparation helper uses shared service preparation, requires a bound action
host and accepts no recording argument. Portable integrations supply trusted
capture through `@kozane/core/actions`.

Calls to the shared `claimRecordedTaskspace` API that omit creation options also
use this version 7 root. They record the supplied exact name, full namespace and
selected scope or null. The claim API has no raw shared insert or compensation
delete path. Its failure-record writer requires the identity to be absent.
Existing identities can be removed only through guarded version 3 compensation.
Already-removed identities retain local failure evidence without another root.

The host commits shared identity and verified pending claim intent before disk
work, using the existing claim workflow. Successful attachment confirmation stays
local. Failed claims use the guarded version 3 removal compensation action while
preserving concurrent edits, linked cards and partial files. Shared replay creates
only shared identity with recorded bindings and installs no destination attachment
or journal. Request bodies do not select handlers, clocks or filesystem policy.

Version 7 supports schemas 39–49, inherits the earlier intents and adds public
service and composition factories. Versions 1–6 retain their existing meanings and refuse
the new kind. Nested composition uses the root's version and binding provider.
Native and Node WASM tests cover exact scoped and scope-free names, epoch zero,
owned input, local authorities, shared replay, nested composition, validation and
rollback after SQL, bindings, host work, publication and failed commit. Native
and Node WASM fixtures use production enrollment, durable capture and shared
materialization verification. Native
claim and CLI tests cover real directories, captured intent before disk work,
compensation and retained command behavior. Native claim tests cover implicit and
explicit creation options, scoped and scope-free labels, and rollback of creation
or compensation publication without options. Packed public consumer checks exercise
types, libsql and WASM execution and replay. The portable suite is required in
browser CI. Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## HTTP taskspace creation and claim compensation

HTTP taskspace creation uses a prepared version 3 `taskspaces.create` root
through `db/managed-taskspace-creation-action.ts`. It records the full namespace
ID, original name field and selected full scope ID. Creation binds one taskspace
ID and one clock for both shared timestamps. The host owns request values before
its first asynchronous read. Other body fields retain their compatibility behavior.

The creation helper requires a bound action host and accepts no recording
argument. The host owns enrollment and capture. Portable integrations supply
trusted capture through `@kozane/core/actions`.

Local completion receives a detached copy of the shared result and commits the
pending directory-claim intent before capture publication. It verifies the shared
identity, complete intent and absence of an attachment after journal triggers.
Directory paths, claim policy and operation IDs stay outside the shared invocation.
Disk work starts only after this transaction commits. Successful directory claim
and local attachment confirmation retain their existing receipt and marker checks.

If directory claim fails, guarded compensation uses a separate version 3
`taskspaces.remove` root. It requires the original shared identity, pending
intent, no attachment and no linked cards before removal. Error evidence and
shared removal commit together before capture publication. When another operation
has already removed the identity or namespace, error recording stays local-only.
A disappearance before compensation entry rolls back that attempt and rechecks
absence before recording the error. Concurrent edits, linked cards and changed
evidence are preserved. Failed compensation retains the created identity and
pending evidence with the existing recovery response.

Failures during initial SQL, local intent, publication or commit leave no shared
identity or pending intent and touch no disk. Failed directory work retains any
partial files. Shared replay performs only the recorded creation or removal and
leaves destination journals, paths and attachments untouched. Managed creation
uses [production capture](action-stamping-production-routing.md) and refuses
unbound adapters before publishing identity or intent.

Native and Node WASM tests cover exact rows, local authorities, owned input and
callbacks, detached result dates, epoch-zero clocks, replay and rollback with fresh
attempts. The creation suite uses production enrollment, durable history and
materialization verification. Native HTTP tests capture creation and compensation,
check disk ordering and verify retained evidence after failed compensation.
Concurrent-edit claim checks record the intervening writes through capture while
preserving linked cards, changed labels and deleted identities or namespaces.
The portable suite keeps its existing path in all three adapter gates.
CLI scope-free and exact-name creation uses its
[version 7 boundary](#cli-taskspace-creation-with-exact-names). Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## Reviewed taskspace move recovery

Directory move recovery handles the CLI layout journal. It verifies the reviewed
receipt, shared snapshot, attachment and complete recorded path plan. Confirmation
updates the local path and journal together without changing shared labels or
timestamps. It never repeats directory work. Failed confirmation preserves the
pending record and moved bytes. Confirmed retries remain read-only.

CL-01 removed recovery for the former combined label-and-directory rename.
Unsupported combined rename intents are refused without changing their evidence
or files. Shared deletion uses [reviewed removal recovery](#reviewed-taskspace-removal-recovery).

## HTTP managed taskspace rename

The combined taskspace PATCH endpoint and its shared rename confirmation action
were removed in CL-01. Use the [label endpoint](#http-taskspace-labels) for shared
name changes. Directory movement uses the CLI layout journal through
`kozane doctor --fix`. File operations, managed deletion and their recovery
boundaries remain supported.

## Reviewed taskspace removal recovery

Applying reviewed recovery for a completed managed directory removal uses one
prepared version 3 `taskspaces.remove` root. The shared invocation contains only
full namespace and taskspace IDs. The journal, original snapshot, attachment and
disk evidence remain host-local. Recovery never repeats directory deletion.
The preparation helper requires a bound action host and accepts no recording
argument.

Read-only preflight checks the reviewed receipt and disk state before action
preparation. The owning writer transaction repeats those checks before the shared
handler. Local completion confirms the receipt, checks shared absence and cleared
card links, preserves the exact attachment and rechecks the disk outcome before
capture publication. Shared deletion and local confirmation commit together.
SQL, attachment, publication and commit failures preserve pending evidence and
permit a fresh attempt.

Preview and already-confirmed retries stay read-only and publish no new root.
When an identical confirmation commits between preflight and writer admission,
the attempt rolls back its own capture entry and returns the existing confirmation
without publishing twice. Changed reviewed evidence remains a refusal. Shared
replay performs only shared removal and leaves destination journals, attachments
and files untouched.

Native recovery tests use production enrollment and durable capture. They verify
captured success, read-only retries, exact retained rows and large local
observations, changed disk evidence, publication and commit
rollback, fresh attempts and concurrent confirmation. Existing portable managed
removal tests cover the shared action and callback boundary on native and Node
WASM and remain required in browser CI. Completed moves use
[reviewed move recovery](#reviewed-taskspace-move-recovery), while layout recovery
remains local-only. CLI creation uses its [version 7 boundary](#cli-taskspace-creation-with-exact-names).
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## HTTP managed taskspace deletion

Managed taskspace DELETE requests retain their directory journal. The host commits
a pending intent before removing the directory. After disk work, it uses
`db/managed-taskspace-removal-action.ts` to prepare one version 3
`taskspaces.remove` root with full namespace and taskspace IDs. The journal ID,
paths, directory identity and callbacks stay outside the shared invocation.
Removal allocates no entity IDs or shared clocks.

This helper requires a bound action host and accepts no recording argument.
Portable integrations supply trusted capture through `@kozane/core/actions`.

The journal confirmation runner checks pending evidence, the original shared
snapshot and the absent directory under the writer lock before the shared
handler deletes identity and clears card links. Local completion assembles the
existing reply, confirms the journal and rechecks the receipt, attachment and disk
outcome before capture publication. Shared deletion and journal confirmation
commit together. Retained attachment observations keep their exact SQL values and
storage classes.

A failed shared handler, local confirmation, publication or commit rolls back the
confirmation transaction. Completed disk work remains absent, and the earlier
shared record and pending journal remain available for reviewed recovery. The
existing HTTP recovery message is retained. Shared replay performs only the
recorded shared deletion without deleting files or confirming destination-local
journals.

Portable native and Node WASM tests verify callback ordering, complete capture,
owned routing and callbacks, exact retained rows, shared replay and rollback with
fresh attempts through production enrollment and capture. Native endpoint tests
capture success, publication failure and failed commit after real disk deletion
and verify read-only recovery inspection.
Existing journal, directory, recovery and layout suites cover retained host
behavior. The portable suite is required in browser CI. Removal confirmation also supports [reviewed recovery](#reviewed-taskspace-removal-recovery).
Label changes use the [label endpoint](#http-taskspace-labels).
CLI creation uses its [version 7 boundary](#cli-taskspace-creation-with-exact-names).
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## HTTP taskspace labels with retained directories

The compatibility PATCH endpoint and its kept-directory action were removed in
CL-01. All HTTP taskspace label changes use the explicit
[label endpoint](#http-taskspace-labels). It preserves the attachment, observations
and files. CLI layout changes manage directory placement separately.

## HTTP taskspace removal with retained directories

When the taskspace DELETE endpoint keeps a directory or finds it missing,
`taskspace-service/mutate.ts` prepares one version 3 `taskspaces.remove`
root through `db/taskspace-removal-action.ts`. The action records full namespace
and taskspace IDs. Its host-only expected target stays outside the invocation.
Removal allocates no IDs or clocks and keeps the existing `kept` or `missing`
directory reply.

This helper requires a bound capture host and accepts no recording argument.
The HTTP tests use production enrollment and durable capture for both directory
outcomes and for journaled deletion failures.

Before the handler runs, an owned callback checks the selected shared fields and
local path under the writer lock. A changed target refuses removal. Completion
requires the shared identity and card links to be gone and the retained local
attachment to match its original path, path kind and exact observation value and
storage class. Missing local metadata stays absent. Global scopes, unrelated
rows and local authorities retain their values. Shared replay deletes only shared
identity and leaves destination attachments untouched.

Native and Node WASM tests cover exact retained rows, opaque observations,
full-ID replay, unplaced targets, owned inputs and stale target refusal. Trigger
changes to attachments or resurrection of the shared record refuse publication.
SQL, publication and commit failures roll back the complete attempt and
permit a fresh retry. Native endpoint tests record both directory outcomes and
verify retained files. The portable suite is required in browser CI. Managed
directory deletion uses its [journaled confirmation action](#http-managed-taskspace-deletion).
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## Database-only taskspace services

The outer create, rename and remove methods in `services/taskspaces.ts` use
prepared version 3 roots through `db/taskspace-actions.ts`. Preparation owns
full routing IDs, original input and context. The connection's host owns capture
and the action prepares fresh bindings. These
methods return shared records or the existing removal reply. Local directory
attachments and filesystem work stay outside these actions.

All three methods require a bound action host and accept no recording argument.
Unbound adapters refuse these writes. Portable integrations use
`@kozane/core/actions` with their own trusted capture and recovery host.

Creation binds the taskspace ID and one clock for both timestamps. It retains
namespace and scope validation, trimmed names and the closed input envelope.
Renaming binds one clock and keeps the stored timestamp when normalized text is
unchanged. Removal allocates no clocks or IDs, clears linked card references and
preserves card timestamps. Unplaced taskspaces remain visible to existing
namespaces. Foreign taskspaces are refused. All three operations preserve local
attachments, including metadata for absent shared records, and other local
authorities. A recorded epoch-zero taskspace clock remains valid.

Native and Node WASM tests cover exact rows and replies, bindings, shared replay,
owned requests, validation, local authorities and rollback after SQL, capture-hook,
publication and commit failures with fresh attempts. The tests use production
enrollment, durable history and materialization verification. The portable suite
retains its path in the native, Node WASM and browser gates. The separate HTTP
label workflow retains its atomic local reply reader. Directory creation,
confirmation, compensation and recovery keep their existing host journals and
[production action attribution](action-stamping-production-routing.md).

## HTTP taskspace labels

The taskspace `/label` endpoint uses `db/taskspace-label-action.ts` to prepare
one version 3 `taskspaces.rename` root. It owns the database, namespace and
taskspace IDs, original label input, context and reply reader
before waiting in the existing taskspace queue. File operations continue to use
that queue, so a label change and an editor write retain their ordering.

Label helpers require a bound action host and accept no recording argument.
The host owns capture and enrollment. Portable integrations supply trusted hooks
through `@kozane/core/actions`.

The recorded envelope contains full routing IDs and the supplied name. The
existing shared service validates namespace visibility and trims the name. One
clock binding supplies the label timestamp without allocating entity or child
IDs. An unchanged normalized name retains its stored timestamp while recording
the clock. A recorded Unix epoch clock remains valid for taskspaces.

After the shared handler finishes, an owned host callback reads the existing
attachment reply in the same transaction before capture publication. It reads
identity, path and path kind without decoding local observations. Failed reply
reads, capture publication and commits roll back the label and captured history.
The HTTP reply retains its existing fields. Local paths, observations, markers
and file operations stay outside the recorded input. Shared replay updates the
label with its recorded clock and leaves destination attachments unchanged.

Native and Node WASM tests cover original inputs, visibility, normalization,
clock binding, no-op labels, exact local metadata and unrelated historical rows,
owned preparation and rollback with fresh attempts. They use production enrollment,
durable capture and materialization verification. The fixed gate retains this
suite on native, Node WASM and browser adapters. Native endpoint tests also cover
queued input ownership, unchanged marker and file bytes, concurrent editor writes
and failed reply reads with captured history. Managed workspaces use
[production capture](action-stamping-production-routing.md).

## CLI taskspace scan cleanup

`kozane taskspace scan --apply --cleanup` uses
`cli/lib/taskspace-prune-action.ts` to record one version 5 `taskspaces.prune`
root for each missing shared record. The host scanner makes the cleanup
decision. The recorded envelope contains only the full taskspace ID. Replay
uses that decision without reading paths, scanning directories or selecting a
default namespace.

Version 5 supports schema 39 and later supported schemas. Contracts 1–4 retain
their existing meanings and reject the new kind. The public action entry exposes
the version 5 service and composition factories and their types. The database
schema and dump format remain unchanged.

Pruning is workspace-wide, including unplaced taskspaces and workspaces with no
namespaces. The shared service removes the selected record and clears linked
cards through foreign keys without reading historical timestamps. Local
attachments, observations, files, scopes and other shared rows remain. An
already-absent taskspace succeeds and still records one execution. Pruning binds
no entity IDs, child IDs or clocks. The helper requires a bound action host and
accepts no recording argument. Managed workspaces require enrollment before
pruning. Both changed and no-op executions record durable UUIDv7 roots.

Each prune commits separately, preserving the scan's existing partial-progress
behavior. A later failure leaves earlier cleanup commits in place. SQL, history
publication, capture-hook and commit failures roll back the failed record and its
card-link changes together with local edits and history. Capture-hook errors
retain their identity after database error normalization.
Scan observations and directory creation retain their existing host workflows
and still need separate integration. Reattachment uses the boundary below.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover exact shared timestamps and local
authorities, no-op history, replay into independent enrolled destinations, owned
inputs and context, and rollback with fresh attempts. Contract and nested
composition checks use explicit portable action boundaries with production
capture. The portable suite is required in browser CI. Native-host checks verify
changed and no-op roots, retained local evidence and enrollment refusal.
CLI subprocess tests verify durable history,
unplaced cleanup without namespaces, retained directories and observations,
card-link cleanup, refusal under unregistered triggers and retry after schema
repair. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

## CLI taskspace scan reattachment

`kozane taskspace scan --apply --reattach` uses
`cli/lib/taskspace-reattach-action.ts` to record one version 6
`taskspaces.reattach` root for each discovered orphan. The host resolves marker
placement before entry. The closed envelope contains the full taskspace ID and
a body with the selected `namespaceId` and exact directory-derived `name`.
An explicit null namespace preserves an unplaced taskspace, even in a workspace
without namespaces. Names retain whitespace and may be empty.

The shared service inserts the supplied identity with no scope and binds one
creation clock for both timestamps. Epoch zero is valid. It allocates no entity
or child IDs. Existing identities fail rather than replace shared data. Replay
requires the recorded namespace when nonnull and does not choose a new default
when that namespace disappears. It recreates only shared identity and leaves
destination paths, observations and files untouched.

The CLI supplies an owned local completion callback to update the discovered
path and observation in the same transaction before capture publication. The
shared envelope contains no local path or observation. The helper requires a
bound action host and accepts no recording argument. Managed workspaces require
enrollment before reattachment or local completion. SQL, clock, local work,
history publication, capture-hook and commit failures roll back the identity,
local update and history together. Capture-hook errors retain their identity
after database error normalization. The scan reports a failed orphan and
continues with others. Successful reattachments commit separately. Marker
namespace rewrites still occur after commit, and a failed rewrite reports a
warning while retaining the saved record.

Version 6 supports schema 39 and later supported schemas and inherits the earlier
intents. Contracts 1–5 retain their existing meanings and reject reattachment.
The public action entry exposes version 6 service and composition factories and
their types.
The schema and dump format remain unchanged. CLI calls record durable UUIDv7
roots. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover exact identity, shared clocks,
owned inputs and callbacks, local authorities, replay and rollback with fresh
attempts. Clock-provider failures, epoch zero, contract checks and nested
compositions use explicit portable action boundaries with production capture.
The portable suite is required in browser CI. Packed consumers exercise both
public adapters. Native-host checks verify captured identity and clocks, local
completion exactly once, host and enrollment refusal, and atomic local rollback
with a successful retry. CLI subprocess tests cover durable history, unplaced
markers without namespaces, exact names, retained files, refusal under
unregistered triggers, continued scanning, namespace fallback and marker rewrites.

## Workspace namespace seeding

`kozane init` and temporary-memory startup use `cli/lib/namespace-seed-action.ts`
after migrations. One version 3 composition first checks that the namespace table
is empty, then records ordered `namespaces.create` and `namespaces.setDefault`
children. Creation binds the namespace, default partition and default layer IDs.
The default-selection child records the full new namespace ID. The composition
allocates two child IDs and no clocks.

The helper requires a bound action host and accepts no recording argument.
Managed workspaces require enrollment before seeding. Normal initialization and
temporary-memory startup establish enrollment before calling the helper.
Seeding commits the complete default structure and durable history together.
Child entry, allocation, SQL, capture-hook, publication and commit failures leave
no partial seed. Seeding refuses a populated namespace table before child entry
or changes to its default.
Shared replay uses the recorded children and bindings without rerunning the
recording-time admission reader. Local metadata stays outside shared replay.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover both fixed seed names, exact
structure and execution order, local authorities, replay into independent enrolled
destinations, input ownership, refusal, rollback and UUIDv7 identities. SQL fault
probes run at the selected child entry and verify the intended refusal.
Capture-hook errors retain their identity after database error normalization.
Allocation failures and retries use an explicit portable action boundary with
production capture. The portable suite is required in browser CI.

Native-host checks verify both seed names, recorded bindings, retained local
evidence and repeated-seed refusal. Startup tests exercise actual initialization
and inspect captured memory setup before server launch. They verify temporary
cleanup after setup interruption or seed failure and unchanged bytes in the
persistent database. Fresh-process checks cover initialization and the resulting
database status. Existing CLI output and temporary-database routing remain intact.
Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

## Shared CLI execution

`cli/lib/reference-action.ts` executes prepared CLI roots through
`runHostedCliAction`. It resolves the connection's host when execution starts
and refuses an unbound connection before invoking the action callback. Only
the runtime returned by preparation can execute. Copying that object does not
copy its private callback ownership. The host supplies capture hooks and owns
local completion and image upload completion. Capture errors retain their
identity after adapter normalization.

The old `runCliAction` entry point and its unbound execution fallback are removed.
Preparation for contracts 3, 4, 5, 6 and 8 accepts no recording argument. Contracts
3 and 6 take their optional trusted local completion callback as the second argument.
Fresh prepared roots retain UUIDv7 identities, fresh providers and owned context.
Prepared runtimes carry no capture hooks or fallback completion functions.
The legacy application JSON replacement helper is removed. Portable integrations
use `@kozane/core/actions` with trusted capture.

The reattachment suite checks shared execution across contracts 3, 4, 5, 6 and 8
with production enrollment, durable capture and materialization verification.
It covers unbound refusal, late host installation, copied-runtime refusal,
owned completion, rollback of local SQL after SQL-shaped completion errors and
replay without local callbacks. Conversion fixtures retain their format checks
outside managed application imports. Native checks cover mixed contract roots, upload
completion, rollback, enrollment refusal, managed imports and fresh-process
startup. The routing audit no longer accepts `runCliAction` as a captured boundary.

## CLI namespace creation and defaults

`kozane namespace create` and `namespace default` use
`cli/lib/namespace-action.ts`. Creation records one `namespaces.create` child
at `["create"]`. Its generated bindings retain the namespace, default partition
and default layer IDs together. The service validates and trims the stored
name. The CLI still prints the supplied name and allows duplicate namespace
names. Creation preserves the existing default and does not automatically set
a default when the workspace has no namespace.

Default selection resolves full or short IDs through the registered
`defaultNamespace` reader. One `namespaces.setDefault` child at `["default"]`
records the full ID. Replay retains that target after a rename or an ambiguous
printed prefix. Selecting the existing default still records the action while
retaining the final shared state.

Both operations require a bound action host before writes or reference resolution
and accept no recording argument. Managed workspaces require enrollment before
these writes. SQL, capture-hook, history publication and commit failures roll
back shared rows, local metadata and history. Capture-hook errors retain their
identity after database error normalization.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover all three creation IDs, namespace
validation, unchanged timestamps and local metadata, owned inputs and context,
and replay into independent enrolled destinations. SQL fault probes run at child
entry and verify the intended refusal, including failed partition and layer
insertion. Allocation failures use an explicit portable action boundary with
production capture. Fresh retries use fresh bindings. The fixed capture gate
requires the portable suite in browser CI.

Native-host checks verify original names, bound structure, repeated default
selection, durable roots, retained cards and local evidence, and enrollment
refusal. Fresh-process commands verify durable creation and default selection,
implicit card routing, duplicate names and validation messages. Managed enrolled
workspaces use [production capture](action-stamping-production-routing.md).

## CLI namespace deletion

`kozane namespace delete` uses `deleteNamespaceWithActions` in
`cli/lib/namespace-action.ts`. The registered namespace reader resolves full or
short IDs inside the write transaction. One version 3 `namespaces.remove` child
at `["delete"]` records the full namespace ID. Output uses the complete ID set
read before deletion. The action allocates a child ID without entity IDs or clocks.

The existing service cascades to the namespace's partitions, layers, cards,
inventories, warps, scope areas and linked taskspaces. Global scopes, unplaced
taskspaces and local attachments remain. Cross-namespace glue groups retain
surviving members and dissolve when fewer than two remain. Deleting a default
selects the lowest surviving namespace ID. Replay uses the current database for
that choice. Deleting the final namespace remains allowed.

Owned host callbacks from `prepareImageDeletion` capture image references across
all namespace partitions at child entry and queue removed references before
capture publication. Cleanup runs after commit and honors remaining card
references, upload pins and retained manifests. Failed capture or commit can
leave pending requests while database cascades roll back. Cleanup rechecks live
references before removing bytes. Local callbacks and filesystem paths stay
outside recorded inputs and shared replay.

The helper requires a bound action host before reference resolution or local
callbacks and accepts no recording argument. Managed workspaces require
enrollment before these writes. SQL, local work, capture hooks, publication and
commit failures roll back shared rows, local edits and history. Capture-hook
errors retain their identity after database error normalization.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover exact cascades, global scopes,
surviving glue, signed 64-bit timestamps, local tables and destination authorities,
changed names and ambiguous prefixes, replacement defaults and reversed reads.
The captured bulk case exceeds the per-card batch limit. Replay uses independent
enrolled destinations. Allocation failures use explicit portable action boundaries
with production capture. SQL fault probes verify the intended cascade or default
refusal, and fresh retries succeed. The portable suite is required in browser CI.

Filesystem fixtures use production baselines that retain referenced image bytes.
They cover images across partitions, foreign references, archived images,
protected bytes after the last live reference is removed, queue failures, memory
mode and replay with unchanged destination image bytes and requests. Native-host
checks verify retained image manifests, surviving cards, local attachments,
replacement defaults, local callbacks exactly once, and host and enrollment
refusal. Fresh-process commands cover image retention and deletion of the final
namespace while preserving global scopes. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

## CLI layer movement

`kozane layer move` now uses `cli/lib/layer-move-action.ts` to record a version 3
composition. Its registered `layerStep` reader selects namespace defaults and
layer names and IDs through the read handle. It preserves name, case-insensitive
name and short-ID resolution, with position and ID ordering for ties. The callback
dispatches one `layers.reorder` child at `["reorder"]` with the resolved namespace
and complete reordered ID list.

Replay uses that recorded child without resolving CLI references again. Renaming
the layer or changing the default namespace cannot redirect the recorded move.
Reader refusals allocate no child IDs. Failed SQL, capture completion or commit
rolls back the reorder and its history together.

The helper requires a bound action host and accepts no recording argument.
`runHostedCliAction` admits the root through the connection's host before any
reference reader runs. Command startup establishes enrollment before returning
a writable connection. Missing enrollment refuses the move before reference
resolution. The command preserves its existing output. Portable integrations
supply trusted capture through `@kozane/core/actions`.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

Portable tests use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover reference resolution, owned inputs,
getter reads, SQL-shaped capture errors, rollback and replay after names and
defaults change. Native-host checks verify resolved children, durable image
manifests and refusal before host or enrollment admission. A fresh-process CLI
check verifies captured layer movement through normal command startup. The fixed
adapter gate requires this suite, including browser execution in CI.

## CLI layer and partition lifecycle

`kozane layer add`, `layer rename`, `layer delete`, `partition add` and
`partition delete` use `cli/lib/structure-action.ts`. The registered
`structureTarget` reader selects the namespace and resolves existing targets.
Layer references retain exact-name priority, case-insensitive name matching and
short-ID lookup. Partition deletion retains short-ID lookup.

Creation dispatches `layers.create` or `partitions.create` at `["create"]` with
the trimmed name. Generated entity ID bindings retain the created identity for
replay. Layer rename dispatches `layers.rename` at `["rename"]`. Deletion
dispatches `layers.remove` or `partitions.remove` at `["delete"]`. Existing
targets are recorded as full IDs, so changed names, prefixes and namespace
defaults cannot redirect replay. Removal still moves cards to the namespace's
current default layer or partition using the service's existing stacking rules.

Blank and oversized names, duplicate-name errors, default deletion refusals and
CLI output retain their existing behavior. Duplicate-name wording is restored
after rollback without replacing capture-hook errors. The helper requires a bound
action host before reference resolution or writes and accepts no recording
argument. Managed workspaces require enrollment before these operations.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover generated identities, exact card
timestamps, local attachments, storage, glue, owned inputs, no-op rename and
replay into independent enrolled destinations. SQL probes run at child entry and
verify the intended refusal. SQL, history publication, capture-hook and commit
failures roll back shared rows, local metadata and history. SQL-shaped capture
failures at child entry and leave retain their identity through duplicate-name
translation. The fixed capture gate requires the portable suite in browser CI.

Native-host checks verify all five operations, recorded bindings and inputs,
card reassignment, retained storage and local evidence, and host and enrollment
refusal. Fresh-process checks cover creation, rename, deletion, name conflicts,
default-deletion safeguards and durable layer-deletion history. Managed enrolled
workspaces use [production capture](action-stamping-production-routing.md).

## CLI scope changes

`kozane scope add` uses `createScopeWithActions` in
`cli/lib/scope-action.ts`. It records one `scopes.create` child at `["create"]`
with the trimmed name and a generated scope ID binding. The existing envelope
keeps its unused `namespaceId` argument as `""`. Creation remains workspace-wide
and works without any namespace. Replay retains the recorded scope identity
after namespace defaults change and refuses conflicting names without reusing
another scope's ID.

Blank names, name limits, case-sensitive uniqueness and the duplicate-name
message retain their CLI behavior. Duplicate-name wording is restored after
rollback. Capture-hook failures keep their own errors, including conflicts and
SQL uniqueness failures. Native and Node WASM tests cover owned inputs, capture
failures, host admission, exact shared timestamps, retained local
metadata and SQL, allocation, capture and commit rollback with fresh
retries. The existing portable scope suite is required in browser CI.

`kozane scope delete`, `scope add-cards` and `scope remove-cards` use
`cli/lib/scope-action.ts`. Its registered reader resolves workspace scope and
card references and selects the namespace for membership changes. The callback
dispatches `scopes.removeWorkspace` at `["delete"]` or a membership child at
`["members"]`. Each child records full IDs so replay keeps its original targets
after short references become ambiguous or the default namespace changes.

Membership changes retain the existing namespace checks and CLI errors. Scope
deletion removes memberships and frames across namespaces and unscopes attached
taskspaces. Local attachment evidence remains unchanged. SQL, capture completion
and commit failures roll back shared rows and captured history together.
Successful no-op membership changes still record their child execution.
Capture validation errors at entry, child exit and completion retain their
identity instead of becoming membership errors.

Scope helpers and CLI layer movement use the host-required execution boundary in
`cli/lib/reference-action.ts`. The scope helpers accept no recording argument.
Missing hosts or enrollment refuse writes before shared work or reference reads.
Portable fixtures use production enrollment, durable capture and materialization
verification. Replay uses a separate enrolled destination. Custom allocation
failure checks use the explicit portable composition API. Native-host checks
cover scope creation, membership changes, workspace deletion and enrollment
refusal. The fresh-process command check also covers scope creation. Managed
enrolled workspaces use [production capture](action-stamping-production-routing.md).
Portable integrations supply trusted capture through `@kozane/core/actions`.
The fixed capture gate requires the portable scope suite in browser CI.

## CLI warp and inventory creation

`kozane warp add` and `inventory add` use `cli/lib/resource-create-action.ts`.
Their registered reader resolves the namespace from its full or short ID, the
default or the only namespace. The callback records `warps.create` or
`inventories.create` at `["create"]` with the full namespace ID. Services retain
position clamping and inventory name normalization and limits. CLI output uses
the created row and keeps the existing listing order.

The entity ID is stored in the group's generated bindings. Replay recreates
that ID in an enrolled destination without repeating namespace selection or
allocating a new ID. Failed allocation, SQL, capture completion or
commit rolls back created rows and history. Fresh recording bindings support
retries after rollback. Local metadata and unrelated shared rows stay unchanged.

Default bindings in `cli/lib/reference-action.ts` now use UUIDv7 for root, child
and entity IDs. Kozane pins the same `uuid` version as core so action creation
retains the ID order used by warp numbering and inventory listings. Both creation
helpers require a bound action host and accept no recording argument. Missing
hosts or enrollment refuse before namespace reads. Portable integrations supply
trusted capture through `@kozane/core/actions`.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover creation, replay, rollback, owned
inputs and context, capture errors and ordering alongside record writes under a
fixed clock. Allocation failures and interleaved record writes use explicit
portable action boundaries. Native-host checks verify original coordinates,
clamped replies, entity and child bindings, local metadata and enrollment refusal.
The fresh-process command check covers both creation commands. The fixed capture
gate requires this portable suite in browser CI. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

## CLI warp and inventory changes

`kozane warp delete` uses `cli/lib/warp-delete-action.ts` to resolve the selected
namespace and warp through a registered reader. It records a `warps.remove`
child at `["delete"]`. Warp IDs retain their existing ordering for CLI output.

`kozane inventory rename` and `inventory delete` use
`cli/lib/inventory-action.ts`. Their reader resolves the selected namespace and
inventory before dispatching `inventories.update` at `["rename"]` or
`inventories.remove` at `["delete"]`. Renaming preserves trimming, blank names
and name limits. Deletion returns the released card IDs for CLI output and
clears their storage assignments without changing canvas positions or timestamps.

These children record full namespace and entity IDs. Replay uses the recorded
targets after short references become ambiguous or the default namespace changes.
SQL, history publication, capture completion and commit failures roll back shared
rows and history together. Local metadata stays unchanged.

The helpers share `cli/lib/reference-action.ts` setup with layer and scope
commands. They require a bound action host before resolving references and accept
no recording argument. Managed workspaces require enrollment before these writes.
Capture-hook errors retain their identity after database error normalization.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover validation order, owned inputs,
rollback and replay into an independent enrolled destination. Native-host checks
verify card release, preserved positions and timestamps, unrelated inventories,
local metadata and enrollment refusal. Fresh-process checks cover all three CLI
commands. The fixed capture gate requires the portable suite in browser CI.
Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

## CLI inventory transfers

`kozane inventory put` and `inventory take` use
`cli/lib/inventory-transfer-action.ts`. A registered reader resolves card
references against workspace-wide IDs and selects the first requested card's
namespace. Put resolves the destination inventory within that namespace through
a second registered reader. The service checks ownership of the complete batch.

Put records `inventories.stow` at `["stow"]` with full card and inventory IDs and
the optional slot. It returns actual placements, including displaced cards, and
retains glue cleanup in the same child. Take records `inventories.take` at
`["take"]` with full card IDs. Explicit coordinates are rounded and clamped to
the workspace bounds before recording. Without coordinates, cards retain their
previous canvas positions. Transfers preserve both shared card timestamps.

The helper requires a bound action host before resolving references and accepts
no recording argument. Managed workspaces require enrollment before these writes.
Replay uses the recorded IDs without repeating CLI reference lookup. The helper
copies card arrays, options and context before entering the root.
Malformed card arrays, unresolved IDs and invalid coordinate combinations refuse
without child allocation. Service refusals retain the existing CLI messages
after rollback.
SQL, history publication, capture completion and commit failures leave shared
rows, local metadata and captured history unchanged. Capture-hook errors retain
their identity after database error normalization and are not translated into
service refusals.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover these paths, no-op storage and
replay into an independent enrolled destination with ambiguous references and
changed defaults. Native-host checks verify slot displacement, glue cleanup,
stored and explicit positions, retained timestamps, local metadata and enrollment
refusal. Fresh-process checks cover put and both forms of take. The fixed capture
gate includes this portable suite in browser CI.
Managed enrolled workspaces use [production capture](action-stamping-production-routing.md).

## CLI JSON import

The live JSON importer prepares one version 3 `system.import` root before opening
the destination. It validates supported dump versions, required timestamp columns,
references and captured path permissions. The recorded envelope contains the
complete shared table map. Local rows and unrelated dump fields stay outside that
envelope. Card creation timestamps of zero use bindings keyed by card ID. A zero
update timestamp follows creation, while supplied nonzero times stay unchanged.

The shared handler replaces the 12 shared tables. On explicitly enrolled managed
workspaces, the [native import boundary](action-workspace-enrollment.md#capture-json-imports)
preserves destination-local rows and stages incoming image requirements before
replacement. The CLI records import and inventory repair as ordered composition
children. Shared replacement, repair, history, upload completion and image handoff
commit together. Failed execution retains the earlier staging owner for inspection.

Application imports require the managed boundary. An unstamped managed destination
is enrolled before importing. Incoming local rows are ignored, and destination
installation authority is never transported by JSON. Shared replay uses recorded
bindings and preserves destination-local rows. The legacy local replacement helper
and its recording argument are removed.

The CLI retains backups, counts, path permission checks and limit warnings.
Enrolled imports report preserved local tables and ignored incoming counts.

The portable import suite uses production enrollment, durable capture and
materialization verification. It verifies owned shared input and path permissions,
preserved local rows, shared-only replay, empty and repeated imports, and ignored
large local batches. SQL, clock, capture-hook, publication and commit refusals
roll back shared replacement and history. Clock refusal uses an explicit portable
action boundary. Validation and SQL-shaped capture errors retain their identity.

Conversion-only test setup invokes the public core import action and loads parsed
local fixture rows in the same fixture transaction. It refuses managed file
connections and enrolled databases.
Existing JSON tests cover supported dump versions, all portable local catalogs,
destination authorities and one commit revision through that setup. This fixture
code stays under `test-utils`. Native tests exercise the managed importer and CLI,
including image staging and handoff, local preservation, ignored removed recording
fields, atomic repair, rollback and enrollment. The routing audit has no exception
for an application legacy replacement path. The portable import suite keeps its
adapter configuration and path.

## CLI inventory repair

`kozane inventory repair` uses `cli/lib/inventory-repair-action.ts` to record one
version 3 `system.repair` root. Its envelope is
`{args: {}, body: {target: "inventories"}}`. The request remains workspace-wide
and uses the existing repair service. It clears legacy half placements, moves
overlapping cards and removes stored cards from glue groups while preserving
card timestamps and local metadata.

The helper requires a bound action host and accepts no recording argument.
Managed workspaces require enrollment before repair. The UUIDv7 root allocates
no entity IDs, child IDs or clock bindings. A no-op still records a durable root
with the same request and an empty generated map. Replay runs the explicit
repair against current rows, so it may repair a different set or find nothing
to change.

Managed CLI imports record repair as the second child of their captured
composition, so failure rolls back the import as well.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover global repair, no-op execution,
reversed-read replay, exact signed 64-bit timestamps, retained local authorities
and owned routing and context. The legacy half-placement fixture injects malformed
pairs at root entry after enrolling a valid baseline. SQL, publication,
capture-hook and commit failures roll back shared rows, local metadata and history.
Capture-hook errors retain their identity after database error normalization.
The portable suite is required in browser CI.

Native-host checks cover missing-image rollback, successful retries, retained
image protection and preserved timestamps and local metadata. Fresh-process
checks cover dirty and no-op repair output and their durable roots.
[Managed Node routing](action-workspace-enrollment.md#capture-cli-action-roots)
publishes durable history and retained image protection after enrollment. The
separate application repair runner is removed. Portable hosts use
[public recording sessions](action-execution-scopes.md#run-standalone-inventory-repair-through-capture)
with trusted capture and image publication.

## CLI card creation

`kozane card add` uses `cli/lib/card-create-action.ts` for its database step.
The helper requires a bound action host before reference reads or local
completion and accepts no recording argument.
The registered `creationTargets` reader resolves the namespace, partition,
layer and optional workspace scope inside the root transaction. It reuses the
CLI reference helpers through a select-only capability. Defaults, exact layer
names, case-insensitive layer names, short IDs and lookup-error order retain
their existing behavior.

One `cards.create` child at `["create"]` records full target IDs, raw content
and the requested coordinates. The service still validates and trims content,
clamps positions and places the card above its destination layer's existing
cards. Optional scope membership commits with the card. Generated bindings
retain the new card ID and one clock value shared by `created_at` and
`updated_at`. Replay bypasses reference lookup and reuses those allocations
after defaults, layer names and printed prefixes change.

The portable creation suite uses production enrollment, durable capture and
materialization verification. Native and Node WASM checks cover exact timestamps
on existing cards, retained storage, glue and local metadata, global scopes and
owned inputs. Replay uses an independent enrolled destination after defaults,
layer names and prefixes change. Capture validation and SQL-shaped errors retain
their identity at child entry, child leave and root completion. SQL,
scope-membership, publication and commit refusals roll back shared rows and
history. SQL probes run at child entry so they reach the intended write. Failed
ID or clock allocation, including timestamp zero, uses the explicit portable
action boundary with production capture and leaves no partial card. Fresh
retries use fresh bindings. The suite keeps its path in all three adapter gates.

Live card creation and text edits complete referenced local image uploads through
the bound host in the same transaction before capture publication. An additional
trusted `completeLocal` callback is owned before entry and stays outside the
serialized child and replay. SQL, local completion, publication and commit
failures roll back card changes and upload completion together. Upload SQL probes
run inside local completion. Other local timestamps and unrelated upload pins
remain unchanged. Replay leaves destination upload bookkeeping untouched.

Raw databases and unenrolled workspaces refuse creation before reference reads
or local completion. Native checks verify resolved targets, generated identities
and clocks, durable history and retained local evidence. Fresh-process commands
cover content limits, normalization, coordinates and image upload completion.
Image commands retain their upload and cleanup workflows around the database
step. Creation history retains image bytes after a later deletion through
[production capture](action-stamping-production-routing.md).

## CLI batch card creation

`kozane card squash` uses `cli/lib/card-batch-action.ts` and the shared creation
reference reader. Sentence splitting, custom patterns and standard input stay
in the command adapter. The helper requires a bound action host before reference
reads and accepts no recording argument. One `cards.createBatch` child at `["create"]` records
the parsed fragments, full namespace, partition, layer and optional scope IDs,
and requested coordinates.

This intent starts with contract version 4. The public `@kozane/core/actions`
entry exposes `createServiceActionRegistryV4`, `composeActionsV4` and their input,
composition and recovery-handler types. Supply the same five explicit local
file recovery handlers as version 3. Version 4 initially supports schema 39.
Contracts 1, 2 and 3 retain their existing declarations and reject batch creation.
The database schema and export format do not change.

The handler calls the existing batch service once. It validates and trims every
fragment before creating the next `Squash N` inventory in the resolved namespace.
Placement uses the current namespace's occupied canvas positions, destination
layer stacking and inventory slot rules. Generated bindings retain the inventory
ID, each card ID in input order and one timestamp shared by every card, including
batches spanning multiple SQL inserts. Scope memberships commit in the same
transaction. Replay uses the recorded targets and allocations while deriving
names and layout from the replay database.

The portable batch suite uses production enrollment, durable capture and
materialization verification. It covers complete shared-state replay under
reversed reads, changed defaults and layer names, exact existing timestamps,
retained local metadata, owned inputs, 300-card insert chunks and nested
composition. Replay uses independent enrolled destinations and their own local
baselines. Invalid fragments, inventory overflow, SQL, scope-membership,
publication and commit refusals roll back the whole batch. SQL probes run at
child entry so they reach the intended inserts. Allocation and clock refusal
checks use the explicit portable action boundary with production capture.
Capture validation and SQL-shaped errors retain their identity at child entry,
child leave and root completion. Contract and registry selection checks retain
the existing version and schema gates.

The host completes referenced image uploads before capture publication.
Publication and commit refusals roll back the batch, upload bookkeeping and
history together. Replay leaves destination upload bookkeeping unchanged.
Native checks verify resolved default and explicit targets, scope membership,
layout, generated IDs, one shared clock, retained local evidence and image
history after deletion. Fresh-process commands cover content limits, layout,
standard input and durable batch history. Raw databases and unenrolled
workspaces refuse batch creation before reference reads. The suite keeps its
path in all three adapter gates. Managed workspaces use
[production capture](action-stamping-production-routing.md).

## CLI card deletion

`kozane card delete` uses `cli/lib/card-delete-action.ts`. The helper requires a
bound action host before reference reads or local callbacks and accepts no
recording argument. Its registered reader resolves workspace-wide card references
before one version 3 `cards.remove` child at `["delete"]`. The child records the
full namespace and card IDs in
argument order. Existing duplicate, namespace and 2,000-card service refusals
retain their CLI wording. Deletion removes scope memberships and cleans orphaned
glue groups while preserving retained cards, inventory rows and local attachments.
It allocates a child ID without allocating entity IDs or clocks.

The command supplies owned `before` and `complete` host callbacks from
`prepareImageDeletion`. The first captures image references at child entry in
the same write transaction. Completion queues requests for removed references
before capture publication. After commit, cleanup checks remaining references,
upload pins and retained manifests before removing live or archived bytes.
The unused `withImageDeletion` wrapper is removed. Shared writes use the captured
deletion boundary and its owned local callbacks. Memory workspaces skip
filesystem cleanup.

SQL, callback, queue publication, capture and commit failures roll back shared
deletion. A failed capture or commit can leave a pending filesystem request.
Cleanup rechecks live references and protection, so it preserves bytes for
restored cards. Local callbacks and image paths stay outside recorded inputs.
Shared replay removes the recorded cards without queuing or deleting local
images.

The portable deletion suite uses production enrollment, durable capture and
materialization verification. It covers full-ID replay after ambiguous prefixes
and changed defaults, reversed reads, exact retained timestamps, local metadata,
owned inputs and callbacks, the 2,000-card service limit and rollback with fresh
attempts. The two service-limit checks allow 30 seconds for production baseline
preparation and capture. SQL probes run at child entry so the intended card,
scope-membership and glue writes fail. Allocation refusal checks use the
explicit portable action boundary with production capture. Capture and local
callback validation errors retain their identity. SQL-shaped capture and local
callback errors also retain their identity after adapter normalization instead
of becoming namespace refusals. Replay uses an independent enrolled destination
and leaves its local bookkeeping unchanged. The suite keeps its path in all
three adapter gates.

The filesystem image suite also uses production enrollment and capture. It
covers shared references, archived images, retained manifests, memory mode,
queue failures, SQL, publication and commit rollback, and replay with unchanged
destination image bytes, upload rows and requests. Production baselines protect
image bytes after the last live reference is removed, so deletion requests
remain pending while history retains the asset. Native host checks verify
ordered removal, scope and glue cleanup, retained inventory and timestamps,
local callback rollback, host and enrollment refusal, and retained image
history. Fresh-process image creation and deletion preserve protected bytes.
Raw databases and unenrolled workspaces refuse deletion before reference reads
or callbacks. Managed workspaces use
[production capture](action-stamping-production-routing.md).

## CLI card layer and partition assignment

`kozane card layer` and `card partition` use
`cli/lib/card-assignment-action.ts`. Its registered reader resolves card
references against workspace-wide IDs and derives the namespace from the first
selected card. Layer targets retain exact-name, case-insensitive name and ID
matching in position and ID order. Partition targets retain namespace-scoped
ID lookup and ID ordering for output.

The callback records `cards.setLayer` or `cards.setPartition` at `["assign"]`
with full card, namespace and target IDs. Layer assignment retains the service's
stacking rules. Partition assignment retains batch ownership checks. Both
preserve storage, glue, taskspace attachments, canvas positions and shared card
timestamps. Replay uses the recorded targets after names, defaults or short-ID
ambiguity change.

Scope, inventory transfer and assignment helpers share dense card-array copying
in `cli/lib/card-reference-input.ts`. The assignment helper owns references and
targets before boundary entry and rejects sparse arrays, accessors and extra
fields without invoking getters. It requires a bound action host before reference reads and
accepts no recording argument. Managed workspaces require enrollment before
assignment. SQL, history publication, capture-hook and commit failures roll back
shared rows, local metadata and history. Service failures retain the existing CLI
messages. Capture errors retain their identity after database error normalization
and are not translated into namespace refusals.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover reference resolution, exact-name
priority, batch stacking, retained storage, glue, attachments, exact timestamps,
no-op capture, owned inputs and replay into independent enrolled destinations.
SQL fault probes run at child entry and verify the intended refusal. Capture
validation and SQL-shaped errors at child entry and leave retain their identity.
The fixed capture gate requires the portable assignment suite in browser CI.

Native-host checks verify recorded targets and child bindings, batch stacking,
stored cards, unchanged local evidence, durable no-ops and host and enrollment
refusal. Fresh-process commands verify durable layer and partition assignment
history and preserve foreign-namespace refusal messages. Managed enrolled
workspaces use [production capture](action-stamping-production-routing.md).

## CLI card position and text changes

`kozane card move` and `card edit` use `cli/lib/card-change-action.ts`. Registered
readers resolve workspace-wide card references and the owning namespace. Moves
read only the selected card's position. They preserve relative offsets and
untouched axes, round and clamp coordinates to the workspace bounds, and record
`cards.updatePositions` at `["move"]` with concrete coordinates. Replay does not
apply relative offsets again to the destination's current position.

Text edits record `cards.update` at `["edit"]` with the full namespace and card
IDs and requested text. The service validates and normalizes content, binds its
clock, and performs inventory refits within the same child. CLI output uses the
actual refit result. Changed text uses the recorded timestamp. Normalized text
that matches the stored content preserves the existing timestamp exactly.
Position changes allocate no clocks and preserve both shared timestamps.

The helpers own request fields and context before entering the root. They require
a bound action host before reference reads and accept no recording argument.
Managed workspaces require enrollment before shared writes or local completion.
Replay uses recorded IDs, coordinates and clock bindings after references,
defaults or current card state change. SQL, clock allocation, local completion,
publication, capture-hook and commit failures leave shared rows, local metadata
and history unchanged. Capture validation and SQL-shaped errors retain their
identity after database error normalization. They are not translated into CLI
ownership or inventory-full refusals. Inventory refit refusals keep the existing
CLI message and roll back the text change.

Portable fixtures use production enrollment, durable capture and materialization
verification. Native and Node WASM tests cover relative moves, bounds, untouched
axes, recorded edit clocks, normalized no-ops, inventory refits, exact timestamps,
owned inputs and replay into independent enrolled destinations. Clock failure
uses an explicit portable action boundary with production capture. SQL probes
run at child entry for card updates and inside local completion for upload writes.
Both verify the intended refusal. The fixed capture gate requires the portable
suite in browser CI. Managed enrolled workspaces use
[production capture](action-stamping-production-routing.md).

Text edits use the same host-local upload completion boundary as
[card creation](#cli-card-creation). Upload completion commits with the shared
edit and runs before capture publication. Replaying the recorded child leaves
local upload bookkeeping unchanged.
The six image-edit completion checks now use the production change fixture.
Native-host checks verify concrete positions, bound clocks, durable no-ops,
retained local evidence, host and enrollment refusal, and image-edit rollback
with a successful retry. Fresh-process commands verify relative coordinates,
bounds, text validation, refit output, normalized timestamps and durable move and
edit history.

## CLI card namespace moves

`kozane card namespace` uses `cli/lib/card-namespace-action.ts`. The helper
requires a bound action host before card or destination reference reads and
accepts no recording argument. Its registered reader resolves workspace-wide
card references, the source namespace and the
destination namespace. One version 8 `cards.move` child at `["move"]` records their full
IDs. Replay bypasses CLI reference lookup, so changed defaults or ambiguous
printed prefixes cannot redirect the selected cards or destination.

The service still matches partitions and layers by their current exact names.
Missing destinations retain historical names verbatim, including whitespace or
empty names. Version 8 keys every new partition and layer by the destination
namespace and JSON-encoded source name. These paths preserve distinct IDs when
query order changes or replay skips names that now exist. Creation follows card-ID
order. Contracts 1–7 retain their existing paths for historical replay. Unrecorded
names or destinations refuse allocation and roll back the full move.

Moves retain the existing destination stacking rules, release inventory storage
and remove selected cards from glue groups. Links to taskspaces placed outside
the destination are cleared. Unplaced and destination taskspace links, scope
memberships, canvas positions, exact shared timestamps and local metadata stay
intact. CLI output, batch limits and service refusals retain their existing
behavior. Capture-hook errors retain their identity after adapter normalization,
including validation errors whose wording matches a service refusal. They do
not become CLI source-namespace errors.

The portable namespace-move suite uses production enrollment, durable capture
and materialization verification. It covers legacy bindings for contracts 1–7,
version 8 name and destination bindings, replay under reversed reads, skipped
allocations, unbound allocation refusals, serialized composition, ambiguous
references, owned inputs and local evidence. Replay uses independent enrolled
destinations and their own local baselines. Allocation refusal uses an explicit
portable action boundary with production capture. SQL probes run at child entry
so the intended partition, layer and card writes fail. SQL, allocation,
publication, capture-hook and commit refusals roll back shared rows and history
before fresh retries. Validation and SQL-shaped capture errors retain their
identity at child entry, child leave and root completion. The suite keeps its
path in all three adapter gates.

Native checks verify exact structure names, storage release, scope and glue
handling, retained coordinates, timestamps and local metadata, service refusals,
and host and enrollment refusal. Fresh-process commands retain distinct
destination structure, recorded full IDs, bound allocations and durable history.
Raw databases and unenrolled workspaces refuse namespace moves before reference
reads. Managed workspaces use
[production capture](action-stamping-production-routing.md).

## CLI glue and list alignment

`kozane card glue` and `card unglue` use `cli/lib/card-glue-action.ts`.
Both helpers require a bound action host before reference reads and accept no
recording argument.
The registered `glueTargets` reader resolves workspace-wide card references and
the first card's namespace. Glue checks the selected namespaces before dispatch.
With `--add`, it expands existing groups in workspace index order and removes
duplicate members. This preserves the CLI's member order and anchor selection.

Glue records `glues.create` at `["glue"]` with the full expanded card IDs. The
new group ID is retained in generated bindings. Unglue records `glues.remove`
at `["unglue"]` with the selected IDs. Both retain the service's orphan-group
cleanup, namespace checks and refusal messages. Ungluing an ungrouped card still
records a child execution without changing rows.

With `--align-list`, `listPositions` reads card text, pinned widths and positions
after the glue child and its triggers finish. It uses the owned UI metrics,
24-pixel grid and workspace bounds to plan the vertical list. The callback then
records `cards.updatePositions` at `["align"]` with concrete coordinates. Replay
uses the recorded membership, group ID and positions after references, current
groups or positions change. It does not repeat expansion or layout calculation.

The helpers copy references, options, metrics and context before root entry.
SQL, entity or alignment-ID allocation, capture completion and commit refusals
roll back both children and their history. Position
updates preserve exact card timestamps and local attachments. The existing
2,000-card service limit also applies to expanded groups. Oversized requests
refuse atomically, while aligned writes at the limit use bounded statements.

The portable glue suite uses production enrollment, durable capture and
materialization verification. It covers replacement and additive membership,
deduplication, orphan cleanup, pinned widths, list bounds, exact timestamps,
local attachments, owned inputs and durable no-op unglue. Replay uses independent
enrolled destinations after groups, positions, defaults and prefixes change.
It preserves recorded membership and positions without repeating layout.
Validation and SQL-shaped capture errors retain their identity at child entry,
child leave and root completion instead of becoming CLI namespace or stored-card
refusals. Alignment checks target the second child after glue has changed.
SQL probes run at the relevant child entry. SQL, publication and commit refusals
roll back shared rows, local evidence and history before fresh retries.
Allocation refusal checks use explicit portable compositions with production
capture.

The alignment timing probe installs a temporary trigger after glue child entry
and removes it before production capture validates child leave. Alignment reads
the positions changed by that trigger. The shared fixture exposes a callback
before leave for this cleanup and still runs the production validation hooks.
The 2,000-card check seeds its groups before baseline preparation and allows
60 seconds for capture, aligned writes and materialization verification. The
suite keeps its path in all three adapter gates.

Native checks verify additive alignment, individual unglue, group removal,
durable no-ops, timestamps, local evidence, service refusals and host and
enrollment refusal. Fresh-process commands cover short IDs, alignment,
additive merging, refusal messages, concrete recorded positions and durable
history. Raw databases and unenrolled workspaces refuse these operations before
reference reads. Managed workspaces use
[production capture](action-stamping-production-routing.md).

## Verify composition

The shared fixture covers recorded read arguments, callback-free replay, named
and nested children, immutable inputs, caught errors and atomic history writes.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/db/api/action-composition.test.ts
pnpm exec vitest run --config scripts/database-parity/vitest.config.ts packages/kozane/src/db/api/action-composition.test.ts
```

Production routing and durable attribution use the managed host. Run required
CI, including Chromium, at the [P3 checkpoint](action-stamping-production-routing.md).
Normal restoration activation remains in phase 4.
