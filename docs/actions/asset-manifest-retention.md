# Local manifest retention

The local manifest ledger protects images for registered owners. Migration 0026
adds `local_asset_manifest` with separate baseline, effect-set, pending-work,
transfer and recovery owners. Owners have opaque IDs assigned by their workflow.
The ledger does not establish workspace or epoch identity or create action logs.

The [local retention policy](action-data-retention.md) keeps recorded history
without automatic expiry. Releasing a manifest owner removes only its image
protection. It does not erase text, history, saved payloads or other owners.

Each owner keeps an immutable version 1 manifest, a state and progress timestamps.
The public core parser and merge helpers validate canonical names, lengths and
SHA-256 hashes. Reservations also check all upload and manifest identity records.
Released owners and completed or abandoned uploads still prevent different bytes
from using the same image name. An owner ID cannot be reused after release.

Reservation, retention and release verify the complete persisted owner row after
database triggers run. The owner, original manifest, state, timestamps and release
decision must match the intended receipt. A changed or missing receipt refuses
publication and rolls back dependent writes in the same transaction.

Each transition also requires every other manifest owner and every upload record
to remain unchanged. Trigger-side additions, removals, releases or metadata edits
refuse publication. Comparisons preserve SQLite storage classes and exact values,
including large integer timestamps, adjacent REAL values, text and blobs.

## Reserve before reading or installing files

`reserveAssetManifest` in `db/api/asset-manifest.ts` commits a pending owner under
the image writer lock. Pending and retained owners both pin every manifest entry.
Reserve known metadata before transferring or verifying bytes, so cleanup cannot
remove a file while a workflow prepares its dependent record. Repeating the same
reservation is idempotent. Missing files do not remove the reservation.

The reservation API does not download, install or inspect files. Callers that
assemble metadata from existing local files must keep writer-lock protection or
another pin until reservation commits. Transfers must keep network work outside
database transactions.

`retainImageManifest` verifies protected local bytes under the writer lock and
marks the owner retained. It accepts live files or the readable image archive.
Unsafe paths, symlinks, missing files and changed bytes refuse verification while
preserving the pending pin. Entries recorded as
[already missing](action-asset-manifests.md#discover-local-image-identities) are skipped. A corrupt live file cannot be hidden by a valid archive
copy. Verification does not move archived files back or change file contents.
Owner metadata must remain unchanged throughout byte verification. First retention
checks the bytes again after publishing the retained state, then verifies the
final owner receipt after the last read. Refused publication preserves the earlier
reservation. Changed disk bytes remain available for review.
The host also checks other owners and uploads across the complete byte-reading
operation. This applies to first retention, matching retries and retained-owner
verification.

Use `retainImageManifestInTx` when a dependent database record must commit with
verification. The caller owns that transaction. Failure rolls back publication
and verification together, preserving the earlier reservation. The database-only
`confirmVerifiedAssetManifestInTx` helper is trusted host bookkeeping and requires
prior verification of protected bytes in that same transaction.

## Release only the owner's protection

`releaseAssetManifest` records an explicit reason and release time without changing
files, the original manifest or prior verification time. Repeating the same
decision is idempotent. Another reason cannot replace it. Owners do not expire
automatically. Release and verification use the same writer lock as installation
and cleanup. Release reasons must contain valid Unicode.

Cleanup combines live card references, unfinished upload pins and all pending or
retained manifest owners. Releasing one owner leaves other owners' protection
intact. Upload abandonment also leaves manifest protection intact, including
protection of matching temporary filenames. Queued deletion remains pending
until every applicable protection is gone. Malformed active manifests refuse
cleanup before filesystem changes.

Workflow transitions can reserve a new owner and release an old one in the same
transaction through the `InTx` helpers. A failed transaction preserves the old
owner and removes the uncommitted new reservation. These APIs do not run cleanup.
Each helper confines its ledger changes to the requested owner. Perform each part
of an intentional transfer through a separate helper call in the same transaction.

## Recovery and current scope

The ledger has no foreign keys to shared data. Shared capture, projection
validation and replacement exclude it and preserve pending, retained and released
owners. Version 26 JSON exports include all owners and decisions, plus local and
shared-history checkpoint descriptor records. Formats 7–9 import with an empty
ledger when it is absent. Format 26 requires the ledger table. Import validates
manifest paths and identity consistency without installing or verifying files.
Image bytes still require a separate backup.

Native and WASM tests cover reservation, release, collision checks, migration
rollback and shared restoration. Node tests cover archived verification,
publication failure, cross-connection locking and cleanup after the final live
reference disappears.
Receipt tests change owner identities, manifests, states, timestamps and decisions
through triggers. Native and Node WASM checks verify rollback of dependent writes
and audit rows. Host tests change owner metadata during byte reads and change live
or archived bytes after retention publication.
Protection checks cover other-owner and upload changes through triggers and host
byte reads. Native and Node WASM tests keep unrelated timestamps exact in every
owner and upload state, including values outside JavaScript's safe integer range.

Production capture uses these APIs through the trusted host publication
boundary. Tests commit baseline and effect-set owners with captured history, verify
actual files before releasing staging protection and preserve that protection
after failed publication. They also verify application upload completion in the
same action transaction. Cleanup contention cannot remove files during handoff.
Restoring an earlier selection leaves owners for deselected origin history intact.

The [local checkpoint asset helper](../recovery/local-recovery-snapshots.md#collect-and-protect-checkpoint-images)
collects requirements from active snapshot records and selected shared-history
manifests. Tests reserve the result under a recovery owner before releasing
earlier pins. Missing required bytes preserve the pending recovery reservation
and prevent successful verification. The helper does not itself publish bundles.
[Complete bundle workflows](../recovery/recovery-bundles.md) combine saved payloads and image
requirements.

The Node
[registered checkpoint image workflow](../recovery/local-recovery-payloads.md#protect-checkpoint-images)
now connects saved payload validation to recovery reservation and verification.
It checks selected baseline and effect-set identities, derives one owner per
catalog key and commits pending protection before reading image bytes. Failed
verification preserves that reservation. The workflow does not retain history
records or publish bundles.

This is a retention mechanism for trusted host workflows. Production action
history and recovery builders register owners through their validated publication
boundaries. Transfer queues remain part of later sync work. Hosts release owners
under their explicit retention policies. Normal service startup now establishes
[mandatory capture](action-workspace-enrollment.md#normal-application-startup).
No end-user manifest commands are added.

The [saved checkpoint image workflow](../recovery/recovery-checkpoint-images.md) also checks
baseline and intermediate row-image coverage against saved shared history. It
validates both local and shared payloads and preserves extra host requirements
from complete invocations. Both payload files and catalog bindings are rechecked
under the image writer lock before reservation and around byte verification.

With `assetMaxBytes`, that workflow loads registered saved manifests and carries
their original asset descriptor through reservation and verification. All three
catalog bindings and saved files are checked under the image lock. Existing
owners remain protected after changed payloads or failed verification, and a
different manifest cannot replace an earlier reservation.
