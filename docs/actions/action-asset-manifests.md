# Image manifests for retained action data

The internal `packages/core/src/actions/asset-manifest.ts` module collects image
requirements and verifies their bytes. It supports baseline and effect-set builders
without choosing a filesystem adapter or changing application rows.

`baselineAssetNames` scans every TEXT cell in tagged baseline rows for exact
`kozane-image:/api/images/<name>` references. This conservative scan includes
hidden and inventory cards. It ignores embedded URLs, external images, blobs and
ordinary text. `effectAssetNames` scans original invocations, child inputs and
every full before and after image. An intermediate or deleted image remains
required even when the final database contains no reference to it. Invalid row
encodings and non-JSON invocation data are refused.

Both collectors return sorted, distinct workspace-relative names under
`.kozane/assets/images/`. Names use the existing image-reference grammar. Paths
that escape that directory, unsupported extensions and absolute names are refused.

## Build and verify a manifest

`buildAssetManifest` accepts required names and a host reader that returns bytes.
The reader may resolve live or retained files. The builder reads each distinct name
once and returns only after all required assets are available. Missing assets or
unsupported byte lengths reject the build. It does not return a partial manifest.

Version 1 entries contain these fields.

| Field        | Meaning                                                       |
| ------------ | ------------------------------------------------------------- |
| `name`       | Workspace-relative image path                                 |
| `byteLength` | Integer length from 1 byte through `IMAGE_MAX_BYTES`          |
| `sha256`     | SHA-256 digest of the bytes, encoded as lowercase hexadecimal |

The builder uses Web Crypto and copies read buffers before hashing. It verifies
byte identity rather than image syntax. Upload validation remains responsible for
checking file formats. `parseAssetManifest` validates the version, exact object
shape, names, lengths and hashes. It rejects duplicate names and accessors without
invoking serialization hooks. Parsing returns immutable copies in canonical name
order, so JSON serialization is independent of input field and entry order.

`verifyAssetManifest` first checks exact coverage against independently collected
requirements. It then reads and checks every length and hash. Missing, extra or
corrupt assets prevent successful verification. The required names and manifest
fields are copied before awaiting host reads.

`mergeAssetManifests` combines requirements from retained baselines and history.
An identical entry may appear in several source manifests. Different lengths or
hashes under one name are refused because image names identify immutable bytes.

`selectAssetManifest` chooses the exact required subset of a staged catalog and
refuses missing entries. It validates and copies metadata without reading files.
The host must verify and protect the catalog's bytes before entering a database
action. Selection alone does not establish that the files are available.

## Stage existing import images

The internal Node helper `lib/server/shared-import-images.ts` prepares a version 3
shared import and protects its incoming images. Pass the shared table map, root
action ID and workspace root to `stageSharedImportImages`. Supply an image catalog
when expected identities are already known. It owns the shared input and required
names before yielding and selects only required entries from a supplied catalog.
The immutable result includes the prepared input, selected manifest and owner.

With a supplied catalog, the helper commits a `pending-work` manifest reservation
before reading image bytes. Its owner ID binds the root action ID and complete
prepared shared input.
It then verifies existing live or archived bytes and retains the owner under the
image writer lock. It refuses changed reservation metadata and workspace root
replacement during verification. It does not install files or execute the import.

Live and archived byte verification binds the opened descriptor to path receipts
before and after reading. Size, inode, modification time or change time changes
refuse publication even when the read buffer matches the expected hash. Native
import tests change bytes after EOF during the final check after staging release.
The refusal rolls back import rows, history and ownership together, preserves the
retained staging owner and leaves newer files available for review.

Evidence checks retain one resolved workspace and the identities of every managed
parent directory across live and archived reads. Changed directories, symlinks
or workspace aliases refuse publication. A live entry appearing during an archive
read also refuses publication. Native tests verify complete import and ownership
rollback, preserve newer paths and bytes, and retry after explicit path review.

After a reservation commits, failed byte verification leaves it protected for
review or retry. Matching retries reuse the reservation and verify the bytes
again, including after reopening the database. Cleanup preserves both pending
and retained staging owners. Explicit release ends their protection and prevents
reuse of that owner.

### Discover local image identities

Omit `catalog` to derive identities from current local image files. Discovery
holds the image writer lock while observing every required file and committing
the complete pending manifest. Cleanup and other writers cannot remove an
unprotected filename during that interval. Contention returns a transient database
failure for an explicit retry.

The discovery reader opens bounded regular files and hashes their bytes through
an owned descriptor. It checks the descriptor, current path and managed parent
directories before accepting the observation. Replacement, growth, truncation,
mtime or ctime changes and symlinked paths refuse discovery. An archived file is
used when its live filename is absent. Handles close on success and failure.

Incomplete discovery or a failed reservation commit rolls back the new owner.
Once the pending manifest commits, the normal retention phase verifies its bytes
again. A failed verification or retention commit preserves that pending owner.
Image-free imports reserve an empty manifest without creating image directories.

Existing reservations supply their original expected identities on retry,
including after database reopen. Changed disk bytes cannot replace those recorded
hashes through discovery, and released owner IDs remain closed. Reservation also
checks every earlier upload and manifest identity for filename collisions.
Opaque receipt checks preserve existing owners and uploads across observation.

The JSON staging bridge uses this same optional-catalog behavior. Native tests
cover descriptor races, cleanup contention before reservation, archived bytes,
failed commits, exact historical protection and capture execution without a
supplied catalog. Managed CLI imports use this bridge through the
[stamped import boundary](action-workspace-enrollment.md#capture-json-imports).

## Publish staged import images

`publishSharedImportImagesInTx` transfers a staged import's protection to an
effect-set owner inside the caller's transaction. Use it from a trusted capture
publication hook for that staged input. Pass the exact effect-set ID and complete
manifest produced by capture, and commit history in the same transaction.
The helper does not execute imports or publish history itself.

Publication checks the staged input and owner identity, exact incoming coverage
and the retained staging reservation. The captured manifest must include every
incoming entry with identical length and hash. It can also include replaced and
intermediate row images required by captured history. Even an empty import can
retain images from removed rows.

Under the image writer lock, the helper reserves the effect-set owner and verifies
the complete manifest before retaining it. It then releases staging protection,
verifies all bytes again and checks both final receipts. Changed workspace roots,
staging evidence, release triggers or files refuse publication. A failed statement,
later publication callback or commit rolls back the handoff with the import and
history, preserving earlier staging protection and newer disk contents.

Node tests exercise real version 3 imports, database reopen, cleanup and history
restoration with actual files. Enrolled managed CLI imports publish these owners
inside their captured root transaction.

The opt-in [staged JSON runner](action-execution-scopes.md#run-staged-json-imports-through-capture)
requires this handoff during its capture completion hook. It binds publication
to the declared effect set and transaction, settles pending publication before
rollback and verifies final protection receipts before commit.
An explicitly requested inventory repair joins the import in one captured
composition. Protection is checked against the root receipt across both children,
and failed repair leaves the staging owner retained.
Native process tests kill staged JSON imports across reservation, verification,
child execution, handoff and commit. Reopened databases preserve pending or
retained protection, exact local metadata and the committed history boundary.
Queued deletion and cleanup preserve both incoming and replaced image files.

## Current integration

Normal managed workspaces retain manifests for production baselines and effect
sets. [Default startup](action-workspace-enrollment.md#normal-application-startup)
discovers baseline images under the writer lock. Workspace initialization reserves baseline
protection before physical verification and retains it through activation. Failed
preparation or activation keeps the earlier protection. Removing the last live
reference does not release the baseline owner.

The native service host discovers metadata under the image writer lock.
`createActionHistoryImageCapture` collects required images from the root and
descendant invocations and every full before and after row image. Capture then
publishes the exact manifest with its effect-set owner. This includes empty
manifests and requirements found only in an invocation or intermediate row image.
Names keep their recorded length and hash across retries and later owners.

`runWithCapturedActionImages` joins shared rows, canonical history, manifest
retention and upload completion in one transaction. Staged imports transfer their
earlier protection in that same transaction. Failed publication or commit rolls
back completion and handoff while preserving previously committed staging pins.
Retained owners continue to protect unselected history. Recovery publication
registers separate owners for required checkpoint and archive images.

The [managed service checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
exercise baseline retention, real image writes, upload completion and refusal of
changed bytes. The [portable capture checks](../../packages/kozane/src/lib/server/action-history-image-capture.portable.test.ts)
cover invocation-only, intermediate and empty requirements. The
[staged publication checks](../../packages/kozane/src/lib/server/shared-import-image-publication.test.ts)
exercise protection handoff, rollback, cleanup contention and newer file evidence.
The [production crash checks](../../packages/kozane/src/lib/server/managed-image-crash.test.ts)
kill real managed service processes before file creation, after installation and
on both sides of the action commit. Reopen preserves upload pins or the committed
card, complete history and retained manifest together. Deleting the final live
reference keeps both creation and deletion images protected by history.

The [cleanup checks](../filesystem/action-filesystem-coverage.md#production-assets-and-cleanup)
cover durable deletion requests, changed bytes and newer files. Shipping service
constructors establish mandatory enrollment before returning. The
[completion checklist](../plans/action-stamping-tasks.md) tracks the CI and PR gate.

## Prototype checks

The capture prototype stores tagged baseline rows, their encoding version and
their manifest together in `capture_baseline`. Action completion attaches a
manifest to `capture_run` in the same transaction as the shared changes, finalized
effects, invocations and materialization selection. A completed run requires a
manifest, including an explicit empty manifest when no images are needed.

Pass a staged catalog to `installCapturePrototype` or an individual `hooks` call.
Completion chooses only the required entries and refuses missing metadata. It
also rejects name collisions with the baseline or any retained completed run,
including runs outside the current materialization selection. Statement and
commit failures roll back the action and manifest together.

`openCapturePrototype` reopens the stored baseline without reinstalling guards.
Reconstruction reads the baseline and selected history from SQL. It independently
collects required names and checks each attached manifest for exact coverage.
Unsupported encodings and incomplete metadata prevent reconstruction.

Restoration requires a host asset reader when selected data needs images. It
checks all selected manifests and bytes before creating the validation database
or replacing rows. Host reads run outside SQLite transactions. Before installing
rows, it rechecks the stored baseline, history and current selection. Changes
during asset preparation refuse installation and preserve the newer state.
Assets used only by unselected history are not required for that restoration.

Native and WASM tests retain an image updated and deleted in one action, plus an
image referenced only by its invocation. Other tests cover reopening history,
failed manifest commits, missing or corrupt bytes, changed catalogs and concurrent
history changes. Failed verification preserves rows, local metadata and selection.

The fixture's optional `CaptureAssetPublisher` hook publishes host bookkeeping
inside baseline installation or action completion. It receives the exact attached
manifest and the caller's transaction. The host integration tests reserve and
verify a ledger owner before releasing the staging owner in that transaction.
Failures roll back history, shared rows, upload completion and ownership transfer
together. The earlier staging reservation remains available for review.

Node tests use actual files and cleanup queues. They verify intermediate, deleted
and invocation-only requirements after the last live reference disappears and
after history is deselected. Native and WASM tests also cover atomic metadata
publication and deferred commit failure. Deselection preserves ownership because
the original history remains retained.

These capture tables and guards exist only in test databases. The separate
[local manifest ledger](asset-manifest-retention.md) now provides durable owner
reservations and cleanup protection. The public core entry exports manifest
parsing and merging for host bookkeeping. Local upload reservation also uses
[staging pins](../filesystem/image-upload-staging.md).

Production hosts use the separate enrollment and history boundaries described
above. The prototype remains an adapter verification fixture. Hosts must protect
files across collection, reading and publication. Verification alone does not
provide that protection.
