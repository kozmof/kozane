# Capture local rows and selected shared history together

`captureRecoveryCheckpoint` captures a matching local snapshot and complete
selected shared history from one consistent database read transaction. It checks
that the history reconstructs the live shared rows before returning either
content descriptor.

Import the helper and its result types from `@kozane/core/recovery`.

```ts
import { captureRecoveryCheckpoint } from "@kozane/core/recovery";

const captured = await captureRecoveryCheckpoint(db, expectedIdentity, readCompletedHistory);
```

## Capture from canonical action history

Use `captureActionHistoryCheckpoint` from `@kozane/core/recovery` when the source
uses canonical action history. It returns the existing local and shared results
plus `executions` and `actions`, each with its existing payload and descriptor.
All four contents come from one read transaction. Hashing starts after that read
and adapter cleanup succeed.

Supply a trusted baseline and ordered selection through the read callback.

```ts
const captured = await captureActionHistoryCheckpoint(
  db,
  expectedIdentity,
  readBaselineAndMaterialization,
);
```

`readBaselineAndMaterialization(tx)` returns an
`ActionHistoryCheckpointSelection`. Its `baseline` has `id` and a complete
`projection`. Its ordered `effectSets` entries contain `id`, `rootId`,
`effectCount` and a positive `executionCount`. Establish counts from trusted
completed records independently of the arrays that the helper loads. Keep
mutable source reads on the supplied facade. Independently retained immutable
baseline artifacts must already be verified and protected by the host.

The helper owns the callback result before reading canonical roots on the same
snapshot. It requires the exact canonical schema, complete migration history,
no temporary objects and a clear record context, including for baseline-only
capture. It repeats admission after owning the callback result. Extra host
schema objects are outside this boundary's contract. The generic callback API
below still supports independent host history tables.

Every selected set must belong to its declared root and have the expected row
and execution counts. Roots must belong to the checkpoint's epoch and schema.
Their original device metadata can differ from the checkpoint device. A pending
set on a selected root refuses capture. Selection order controls reconstruction
and local snapshot IDs. Original actions follow exact first-record sequence
order across roots, including children skipped by selected later executions.

The selected row effects must reconstruct every current shared row exactly from
the baseline. Wrong before images, stale selections, unsupported values and
changed live rows refuse capture before hashing. Baseline-only selections and
sets with no row effects remain valid. No-effect sets still retain their actual
executions and original records.

The existing original-action payload requires actual parents to match original
parents. Canonical history can retain a later execution with a different parent,
but this combined export refuses that case before hashing. It preserves the
existing recovery format and its validation rules.

The returned descriptors use the existing canonical formats and version numbers.
They can enter the existing catalog and payload workflows. The helper performs
no registration, image reservation, publication or installation. The host still
owns baseline retention, materialization authority and recovery activation.

Use [canonical archive capture](action-history-archives.md) to include broader
originals and independent origin, rebase or authoritative run contexts in the
same snapshot as these four sources. Supply a trusted archive inventory and a
complete before-state for each requested run.

## Register a complete checkpoint

Use `rememberActionHistoryCheckpoint` from `@kozane/core/recovery` to register
all four trusted descriptors in one transaction.

```ts
const saved = await rememberActionHistoryCheckpoint(db, {
  local: captured.local.checkpoint,
  shared: captured.shared.checkpoint,
  executions: captured.executions.checkpoint,
  actions: captured.actions.checkpoint,
});
```

Supply an `ActionHistoryCheckpointDescriptors` object established by trusted
capture. The helper owns the descriptors before entering the write boundary.
It checks their identity, materialization selection and nested source bindings
before insertion. The catalog database requires current canonical storage
objects and complete bundled migration history. Known historical descriptors
can still be retained as metadata. Temporary objects and altered storage are
refused. Additional main triggers are bound by schema and row receipts.

The immutable result contains `checkpoints` and `changed`. A matching complete
registration returns `changed: false` and allocates no timestamp. A matching
partial registration fills missing catalogs and preserves earlier rows and
opaque SQL timestamps. Different contents or source bindings refuse the whole
registration. Missing source catalogs can be restored only when their expected
descriptors match the retained chain.

Every inserted catalog row must match its expected SQL receipt after triggers.
All other catalog rows remain exact. Final checks also preserve canonical
application and metadata rows, migration history, schema and SQLite sequences.
Suppressed, deleted or changed registrations and failed commits roll back every
new descriptor together. Competing file connections retain one complete
registration. Transaction contention can refuse an attempt. After the active
transaction finishes, a fresh matching retry returns `changed: false`. The
helper does not retry adapter callbacks automatically.

For an existing owning transaction, use
`rememberActionHistoryCheckpointInTx(tx, descriptors)`. Propagate any failure
so the caller's transaction rolls back. A successful return still requires that
transaction's commit to succeed.

Registration stores descriptor metadata. Use the Node
[complete payload workflow](action-history-checkpoint-payloads.md) to save and
reopen all four files. Retain image files through the existing workflows. It creates no bundle publication, installation
or activation receipt.

## Supply a trusted history reader

The host establishes the workspace, device, epoch, checkpoint and current bundled
schema identity independently. The helper owns those values before asynchronous
work. It does not allocate durable identities.

`readCompletedHistory(tx)` is a host-owned function. It returns a
`RecoveryCheckpointHistory` object containing `history` and `selection`.
Read the baseline, selected complete effect sets, materialization order and
trusted effect counts through the supplied `ReadTx`. The selection uses the
existing `SharedRecoverySelection` format. The history uses the existing complete
baseline and full row-effect format.

The facade exposes reader methods. Raw SQL remains trusted, so the callback must
issue only reads. Keep every source read inside this boundary. Avoid cached
selections, separate connections and another `withReadTx` call in the reader.
The host remains responsible for identifying completed retained records and
preserving their history and assets until bundle publication finishes.

## Verify one consistent source state

Before invoking the reader, capture requires canonical managed tables, indexes
and triggers and complete bundled migration history. Independent host history
tables may coexist with those objects. Altered managed objects and temporary
schema objects are refused.

Capture repeats these checks after owning the reader's result and before reading
local rows. Migration timestamps use exact decimal text and must have SQLite
INTEGER storage, so malformed values produce `MigrationHistoryError` without
numeric driver conversion. Reader-side schema or migration changes roll back
before hashing. Refusal preserves the original source evidence and permits a
clean capture retry.

The helper owns and reconstructs the supplied history, checking expected counts,
materialization order, consecutive effect ordinals and full before images.
It derives the local snapshot's baseline and ordered effect-set IDs from that
same selection, then reads all fourteen portable local tables. Empty tables,
absent taskspace metadata and pending operations remain present in the snapshot.

Exact tagged read-back compares every current shared row with the reconstruction.
Missing or extra rows, different storage classes, unsafe integer differences and
changed REAL bits refuse capture. The source history must reconstruct the exact
current rows.

Identity, reader-result, schema, history and live-row errors refuse capture before
hashing. A failed reader or adapter read completion cannot return a checkpoint.
The helper performs no source writes or filesystem work.

## Retain the existing payloads and descriptors

The immutable `CapturedRecoveryCheckpoint` result contains two existing shapes.

| Field    | Contents                                                                             |
| -------- | ------------------------------------------------------------------------------------ |
| `local`  | Local `snapshot` and its `checkpoint` descriptor                                     |
| `shared` | Shared history `payload`, reconstructed `projection` and its `checkpoint` descriptor |

Both hashes start after the adapter read transaction and cleanup complete.
Later writes cannot change the owned inputs. Native concurrency tests verify that
a competing commit cannot mix newer local rows with older history or vice versa.

Register the trusted pair through the existing catalogs after capture succeeds.
Preserve the original payloads separately.

```ts
await rememberLocalRecoveryCheckpoint(db, captured.local.checkpoint);
await rememberSharedRecoveryCheckpoint(db, captured.shared.checkpoint);
```

The local snapshot excludes its own later registration. Existing descriptor
versions, canonical byte formats, portable table inventory and JSON export
version remain unchanged. The result supplies no publication, installation or
activation receipt.

Continue with [saved local payloads](local-recovery-payloads.md),
[saved shared history](shared-recovery-payloads.md) and their later bundle
steps. This capture API does not publish a bundle, reserve images, install rows,
replay pending file operations or activate a workspace. For an enrolled
workspace, use the
[managed bundle workflow](../actions/action-workspace-recovery.md#capture-and-publish-a-complete-bundle)
to capture and publish in order.
