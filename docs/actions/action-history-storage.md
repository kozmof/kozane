# Durable action history storage

Migration 0040 introduces the durable action history tables. Current production
CLI and server writes require [workspace enrollment](action-workspace-enrollment.md)
and persistent canonical capture at schema 49. The shared guards introduced in
migration 0047 require matching workspace, device and epoch metadata. Migration
0049 supplies persistent capture buffers and triggers. Transport and sync remain
separate work.

## Stored records

| Table               | Purpose                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `action`            | First-record sequence, original invocation and bindings, root and parent identity, kind, contract, device, epoch, HLC and schema metadata |
| `action_effect_set` | One root execution identified as origin, rebase or authoritative, with an explicit publication flag                                       |
| `action_execution`  | Actual invocation, bindings, parent and entry ordinal for each action that ran in a set, including actions with no effects                |
| `action_effect`     | Ordered full before and after row images, complete row key and execution attribution                                                      |
| `action_context`    | One persistent context row with root, set and current action markers, independent effect and execution counters, and execution mode       |

The first-record sequence is a SQLite integer. Read it with the tagged SQL codec
or a decimal-string query rather than converting it through a JavaScript number.
Tests preserve a sequence beyond the JavaScript safe integer range.

Original children require an existing parent with matching root, contract, schema,
device and epoch metadata. A root references itself and has no parent. Executions
belong to the same root, kind and contract as their original action. Their actual
parent relation is retained separately from the original relation.

## Publication and immutability

Effect sets start pending. Publication requires the root execution at ordinal
zero, contiguous execution and effect ordinals, and parents that precede their
children in the same set. Empty effect sets remain valid when their root ran.
Foreign keys are deferred to the transaction boundary and remain enforced at
commit. Only one origin set can exist for a root.

Original invocations and bindings may be finalized before the root's first set
is published. Identity, routing metadata and first-record sequence cannot change.
Once a set completes, the root's original records, that set and its executions
and effects are immutable. Later rebase and authoritative sets retain independent
invocations and effects without replacing originals. An omitted child has no
execution in the later set.

Effects are append-only even before publication. SQL duplicate checks refuse
replacement and ignored inserts independently of recursive trigger settings.
Completed records cannot be deleted through ordinary SQL. The
[local retention policy](action-data-retention.md) keeps recorded data without
automatic expiry and provides no complete text/history purge. Coordinated purge
and compaction remain later protocol work.

Effects accept only the 12 shared application tables. SQL checks require JSON
row-key and image objects and the before/after null pattern for each operation.
The trusted writer must still validate complete tagged rows, binding contents
and invocation envelopes. Storage constraints do not replace the row codec or
reconstruction checks.

The context starts clear in record mode. Setting active markers requires a pending
set and, when present, an execution in that set. Restore and migrate modes require
empty markers and zero counters. The singleton cannot be deleted or replaced.
Mode storage alone grants no capture, restoration or migration authority.

## Imports and recovery

History tables are excluded from application capture, shared projections, portable
local snapshots and version 26 JSON dumps. JSON imports leave existing history
and context unchanged and ignore transported history fields. History belongs in
the retained-history protocols rather than the application table map.

Shared replacement has no foreign keys into history. Destination preservation
receipts include these tables, and isolated validation requires empty history
with one clear default context. Fresh local and shared-only staging also require
this empty state before isolated validation. They accept the default context and
refuse retained actions or another context mode. Shared coverage remains 12
tables and portable local coverage 14. Workspace, capture and recovery authority
tables stay outside both.

The consolidated service registry uses contract 1 at schema 49. Stored original
records keep their recorded contract and schema identities. The compatibility
corpus verifies current-ID views and refusal of earlier-ID recovery copies.
Database upgrades have separate migration tests. JSON exports remain format 26.

## Publish an origin

The internal `actions/history-writer.ts` module provides
`publishOriginActionHistory`. Call it from a trusted completion hook in the
transaction that owns the application's changes. Supply the effect-set identity,
device, epoch, opaque HLC and current schema version, the root invocation and
combined bindings, actual execution records, complete shared rows from before the
root, and ordered effects with execution attribution. The action result is not
part of the stored input.

The writer owns these inputs before SQL. It requires the canonical schema and
migration history, both action connection flags and a clear record context. It
validates execution order, parent bindings, contracts, effect attribution, complete
tagged row images and keys. Applying every effect to the supplied rows must
reconstruct the live shared tables exactly.

Original roots retain the combined binding map. Original children and actual
executions retain their own bindings. Children that changed no rows still have
execution records, and a root with no effects can publish. First-record sequences
come from SQLite and remain decimal strings during read-back. The writer uses
independent execution and effect counters during publication and clears the
context before completing the set.

An optional trusted SQL callback can publish local image ownership in the same
transaction. Exact receipts protect new and earlier history, the context and the
first-record sequence before and after that callback. Schema, migration history,
connection flags and reconstructed shared rows are rechecked. A changed receipt
refuses publication. The host remains responsible for image manifest coverage,
file verification and capture completeness, including intermediate changes that
cancel out before the final state.

Propagate any publication error out of the owning transaction. A successful
function return still requires the caller's commit to succeed. The writer
accepts an existing transaction and refuses an ordinary database handle. It does
not allocate identities or clocks, install capture triggers, enroll a workspace
or track handler entry while handlers run. Use the public capture hooks below to
collect effects during handler execution.
[Enrollment](action-workspace-enrollment.md) binds a workspace before its first
captured write. [Workspace recovery](action-workspace-recovery.md) supplies
populated baseline enrollment and explicit restoration.

## Publish later execution sets

The internal writer also provides `publishLaterActionHistory`. Supply the same
capture receipt fields and an explicit `source` of `rebase` or `authoritative`.
Device, epoch, HLC and schema metadata identify the retained original root. They
do not describe a new recording device or allocate a new clock.

A later set requires a completed origin. Every executed action must already
belong to that origin with the same kind, contract, device, epoch and schema.
The root invocation and complete combined binding map must match the original,
including bindings that the later execution did not use. Newly required unbound
allocations refuse replay and roll back the root without extending that map.

Actual child inputs, parents, entry ordinals and used bindings belong to the new
execution records. A skipped child has no execution in the later set. Its original
record and origin execution remain unchanged. A later root can complete without
effects or children. Each rebase and authoritative set retains its own complete
effects and executions.

Publication inserts no original actions and does not advance first-record
sequences. Exact SQL receipts protect all original records and earlier sets.
The writer also requires and preserves the integer storage class of the sequence
counter. It performs the same shared reconstruction and local publication checks
as the origin writer.

Call the writer from a trusted completion hook inside the owning replay
transaction. A failed root rolls back to its replay savepoint. Successfully
published earlier roots can remain pending in that transaction while the host
retries a failed root with fresh bindings. A failed outer commit rolls back all
pending sets and application changes. A successful function return alone does
not establish durability.

Trusted hosts still own workspace enrollment, epoch and server authority, image
coverage and capture completeness. Publication does not choose which roots to
replay or activate capture or sync.

## Capture SQL while handlers run

Import `createActionHistoryCaptureHooks` from `@kozane/core/actions`. Supply
recording metadata and an explicit origin, rebase or authoritative source. Pass
the returned `enter`, `leave` and `complete` hooks to the existing action group
boundary. Use fresh hooks and bindings for every attempt.

At root entry, the hooks require the canonical schema, complete migration
history, both action connection flags, a clear persistent context and no
existing temporary objects on the owning connection. They retain complete shared
rows and exact history, migration, schema and sequence receipts before opening
the persistent buffers installed by migration 0049. Persistent `BEFORE` triggers
cover all 12 shared tables. Each root uses buffer rows inside its owning
transaction and performs no schema DDL. On a kept connection, an origin root
verifies everything retained once, or reuses the state that the previous write
verified. See [how card operations stay fast](../guides/operation-latency.md)
for the conditions.

Every insert, update and delete records its full provisional key and row images
before business triggers and FK actions run. Execution entry has its own counter,
so children without row effects still appear in history. The hooks retain exact
handler ownership intervals in addition to the SQL marker. Restoring a changed
marker cannot legitimize effects attributed to an inactive parent or returned
child. Primary-key changes are refused, and writes after root leave are blocked
until capture completes.

Completion checks the entered invocations against the scope's execution records.
For a recorded composition, it accepts the finalized root plan only when every
direct child matches its entered identity, kind and input, in order, with the
same child binding path. Other entered inputs must remain unchanged. It then
normalizes every image through the tagged row codec. The durable origin or
later-set writer then verifies projection
reconstruction and publishes in the same transaction. Unsupported intermediate
values refuse the root even when later SQL would cancel them out. Missing or
changed guards, discontinuous counters and suppressed cleanup also refuse
publication.

The optional trusted local publisher receives an immutable
`ActionHistoryCaptureReceipt` after canonical history publication. The public
entry also exports `ActionHistoryCaptureOptions` and `ActionHistoryCaptureError`.
Keep image ownership and other local SQL work in that callback. Shared rows,
history, migration rows and schema remain protected by publication receipts.
The host still verifies image coverage and files. Exact buffer receipts protect
the callback, including attempts to delete captured effects. After publication,
capture clears effects, the buffer context and durable ownership together.

Handler failure, caught SQL errors, outstanding work, publication failure and a
failed outer commit roll back application rows, history and buffer rows. Buffers
are empty between committed roots, including after database reopen. A failed
replay root can be retried with fresh
hooks after its savepoint rolls back.

These hooks require the migrated schema and do not enroll a workspace on their
own. Managed hosts [enroll the workspace](action-workspace-enrollment.md) and
supply the hooks for every root. Portable hosts supply them explicitly. Browser
execution of this path runs in CI.

## Retain images with canonical capture

The Node host's `createActionHistoryImageCapture(metadata, catalog)` connects
these public hooks to the serialized image publication boundary. Pass its
`ActionCaptureFactory` to `runWithCapturedActionImages` and execute a public action
group or recording-session root through its hooks. Create a fresh factory for
each root attempt. The application-only standalone repair runner is removed.
The factory owns the metadata and validates and copies the complete catalog
before asynchronous work. It accepts one owning publisher.

At completion, it uses the public `effectAssetNames` and `selectAssetManifest`
helpers to select descriptors required by the original root invocation, actual
execution inputs and every full before and after image. This includes references
used only by an invocation or an intermediate update. Unrelated catalog entries
are omitted. A missing descriptor refuses publication.

The owning host reserves the selected manifest, verifies physical image bytes
and retains the effect-set owner in the same transaction as application rows and
canonical history. Existing immutable name identities still apply after an owner
is released. A no-effect root retains an empty manifest when it requires no
invocation images. Missing, changed or symlinked files and failed commits roll
back rows, history and new ownership together. Retained images remain protected
from cleanup after their last live reference disappears.

The supplied-catalog adapter requires independently trusted descriptors and
workspace and epoch metadata. [Enrollment](action-workspace-enrollment.md)
retains the initial baseline images. See
[captured repair](action-execution-scopes.md#run-standalone-inventory-repair-through-capture)
for the owning host boundary.

### Discover existing image descriptors

For a Node host without a supplied catalog, use
`createDiscoveredActionHistoryImageCapture` from
`lib/server/discovered-action-history-image-capture.ts`. Pass the same workspace
root to this factory and its owning capture runner.

```ts
const captureFactory = createDiscoveredActionHistoryImageCapture(trustedCaptureMetadata, root);
```

The factory owns capture metadata before asynchronous work. At publication, it
derives the complete required names from the finalized invocation, actual
executions and full before and after images. It holds the image writer lock
while describing only those files. Reads are bounded by `IMAGE_MAX_BYTES`, bind
file and directory observations, prefer regular live files and accept readable
archives while live files remain absent. Unrelated images are not scanned.

Discovery records hashes of the existing bytes for previously unregistered names.
Existing immutable identities still apply across every manifest and upload state,
including released owners. Use the supplied-catalog factory to enforce hashes
retained independently of the current files.

The discovered descriptors enter the same guarded publisher and atomic retention
boundary. The host verifies bytes again before retaining ownership with canonical
history. Missing or unsafe files, changed bytes, identity collisions and failed
commits roll back the capture without replacing files or releasing prior owners.
A no-op without image requirements reads no image files and retains an empty
manifest. Invocation-only and transient references still require retained bytes.

Discovery reads existing live or archived files. Stage incoming image bytes
before capture through the existing upload or import workflow. The filesystem
factory stays in its Node module, and supplied-catalog capture remains portable.
The managed service host uses the discovery factory for its captured roots.

## Read retained roots

Import `readActionHistoryRoot` from `@kozane/core/actions` to read a root's
original actions and completed execution sets. Pass a registered database to open
one read snapshot, or pass an existing read or owning transaction to reuse its
snapshot. The reader changes no rows or connection flags. Reading inside an
owning transaction does not establish that its commit will succeed.

A missing root returns `null`. A child ID, pending set, missing origin or malformed
record refuses the read. Inspection requires the canonical current schema,
complete migration history, no temporary objects and a clear record context.
Historical records from another schema remain outside this reader's contract.

The immutable result contains `root`, `actions` and `effectSets`. Originals follow
first-record sequence order and keep `seq` as a decimal string. Each set retains
its source, complete row `effects` and an `execution` with actual invocations,
used bindings and effect attribution. Later sets preserve changed child inputs
and skipped children without replacing original records. Sets are sorted by ID
for inspection. Choose materialization order explicitly in the host.

The reader checks metadata against the original root, origin membership,
parent and binding relations, consecutive ordinals, complete row images, key
agreement and each touched row's image chain within a set. SQL storage classes,
int64 values, REAL bits, Unicode, embedded NULs and BLOBs remain tagged. Ambiguous
or noncanonical stored JSON refuses inspection.

For replay, extract the invocation fields and create fresh bindings from the
original root's complete map.

```ts
const history = await readActionHistoryRoot(db, rootId);
if (history) {
  const { id, kind, contractVersion, input, generated } = history.root;
  const invocation = { id, kind, contractVersion, input };
  const bindings = createActionBindings({ mode: "replay", bindings: generated });
  // Supply invocation and bindings to the trusted host's replay session.
}
```

Structural inspection does not authenticate externally supplied history or
verify a complete shared state. Recovery still needs a trusted baseline,
independently chosen sets and full projection reconstruction and validation.
The reader supplies no workspace, epoch, image-file or replay authority.

## Match a retained origin request

Use `inspectActionHistoryOrigin` from `@kozane/core/actions` to check an
independently retained request after an interrupted caller. Supply its original
invocation, complete generated binding map and capture metadata. The capture
source must be `origin` and its schema version must match the bundled schema.
Retain these expectations independently rather than deriving them from the
records being checked.

An inventory repair needs no generated bindings.

```ts
const inspection = await inspectActionHistoryOrigin(db, {
  capture: {
    id: trustedEffectSetId,
    source: "origin",
    deviceId: trustedDeviceId,
    epochId: trustedEpochId,
    hlc: trustedHlc,
    schemaVersion: trustedSchemaVersion,
  },
  invocation: {
    id: trustedRootId,
    kind: "system.repair",
    contractVersion: 1,
    input: { args: {}, body: { target: "inventories" } },
  },
  generated: {},
});
```

A matching origin returns immutable `status: "recorded"`, `history` and `origin`.
The full retained history includes later runs. Matching always compares the
original root input and complete bindings, including allocations unused by later
runs. It also compares the root kind, contract, originating device, epoch, HLC and
origin effect-set ID. JSON object key order does not affect matching. Exact
first-record sequences and tagged row images remain available in `history`.

`status: "absent"` is returned only when both the root and requested effect-set
IDs are unused in the inspected snapshot. A child ID, identity collision,
mismatched request, partial history or malformed record refuses inspection.
Malformed expectations are rejected before SQL access without invoking getters.

A database opens one read snapshot. Existing read or owning transactions reuse
their snapshot. Inspection performs no writes or callbacks. A recorded result
inside an owning transaction does not establish that its commit will succeed.
Absence can become stale after the snapshot ends. Retry coordination must still
serialize execution and handle identity collisions.

This inspection verifies retained canonical SQL history. It does not recover the
original handler reply, verify image files, establish the current
materialization selection or provide a hub acceptance receipt. It never retries
the request.

Native process checks retain a finalized request before history publication and
inspect it from separate read-only processes while capture writers are paused.
Inspection reports absence before commit and matching history after commit,
including after process termination. Those checks reuse the retained request
after restart without rewriting its bytes or file identity. Changed inputs,
bindings, stamps and effect-set IDs are refused after committed capture.

The checks also resume a writer after another process observes absence. The same
attempt then commits, and fresh inspection reports its origin. This verifies why
an absence observation cannot authorize automatic concurrent retry. Repeated
inspection preserves exact SQL rows, sequences, image ownership and files.

## Capture a canonical recovery checkpoint

Use `captureActionHistoryCheckpoint` from `@kozane/core/recovery` to combine
selected canonical effects, execution records and originals with a local
snapshot. The host supplies a trusted baseline, materialization order and
expected counts through the same read snapshot. The helper verifies the exact
live shared rows and returns four existing content descriptors after read
completion. See [canonical checkpoint capture](../recovery/recovery-checkpoint-capture.md#capture-from-canonical-action-history)
for ownership, source admission and the existing parent-relation limit.

The host can then register all four trusted descriptors atomically with
`rememberActionHistoryCheckpoint`. Matching retries preserve existing metadata,
and partial matching chains can be completed in one commit. See
[complete checkpoint registration](../recovery/recovery-checkpoint-capture.md#register-a-complete-checkpoint).
The Node
[complete payload workflow](../recovery/action-history-checkpoint-payloads.md)
validates and saves all four registered files, preserves interruption evidence
and reopens without captured arrays. The public
[checkpoint image producer](../recovery/action-history-checkpoint-images.md)
derives their baseline, selected-set, original-input and active local
requirements for existing protected byte verification.

Use [canonical archive capture](../recovery/action-history-archives.md) to read broader
originals and requested independent run contexts on the same snapshot as the
current checkpoint. It preserves unselected roots and superseded runs without
applying them. Hosts supply the original inventory, run counts and baselines.
The [archive image producer](../recovery/action-history-archive-images.md) derives current
and broader manifests from those six sources. Existing saved-file and image
workflows verify and protect the complete requirements before prior transfer
owners are released.
The [complete bundle workflow](../recovery/action-history-recovery-bundles.md) saves all eight
registered payloads, publishes their index and reopens the bundle before success.
It preserves completed prefixes and pending protection after interruption or
failed commits and refuses changed source, directory and file identities.
The [destination staging workflow](../recovery/action-history-recovery-staging.md) then
coordinates complete or shared-only rows, protected images and retained
artifacts. Matching retries preserve later edits, and completed destinations can
be revalidated without the source workspace.
[Canonical history restoration](../recovery/recovery-action-history.md) then installs the
archived originals and sealed runs while preserving receiving rows and later
history. [Initial recovery bookkeeping](../recovery/recovery-materialization-installation.md)
persists the recovered baseline and ordered selection next.
[Recovery epoch activation](../recovery/recovery-epoch-activation.md) admits canonical captured
writes. [Current materialization](../recovery/current-recovery-materialization.md) retains
every applied run in order and verifies subsequent checkpoint selections against
the live shared projection.

## Managed integration

[Managed startup](action-workspace-enrollment.md#normal-application-startup)
binds workspace and epoch authority, activates the baseline and retains its
images. [Production routing](action-stamping-production-routing.md) sends
application writes through capture.
[Workspace recovery](action-workspace-recovery.md) covers epoch transitions and
materialization selection. Hub outcomes and sync bookkeeping belong to the
[later sync work](../plans/action-sync-tasks.md).

The fixed native, WASM and browser capture gates include storage constraints,
publication, immutability, failed transaction and upgrade tests. Browser runtime
verification runs in CI. See
[capture checks](../testing/verification.md#run-the-capture-gates) and the
[task list](../plans/action-stamping-tasks.md).
