# Shared recovery projections

Core can validate reconstructed shared rows without installing a workspace. Use
`reconstructSharedRecoveryProjection`, `parseSharedRecoveryProjection` and
`validateSharedRecoveryProjection` from `@kozane/core/recovery` to prepare a
complete target before [installation](shared-recovery-installation.md).

## Prepare complete target rows

Supply a version 1 object with `rowEncodingVersion` set to `1`, `schemaId` set to
the current bundled migration ID and a `tables` array. Each table entry has a
`name` and a `rows` array of tagged row values. Include every shared table, even
when its rows array is empty.

The current schema requires `namespace`, `partition`, `layer`, `scope`,
`taskspace`, `inventory`, `card`, `glue`, `glue_rel`, `scope_rel`, `scope_area` and
`warp`. Local attachments, file operations, upload pins, manifest owners and
checkpoint catalog rows never belong to this projection.

Parsing refuses unsupported schemas or encodings, unknown or duplicate tables,
missing tables, incomplete rows, extra columns, duplicate keys, NULL primary
keys and malformed tagged values. Accessors and serialization hooks are refused
without invocation. The result is an immutable copy with canonical table, row
and column order.

The projection describes target rows. The host must establish workspace, epoch
and checkpoint bindings separately and retain the required history and images.

## Reconstruct selected history

Call `reconstructSharedRecoveryProjection(input, expected)` with a baseline and
exactly the selected effect-set records. The baseline has an `id` and a complete
`projection`. Each effect set has an `id` and an `effects` array. Keep complete
action, execution and asset records separately for later installation and audit.

Obtain `expected` independently from trusted completed records. It contains
`baselineId` and an ordered `effectSets` array of entries with `id` and
`effectCount`. Bind those IDs to the intended checkpoint and derive counts from
the complete retained records before receiving effect arrays. Expected counts
must not come from the received arrays being checked.

Reconstruction checks the baseline ID, requires every selected set and refuses
duplicate or unselected records. Empty selected sets still require explicit
records with a zero expected count. Received records can arrive in any order.
The expected selection controls materialization order.

Each effect has `ord`, `table`, `key`, `op`, `before` and `after`. Ordinals start
at zero and remain consecutive within each set. Operations are `I`, `U` or `D`.
Keys include every primary-key column and cannot contain NULL. Before and after
images use the tagged codec and contain every column when present. Insert before
images and delete after images are NULL. Unknown tables, local tables, malformed
transport, changed keys and count or ordinal gaps refuse reconstruction.

The helper applies effects in memory and checks each full before image against
the current row. Storage classes, unsafe integers and REAL bits remain exact.
Intermediate relationally invalid images remain outside SQLite until the full
selection is reconstructed. A later mismatch returns no partial result and
leaves the baseline and input records unchanged. The result is a canonical
immutable projection ready for isolated SQL validation.

This preparation helper does not establish authenticity, authorize action
eligibility or persist history. The host supplies the correct completed shared
records from the matching workspace and epoch. The
[durable history tables](../actions/action-history-storage.md) store the
production log.

## Bind history to a checkpoint

`describeSharedRecoveryHistory(history, identity, selection)` returns a canonical
history `payload`, its content `checkpoint` descriptor and the reconstructed
`projection`. Supply the originating workspace, device, epoch, checkpoint and
current schema identity. The selection includes the independently established
expected counts described above.

The version 1 payload contains its identity, selection and canonical history.
The descriptor records the same identity and selection, the UTF-8 byte length and
SHA-256 digest of `JSON.stringify(payload)` with no added newline. Field, table,
row and column ordering differences normalize to the same bytes. Transported
effect-set records normalize to selection order. Effect ordinals and selected
materialization order remain significant.

The hash covers the baseline and every selected effect, including intermediate
images. Two histories that reconstruct the same final rows can therefore have
different descriptors. Tagged values stay exact, including TEXT that itself
contains JSON. Reformatting such a TEXT cell changes the hash.

Keep the expected descriptor independently from received payload data.
`requireSharedRecoveryCheckpoint(payload, descriptor, expectedIdentity)` copies
all inputs, checks identity and selection before hashing, then compares byte
length and digest. Input mutation while hashing cannot alter the owned result.
The returned immutable payload and projection are preparation data.

`validateSharedRecoveryCheckpoint` performs those checks before calling a
separate database factory, then runs the isolated SQL validation below. A matching
digest does not establish that SQL constraints or storage classes are valid.
Successful validation leaves no temporary rows or trigger changes behind.

`parseSharedRecoveryCheckpoint` accepts known historical schema descriptors as
metadata. Parsing or requiring an actual history payload accepts only the
current bundled schema. Unknown schema IDs, malformed descriptors and untrusted
accessors are refused.

The descriptor covers this shared row-history payload. Complete action and
execution records, asset manifests and image bytes need their own retained
bindings. Describing received data does not establish a trusted expectation.

## Check shared image coverage

`sharedRecoveryAssetManifest(payload, images)` checks host manifests against a
parsed shared row-history payload. Supply a baseline manifest and an ordered
effect-set manifest list with IDs matching the payload selection. Each entry
contains `id` and `manifest`. `parseSharedRecoveryHistoryImages` returns an
immutable canonical copy of that metadata.

The collector requires every baseline row image and each set's full before and
after image references. Intermediate and deleted values remain required even
when absent from the final projection. Every supplied entry remains in the
combined manifest, including invocation-only requirements in empty effect sets.
Conflicting hashes or lengths under one image name refuse collection.

Obtain manifests from trusted complete history records. The row payload does not
contain invocations or execution records, so this check cannot establish their
coverage or authenticate the supplied manifests. It reads no image bytes. The
Node [saved checkpoint image workflow](recovery-checkpoint-images.md) combines
this check with both saved payloads and protected byte verification.

[Recovery asset checkpoints](recovery-asset-checkpoints.md) bind the supplied
per-record manifests and combined requirements to both exact source descriptors.
Their verification checks both source hashes and exact coverage before returning
owned metadata for later storage.

## Retain trusted shared descriptors

Migration 0028 adds the device-local `local_recovery_shared_history` catalog.
`rememberSharedRecoveryCheckpoint` registers a trusted shared descriptor under
its workspace, device, epoch and checkpoint key. Registration requires an
existing local snapshot descriptor with matching full identity, baseline ID and
ordered effect-set IDs.

Each record retains both the shared descriptor and the exact original local
descriptor. The transaction-bound variant shares a host-owned commit. Both take
the writer lock before reading or inserting a binding. Repeating the same pair
preserves its registration timestamp. Another hash, length, count, selection or
local binding cannot replace it under the same key.

Read helpers return validated immutable metadata without converting timestamps
to JavaScript dates. The table has no foreign keys to shared data or the local
catalog. Removing a local descriptor through external SQL therefore preserves
the shared record as evidence. Reading that record does not authorize loading
its payload.

`validateStoredSharedRecoveryCheckpoint` copies the payload and expected identity
before reading the trusted catalog. It requires the shared record and a live
local descriptor that still matches its retained original. It verifies the
shared digest and validates final rows in a separate empty database. Hashing and
SQL validation run after the source read transaction closes. The helper then
rechecks both bindings before returning.

Missing or replaced records, changed local contents and malformed stored pairs
refuse success. Unrelated registrations and equivalent descriptor JSON
formatting remain allowed. Temporary validation rows are rolled back on either
outcome. These reads provide no installation receipt or activation permission.

Local snapshots capture this sixth local table with exact tagged values. Shared
capture and reconstruction exclude it. JSON version 26 exports both descriptor
catalogs. Formats 7–9 import with an empty shared catalog when it is absent.
Format 26 requires the catalog table. Import validates each retained pair and row identity without
installing history or image files.

Only trusted host capture should register expectations. Receiving a descriptor
with a payload does not make it trusted. Registration stores metadata and does
not retain history files, pin images, enroll identities or publish a bundle.

The Node host now provides [saved shared payloads](shared-recovery-payloads.md)
with immutable file publication, read-only interruption inspection and bounded
reads. Saving and loading preserve the original shared/local binding across SQL
validation and filesystem work. The
[complete bundle workflow](action-history-recovery-bundles.md) publishes this
payload with the complete history.

## Validate in a separate database

Pass a trusted factory that owns a separate empty database and its disposal.
Use the normal migration path to prepare that database. Validation requires
complete bundled migration history with INTEGER timestamps and matching hashes.
Temporary tables, views and triggers are refused, including objects that shadow
canonical names. These checks run before loading rows or removing business
triggers. Refused validation leaves persistent rows, schema and migration evidence
unchanged. It does not apply migrations or repair history.

The validator copies the projection before awaiting the factory. It configures
and verifies foreign keys and recursive triggers, checks the complete canonical
schema and refuses existing application rows, including local rows.

Inside a savepoint, validation temporarily removes the two mutating card
triggers. Table constraints, unique indexes, foreign keys and validation-only
triggers remain active. Rows load in schema order, with parents before children.
Validation checks foreign keys and the final inventory pair invariant, then
reads every shared row through the tagged codec and compares exact values.

Signed 64-bit integers never pass through JavaScript numbers. Finite REAL bits,
TEXT, embedded NULs, leading byte-order marks, blobs, NULLs and historical zero
timestamps remain exact. SQLite affinity changes refuse validation even when
the loaded value satisfies relational constraints. Validation performs no
repair or clock allocation.

Temporary rows and trigger changes roll back before success. The outer
transaction must also commit successfully. The returned immutable projection
authorizes no installation, activation, history publication or local path use.
Failures leave the isolated database's earlier rows and schema intact.

Native and Node WASM tests cover complete targets, malformed transport, SQL
constraints, affinity changes, altered read-back, connection flags, cleanup
failures and failed outer commits. Tests also verify that all 12 shared tables
remain empty and both mutating triggers return after successful validation.

Reconstruction tests also cover selected materialization order, missing and
truncated sets, ordinal gaps, exact before images, composite keys and real
captured cascades. Source rows, local attachments and retained origin history
remain unchanged.

## Continue recovery preparation

[Shared recovery executions](shared-recovery-executions.md) retain selected
scope inputs, generated bindings and row-effect attribution beside the shared
payload. Their content descriptor covers no-op children and invocation-only
image requirements. [Original actions](shared-recovery-actions.md) use a
separate descriptor.

Complete recovery on the originating device also needs the matching
[local recovery snapshot](local-recovery-snapshots.md). Shared-only restoration
and joining another device omit those attachments. Both modes need verified
retained history and required image bytes. Use
[canonical staging](action-history-recovery-staging.md) to install either mode
and [epoch activation](recovery-epoch-activation.md) to admit captured writes.
