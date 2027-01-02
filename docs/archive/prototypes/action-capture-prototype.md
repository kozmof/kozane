# Action capture prototype

This document records the retired persistent-capture prototype. The native,
Node WASM and browser gates passed CI for `4572336c`. CL-04 removed
`test-utils/action-capture.ts` and moved its consumers to production enrollment,
canonical history and workspace recovery. Migration 0049 supplies production
capture triggers. The fixed gate commands and suite paths below remain current;
descriptions of prototype tables and APIs are historical.

See [production enrollment](../../actions/action-workspace-enrollment.md),
[history storage](../../actions/action-history-storage.md) and
[workspace recovery](../../actions/action-workspace-recovery.md) for current behavior.

## Run the checks

Run the fixed capture gate on Node libsql.

```sh
pnpm test:capture:native
```

Run the native host checks separately.

```sh
pnpm exec vitest run --config vitest.source.config.ts --maxWorkers=1 \
  packages/kozane/src/lib/server/action-epoch-restart.test.ts \
  packages/kozane/src/lib/server/action-epoch-image-retention.test.ts \
  packages/kozane/src/lib/server/action-initialization.test.ts \
  packages/kozane/src/lib/server/action-history-checkpoint.test.ts \
  packages/kozane/src/lib/server/action-history-checkpoint-store.test.ts \
  packages/kozane/src/lib/server/action-history-checkpoint-payloads.test.ts \
  packages/kozane/src/lib/server/action-history-checkpoint-images.test.ts \
  packages/kozane/src/lib/server/action-history-archive-images.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-bundle.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging-cli.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging-progress.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging-activation.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging-validation.test.ts \
  packages/kozane/src/lib/server/action-history-recovery-staging-capture-crash.test.ts \
  packages/kozane/src/cli/lib/action-history-image-capture.test.ts \
  packages/kozane/src/lib/server/image-crash.test.ts
```

Run the same gate against SQLite WASM in Node.

```sh
pnpm test:capture:wasm
```

Run SQLite WASM in a browser with Chromium installed for Playwright.

```sh
pnpm test:capture:browser
```

All three commands use the same fixed suite inventory from
[`scripts/check-action-capture.mjs`](../../../scripts/check-action-capture.mjs). The
Node WASM and browser gates also require the adapter concurrency suite. Every
required file must run with passing assertions. Failed, skipped, pending, todo,
empty, missing or duplicate suites refuse the gate. Focused tests and command
line filters are refused too.

The gate includes the pure projection and connection checks alongside real
execution and replay transactions. Runtime checks read back `foreign_keys` and
`recursive_triggers`, exercise recursive writes on recycled connections and
refuse disabled foreign keys before handlers run. Disabling recursive triggers
during a handler, completion hook or replay bookkeeping rolls back the action.
The deferred foreign-key case captures a child before its parent, reconstructs
that intermediate state without SQL constraints, then compares the completed
projection with the committed database.

The [verification plan](../../../scripts/verification-plan.mjs) requires the fixed
native inventory within full source coverage and a separate Node WASM gate,
including when browser harnesses are omitted. CI runs four browser capture
partitions alongside package preparation. Each partition installs Chromium before
testing. CI merges eight source coverage shards per Node version before checking
the native inventory and global coverage thresholds. Package and WASM checks run alongside
the source shards. See [parallel CI verification](../../testing/verification.md#parallel-ci-verification).
That CI run closes P2-01. New capture changes still require the browser gate.

These suites cover capture, restoration, checkpoints,
asset history and publication, epochs, upload completion, manifest protection,
local snapshot capture, isolated validation, recovery catalog publication and
reentrant child admission, transaction-bound shared imports and version 3 import
registry compatibility. Root preparation tests also require retained registry
methods and versions across input, entry-hook and handler mutation, single getter
reads and rejection before provider ownership. They also require the portable CLI composition suites
for namespace creation, default selection and deletion, layer movement, layer and
partition lifecycle, scope creation and changes, warp and
inventory creation, warp deletion, inventory rename and deletion,
inventory storage transfers, card creation, card layer and partition assignment, and card
position and text changes, namespace moves, and glue with optional list
alignment. These cover
resolved-reference replay, namespace checks, workspace scope cascades, released
inventory cards, storage placements, glue cleanup, assignment stacking, concrete
position replay, text clocks, inventory refits, generated entity ID replay,
UUIDv7 creation order, additive group expansion, concrete list replay, service
batch limits and guarded rollback. Namespace moves also verify literal legacy
single-name ID bindings and distinct multiple-name bindings in contracts 1, 2
and 3, including reversed read order and exact historical names. Namespace
creation also verifies atomic replay of the namespace, default partition and
default layer identities.
Namespace deletion verifies complete cascades, surviving cross-namespace glue,
global scopes, detached local attachments and exact retained timestamps. Replay
uses full IDs after references change and retains current-default replacement
rules. SQL, local work, capture, allocation and commit failures roll back with
fresh attempts. Native host tests separately verify cleanup across partitions,
foreign image references, archives, retained protection and memory mode.
CLI inventory repair verifies a single version 3 `system.repair` root, including
empty and consistent workspaces. It checks global overlap repair, glue cleanup,
legacy half placements, exact timestamps and local metadata, reversed-read
replay and rollback after SQL, capture and commit failures. It allocates no
entity IDs, child IDs or clock bindings. CLI subprocess tests separately cover
the post-import repair transaction and preservation of committed imports after
repair failure.
The portable layer suite verifies version 3 creation, rename, removal and
reordering roots through the application service adapters. It covers bound IDs,
full-ID replay, exact timestamps, local metadata, no-change update effects,
owned preparation and SQL, capture, allocation and commit rollback. Capture-hook
errors retain their identity even when adapters normalize unique or transient
failures. Native endpoint tests separately verify recording, replies and errors.
The portable partition suite verifies version 3 creation, rename and removal
through the application adapters and the shared service preparation boundary.
It covers bound IDs, exact card reassignment, current-default replay, local
authorities, no-change updates, owned routing and hooks, and SQL, publication,
commit and allocation rollback with fresh attempts. Existing layer checks remain
required. Native endpoint tests separately verify recording, replies and errors.
The portable warp suite verifies version 3 creation, position updates and removal
through the same prepared service boundary. It covers bound IDs, configured
clamping and rounding, destination-context replay, no-change updates, exact
retained rows, local authorities and owned inputs, limits and hooks. SQL,
publication, commit and allocation failures roll back with fresh attempts.
Existing layer and partition suites remain required. Native endpoint tests
separately verify recording, workspace limits, replies and HTTP errors.
The portable inventory suite verifies version 3 creation, updates, removal,
stowing and taking through the same prepared boundary. It covers bound IDs,
configured positions, original nested inputs, destination-context replay,
displaced slots, glue cleanup, card release and exact retained fields and local
authorities. Same-slot stows retain no-effect history, and repeated updates retain
no-change SQL effects. SQL, publication, commit and allocation failures roll back
with fresh attempts. Native endpoint tests separately verify captured requests,
stored replies and HTTP refusals. Existing resource and storage suites remain required.
The portable HTTP glue suite verifies version 3 creation and removal through
the shared service boundary. It covers explicit selection and caller order,
bound group IDs, surviving groups, orphan cleanup, retained card widths and exact
timestamps, local authorities, full-ID replay and no-effect removal history.
SQL, publication, commit and allocation failures restore earlier groups and
memberships with fresh attempts. Existing grouping and storage suites remain
required. Native endpoint tests separately verify capture and cleared-card replies.
The portable HTTP scope suite verifies version 3 creation, rename, board removal,
membership changes and area changes through the shared service boundary. It
covers global creation without namespaces, bound scope and area IDs, retained
card, frame and taskspace references, board-local cleanup, stored-card membership,
area ownership, destination-context clamping and exact retained rows and local
authorities. It checks owned inputs and hooks, getter reads, no-effect history,
no-change SQL effects and SQL, publication, commit and allocation rollback with
fresh attempts. Native endpoint tests separately verify captured requests,
complete area replies and HTTP compatibility.
The portable HTTP namespace creation suite verifies one version 3 root with
bound namespace, default partition and default layer IDs. It checks creation
without existing namespaces, duplicate names, preserved default selection,
original bodies and hooks, getter reads, exact retained shared rows and local
authorities, and replay without new allocations. Missing replay bindings,
identity collisions and SQL or allocation failures restore earlier inserts.
Publication and deferred commit failures also restore local work and history.
Native endpoint tests separately verify captured requests, complete replies,
validation and request fields that do not select recording or defaults.
The portable HTTP card placement suite verifies version 3 position, layer,
partition and front/back stacking roots. It checks clamping and rounding, stored
return positions, destination stacks, tie ordering, exact timestamps, retained
card fields and local authorities, full-ID replay and owned nested inputs and
hooks. No-op layer and edge selections retain no-effect history. Repeated
positions and partitions retain no-change SQL effects. SQL, later-batch,
publication and deferred commit failures roll back with fresh attempts.
Native endpoint tests separately verify captured requests, stored-card positions,
stacking replies and HTTP compatibility.
The portable HTTP card namespace suite verifies one version 3 move root with
full source, destination and card IDs. It checks exact blank and padded names,
matching target reuse, stable multiple-name and legacy bindings, destination
stacking, storage release, glue survival and cleanup, taskspace ownership, scope
memberships, exact timestamps and local authorities. Replay retains identities
after reversed reads and refuses unrecorded allocation paths. SQL, allocation,
later-batch, publication and deferred commit failures roll back with fresh
attempts. Native endpoint tests separately verify captured requests, bound IDs,
matching targets, replies and HTTP compatibility.
The portable HTTP card splitting suite verifies one version 3 squash root with
bound inventory and piece IDs and one nonzero creation clock. It checks complete
replies, ordered pieces, inherited fields and scopes, stacking, canvas occupancy,
destination limits and inventory numbering, glue survival, exact historical
rows, local authorities, replay and owned inputs and hooks. SQL, allocation,
clock, later-batch, publication and deferred commit failures roll back with
fresh attempts. Native endpoint tests separately verify captured requests,
bound identities, the shared clock, complete replies and HTTP compatibility.
The portable HTTP card creation suite verifies one version 3 root with a bound
card ID and creation clock, original bodies, complete replies, scope membership,
automatic storage and destination-context replay. It checks owned inputs and
local callbacks, completion before capture publication, exact historical rows,
opaque upload timestamps and other local authorities. Shared replay leaves
upload bookkeeping untouched. SQL, allocation, clock, local work, publication
and deferred commit failures roll back with fresh attempts. Native endpoint
tests separately verify captured requests, automatic storage, real upload-pin
completion, complete replies and HTTP compatibility.
The portable HTTP card update suite verifies one version 3 root with original
bodies, full namespace and card IDs, complete replies and no entity allocations.
It checks bound text clocks, retained timestamps for unchanged normalized text,
field-only updates without clocks, layer restacking, explicit stacking overrides,
position limits, width clearing, inventory refits and exact neighboring rows.
Owned inputs and local callbacks, upload completion before publication, opaque
pin timestamps, shared-only replay, no-change effects and no-effect history remain
covered. SQL, clock, local work, publication and deferred commit failures roll
back with fresh attempts. Native endpoint tests separately verify captured
requests, refit replies, real upload completion and HTTP compatibility.
The portable taskspace label suite verifies one version 3 rename root with a
bound clock and original input. It checks visibility, no-op timestamps, Unix
epoch clocks, exact local observations, unrelated historical rows, atomic reply
reads, owned preparation and SQL, capture, clock and commit rollback. Shared
replay leaves destination attachments untouched. Native endpoint tests separately
verify queue ordering, editor writes, recording ownership and unchanged files.
Taskspace pruning verifies version 5 without changing contracts 1–4. It covers
unplaced and absent records, workspaces without namespaces, exact historical
rows and local metadata, card-link cleanup, nested replay and refusal of extra
local or namespace fields. SQL, capture and commit failures roll back with fresh
attempts. Separate CLI tests verify retained files and per-record partial progress.
Taskspace reattachment verifies version 6 with contracts 1–5 unchanged. It covers
exact discovered IDs and names, explicit null placement, one creation clock,
epoch zero, local completion before publication, destination-local preservation,
nested replay and refusal of local payloads. SQL, clock, local work, capture and
commit failures roll back with fresh attempts. CLI tests separately cover marker
rewrites, retained files and continued scanning after a failed local update.
Scope creation verifies workspace-wide behavior without namespaces, generated
identity replay and preservation of capture-hook errors even when their SQL
failures report uniqueness conflicts.
Card creation verifies full target ID replay, one recorded creation clock,
atomic scope membership, reference validation before writes and preservation
of exact existing timestamps and local metadata. Creation and text-edit image
cases verify atomic host-local upload completion before capture publication,
owned callbacks, rollback and shared-only replay without completing local pins.
Batch creation verifies contract version 4 without extending contracts 1, 2 or 3.
It checks full target and generated ID replay, inventory numbering, layout,
scope memberships and one shared timestamp across SQL insert chunks. Invalid
fragments, inventory overflow, failed allocations, SQL, capture and commit failures
leave no partial batch. Nested compositions and reversed reads preserve replay.
Card deletion verifies full-ID replay, caller order, glue and scope cleanup,
exact retained timestamps and local metadata. It preserves duplicate, namespace
and size refusals and checks rollback after SQL, local callbacks, capture and
commit failures. Shared replay does not invoke host-local image callbacks.
Separate native host tests cover queued deletion, retained image protection,
last-reference cleanup, memory mode and filesystem failures.
The registry suite also executes public prepared inputs and checks that local
metadata and unrelated export fields stay outside recorded shared envelopes.
Import checks also retain replaced and intermediate images, transfer staging
protection with publication and verify rollback and exact restoration against
retained bytes.
WASM and browser runs also check worker queue and read-snapshot behavior.
The runner selects the adapter explicitly, bounds workers and refuses extra
filters or focused tests. It checks
the test report for every required file and rejects failed, skipped, empty or
missing suites. These commands do not build packages.

Workspace verification checks the native inventory from the full source coverage
report, without running those tests again. The same gate rejects failed, skipped,
empty or missing native suites. Coverage thresholds remain unchanged. Verification
also runs the WASM gate, including preparation with `--skip-browser-tests`.
CI checks the native inventory after merging all eight source coverage shards.
CI runs four browser capture partitions after installing Chromium. Browser package
fixtures build separately for parallel application, client and restoration tests.
Full local release preparation also
runs the browser gate unless browser checks are explicitly skipped.

Native, Node WASM and browser checks passed CI for `4572336c`. Browser runtime
verification continues in CI. Production activation also requires the remaining
integration tasks in the [completion checklist](../../plans/action-stamping-tasks.md).

The test fixture also exercises [durable epoch transitions](prototype-epoch-transitions.md).
Migration progress survives restarts, committed repair is not repeated and
application writes remain blocked until the prepared baseline activates.
These are prototype boundaries without production epoch tables or activation.
Candidate baseline pins now commit before image reads. Exact byte verification,
retained ownership and candidate publication commit together. Native tests cover
cleanup and restart without releasing earlier history owners.

[Initial capture staging](prototype-capture-initialization.md) now uses the same
durable boundary for empty, seeded and populated test databases. It commits guards,
write blocking and pending image protection before candidate validation, then
activates the initial baseline and completes staging in one transaction.
An explicitly requested inventory repair batch commits before validation and
acknowledges completed retries without repeating repair.

## Capture before driver conversion

`packages/core/src/actions/sql-codec.ts` builds SQL expressions for use in persistent
`BEFORE` triggers. Capture uses the actual SQLite storage class. INTEGER values
become decimal strings inside SQLite, preserving the complete signed 64-bit range.
BLOB values become hexadecimal strings.

REAL values are scaled by exact powers of two inside a recursive SQL expression.
The result encodes their binary64 sign, exponent and mantissa directly. The SQL
uses `atan2` to distinguish signed zeros. Both tested engines provide this function.
Provisional images preserve distinct positive and negative infinity bit patterns
for opaque metadata comparisons. Finalization refuses both because non-finite
REAL values remain unsupported by the tagged row codec.
An adapter must provide these SQL operations before it can support this prototype.

TEXT is captured provisionally as hexadecimal UTF-8 bytes. This keeps malformed
UTF-8 and embedded NUL out of driver string conversion. Inside the same write
transaction, `decodeCapturedRow` validates these bytes with a strict UTF-8 decoder
and produces the canonical tagged TEXT value. Leading byte-order marks are
preserved. Invalid bytes abort the transaction without changing the original data.
The fixture finalizes new provisional images into tagged rows before commit.

The `probe_context` and `probe_effect` tables belong only to test databases.
They are not migrations or the production action log format. The fixture and
opt-in action scopes use the shared connection configuration and verification
helpers. Node hosts, the WASM parity adapter and the restoration worker also
configure both flags. Those runtime checks passed the browser CI gate for `4572336c`.

## Business trigger policy

Canonical action capture checks the admitted main-schema business triggers before
installing its temporary capture guards. Business triggers that write rows must
run `AFTER` the original write. Validation-only `BEFORE` guards may abort invalid
writes. The temporary capture guards record row images and ownership separately.

Admission refuses `RAISE(IGNORE)`, `INSERT OR IGNORE`, `UPDATE OR IGNORE`,
replacement writes and trigger UPSERT clauses. SQLite documents
[undefined effects from mutating BEFORE triggers and abandoned writes from RAISE(IGNORE)](https://www.sqlite.org/lang_createtrigger.html#cautions_on_the_use_of_before_triggers).
Normal action inserts also refuse ORM conflict clauses. Final projection checks
roll back unsupported skipped or replacement raw writes with the rest of the root.

The [capture suite](../../../packages/kozane/src/db/api/action-capture.test.ts) varies
capture guard creation and sibling business trigger creation independently. It
checks the full row-image chain through nested inserts, repeated updates and
foreign-key cascades, then reconstructs and installs the exact result. It accepts
either sibling trigger execution order. The
[canonical capture suite](../../../packages/kozane/src/db/api/action-history-capture.test.ts)
also requires rollback of ignored updates and replacement inserts, including
history, ownership markers and temporary capture state. Both suites belong to
every fixed adapter gate.

## Capture real service actions

`packages/kozane/src/test-utils/action-capture.ts` connects persistent capture to
the execution scope's entry, leave and completion hooks. It derives columns and
complete primary keys from all 12 shared application tables. Its baseline
includes populated rows before capture guards are installed. The `capture_*`
tables and guards exist only in test databases.

Entry persists an execution record before SQL and sets the current action marker.
Child exit restores its parent's marker. Execution ordinals count handler entries,
including no-op children. Effect ordinals count every captured row operation across
the whole root. Guards refuse missing or mismatched markers and primary-key changes,
including composite keys.

Completion finalizes provisional images and persists the finalized composition
invocation, execution inputs and generated bindings. It rebuilds the projection
from the original baseline and selected completed runs in persisted materialization
order, then compares every application row before commit. No mutable projection
state advances before commit. A failed
commit or root savepoint leaves no captured run behind, and later groups can use
the persisted history.

The integration tests use the real service registry to exercise every application
table, namespace cascades, inventory placement cleanup, orphan glue cleanup,
parent and child attribution, and zero-effect children. They also cover caught
service errors, malformed trigger-generated text, corrupt before images, phantom
capture from skipped inserts, failed commits and replay root isolation. Later
groups preserve earlier run, execution and effect rows. Local taskspace paths and
observations live in `taskspace_local` after migration 0020 and are excluded from
shared capture and projection validation. Migration 0021 adds
`local_file_operation` with the same exclusion. Shared restoration preserves
pending local operations even when their taskspace and namespace are absent.

The local Node libsql adapter executes transaction commits through the driver's
`executeMultiple` method. In the installed driver, a failed prepared `COMMIT`
retains a database lock after rollback. The exec path avoids that lock. Regression
tests verify rollback, unchanged commit revisions and a successful later write.

## Reconstruct and verify installation

`packages/core/src/actions/projection.ts` creates an unconstrained row projection.
It checks complete rows and primary keys, strictly increasing effect ordinals,
absent keys for inserts, full before images for updates and deletes, and unchanged
primary keys. A failed group leaves the earlier projection unchanged. Applying
selected groups in order creates successive projections without modifying the
baseline or earlier results.

`installationInsert` builds statements that preserve the tagged storage values.
INTEGER values bind as decimal text and are cast inside SQLite. REAL values are
rebuilt from integer mantissas and powers of two. Signed zero uses an explicit SQL
cast because SQLite arithmetic can lose its sign. TEXT and BLOB values bind in
their native forms.

`verifyInstalledRows` compares every loaded row with the target projection. It
checks complete keys, row counts, storage classes and REAL bits. The prototype
rejects installation if column affinity changes a value, and rolls back the
destination. Restoration suppresses capture and mutating business triggers.

The portable
[`action-codec-compatibility.test.ts`](../../../packages/kozane/src/db/api/action-codec-compatibility.test.ts)
records mixed storage classes, reconstructs JSON-transported baseline and effect
rows, then restores both the baseline and the selected history. It checks signed
64-bit limits, unsafe integers, adjacent and subnormal REAL values, NULL, Unicode,
embedded NUL characters and empty and nonempty blobs together. Exact history,
sequence values and opaque local observations survive both restorations.

Malformed retained encodings are refused before a validation database is
allocated. Invalid UTF-8 and non-finite initial values leave application data and
schema unchanged. Initialization tests inject validation adapters that round an
integer, change REAL bits or change a storage class. Read-back refuses each
candidate, leaves the initial baseline and write block in place, and permits
activation after a correct validation retry. Production enrollment remains in
P2-04 and phase 4.

The fixed adapter inventory also requires the tagged row codec and restoration
planning suites. The planner checks the 12 shared application tables and excludes
history, local metadata and recovery authority tables. Those checks passed the
browser CI gate for `4572336c` as part of P2-01.

The corpus includes signed 64-bit limits, integers outside the JavaScript safe
range, integral REAL values, signed zeros, subnormal boundaries, maximum finite
REAL values, deterministic random finite bit patterns, Unicode, embedded NUL,
leading byte-order marks, and empty and nonempty blobs. Other tests cover nested
trigger writes, repeated updates, alternate capture/business trigger creation
orders, parent-first cascade capture, corrupt before images, composite keys,
deferred commit failures and marker cleanup.

The [image-manifest integration](../../actions/action-asset-manifests.md) collects required images
from baseline rows, original invocations and every full before and after image.
The fixture stores baseline rows and their manifest together and commits each
effect-set manifest with its action. Reopening reads stored baseline data rather
than recreating it. Restoration verifies selected manifests and bytes outside
SQLite transactions, then refuses installation if history changed during those
reads. Tests cover deleted intermediate images, failed commits and missing bytes.
The optional `CaptureAssetPublisher` host hook receives each exact manifest and
the capture transaction. Baseline installation calls it before committing guards
and baseline data. Action completion calls it after reconstruction checks and
before committing the completed run. Reopening accepts a new hook explicitly.
The fixture does not persist callbacks or infer a host's ownership policy.

Integration tests use the hook to reserve a local baseline or effect-set owner,
verify live or archived bytes under the writer lock and release the earlier
staging owner. These changes commit with the captured history and shared rows.
Verification, statement and deferred commit failures preserve staging protection
without publishing partial ownership. Application upload completion also rolls
back with a failed captured action. Cleanup from another connection cannot pass
the writer boundary during publication.

Publication also checks a receipt after the host callback finishes. The receipt
requires unchanged capture history, execution metadata, selection, epochs,
migration progress, guards, shared rows and the capture sequence. Tagged reads
preserve exact integers, REAL bits and storage classes. Schema checks include
temporary objects so a callback cannot leave shadow tables behind. Both connection
flags must remain enabled. Callback or ledger-trigger changes roll back the
baseline or action together with ownership transfer and staging release.

Images referenced only by invocations or intermediate row images remain protected
after the final card is deleted. Restoring an earlier selection preserves owners
for all retained origin history, including deselected runs. Production action
routing and automatic owner registration remain pending.

## Validate complete application projections

`actions/restoration-plan.ts` derives a deterministic load order from a trusted
schema manifest and an explicit table selection. It keeps complete composite
primary keys and reverses that order for deletion. It refuses cycles, missing
parents, generated columns and excluded tables that reference restored rows.
The current application schema has an acyclic load order. The plan is internal
and does not authorize live row replacement.

`packages/kozane/src/test-utils/action-validation.ts` loads complete target rows
into a separate, empty test database. It verifies the canonical schema before
loading, requires complete bundled migration history and refuses temporary schema
objects. Restoration refuses a factory that returns its live database handle
before opening a nested validation transaction. The validator suppresses inventory
cleanup and timestamp admission in that isolated transaction so historical rows
retain their values. Table constraints, unique indexes, foreign keys and
inventory pair validation remain active. It also checks the final inventory pair invariant, runs
`foreign_key_check` and compares every loaded row with the target projection.

Tests reconstruct real cascade effects before validation. Intermediate rows stay
in the unconstrained projection. Successful loading preserves historical zero
timestamps, large integers and nonintegral REAL storage without repair. Invalid
foreign keys, NULLs, scope names, inventory pairs and unique slots abort the load.
Affinity changes also abort it, including integral REAL values and signed zero
stored in INTEGER columns. A failed load rolls back rows and trigger removal.
The source database and capture history remain unchanged. Populated or
incompatible validation destinations are refused before loading.

These checks pass on libsql and Node WASM. Epoch selection, production restore
mode and live installation remain pending.

The public core
[shared projection validator](../../recovery/shared-recovery-projections.md) now provides a
separate preparation boundary. It accepts complete tagged target tables and
rolls back temporary rows and trigger changes before returning. The prototype's
validator still retains rows in its test database for installation assertions.
Neither helper activates a workspace or finalizes production history storage.

The public reconstruction helper also accepts the fixture's complete baseline
and selected row effects through its explicit input format. Native and Node WASM
tests compare reconstructed cascade states with live captured rows, validate
the final projection separately and preserve all origin history and local paths.

## Replace populated rows in the fixture

The capture fixture's `restore` method accepts a fresh validation database factory
and an ordered list of captured run IDs. It reconstructs selected complete runs
while holding the destination write transaction, then validates the target in the
separate database before changing destination rows. Missing runs, duplicate
selections and incompatible before images fail before validation begins.

The fixture has an explicit restore mode. Its persistent application guards stay
installed and require an empty action marker in that mode. Restoration suppresses
capture, inventory cleanup and timestamp admission. It deletes children
before parents, inserts parents before children, checks foreign keys and reads
back every row. The selected run list and row replacement commit together after
the context returns to record mode.

Tests restore the baseline and successive cascade states into populated rows.
They preserve historical zero timestamps and all origin invocations, bindings,
execution records and effects without allocating a clock or creating an action.
New actions append to the restored selection while retaining unselected origin
history. Validation errors, installation SQL errors and read-back mismatches
leave rows, selection and markers unchanged. Ordinary unstamped writes remain
refused after success and rollback.

Restoration binds all captured history, schema and migration records before
reading image bytes. It rechecks that binding after taking the writer lock.
Local edits committed during image reads remain current. Validation callbacks
must leave the live source unchanged before replacement starts.

Final checks run after selection installation and marker cleanup. They compare
rows with the owned target, require exact selection positions and preserve all
retained history, capture sequence values, guards and migration records.
All fourteen portable local tables and three destination authority tables remain
unchanged. Local receipts compare SQL storage classes, raw bytes and REAL bits
without decoding observations, including unsafe integers, invalid TEXT bytes,
blobs and non-finite values. Trigger changes during deletion, loading, selection
or cleanup roll back the replacement and permit a clean retry.

This method exists only in test fixtures. It replaces shared taskspace identity
while preserving local metadata for present and absent taskspaces. Restored rows
use the device's current attachment, and fresh validation destinations receive no
source directory attachments. Tests check this alongside exact row installation.
These tests do not establish epoch activation, durable recovery or browser support.

## Remaining activation work

The prototype does not enroll a workspace, install production guards or restore
an epoch. Browser verification, production validation and epoch compatibility,
business invariant coverage and production capture integration remain pending.
Production activation must refuse any unsupported value or failed read-back
comparison. Do not treat passing these fixture checks as permission to enable
stamping on an existing workspace.

HTTP single-card and batch deletion use prepared version 3 roots. See
[HTTP card deletions](../../actions/action-composition.md#http-card-deletions) for ownership,
local image callbacks, replay and rollback behavior. Production capture remains
pending.

The namespace suite also covers prepared outer rename, removal and default
selection. See [namespace administration services](../../actions/action-composition.md#namespace-administration-services)
for retained rows, replay and failure boundaries.

The database-only taskspace suite covers prepared creation, rename and removal
without host attachments. See [database-only taskspace services](../../actions/action-composition.md#database-only-taskspace-services)
for bindings, replay and failure boundaries.

The retained-directory taskspace removal suite covers host target checks and
shared-only replay. See [HTTP taskspace removal with retained directories](../../actions/action-composition.md#http-taskspace-removal-with-retained-directories)
for exact local preservation and rollback checks.

The retained-directory taskspace label suite covers unchanged text, atomic replies
and exact local observations. See [HTTP taskspace labels with retained directories](../../actions/action-composition.md#http-taskspace-labels-with-retained-directories)
for bindings, replay and failure boundaries.

The managed taskspace removal suite covers shared deletion and local confirmation
in one action transaction. See [HTTP managed taskspace deletion](../../actions/action-composition.md#http-managed-taskspace-deletion)
for disk ordering, recovery evidence and shared-only replay.

Reviewed managed removal recovery uses the same portable shared action boundary.
Native host tests cover captured recovery, idempotent retries and competing
confirmation. See [reviewed taskspace removal recovery](../../actions/action-composition.md#reviewed-taskspace-removal-recovery)
for receipt and disk checks.

The managed taskspace rename suite covers bound label clocks and atomic local path
and journal confirmation. See [HTTP managed taskspace rename](../../actions/action-composition.md#http-managed-taskspace-rename)
for disk ordering, recovery evidence and shared-only replay.

Reviewed managed move recovery uses the existing portable rename action boundary.
Native host tests cover captured clocks, atomic path confirmation, failure rollback
and competing confirmation. See [reviewed taskspace move recovery](../../actions/action-composition.md#reviewed-taskspace-move-recovery)
for receipt and disk checks.

The managed taskspace creation suite covers atomic shared identity and local claim
intent before publication, detached result dates and shared-only replay. Native
HTTP and claim tests cover disk ordering and guarded compensation. See
[HTTP taskspace creation and claim compensation](../../actions/action-composition.md#http-taskspace-creation-and-claim-compensation).

The exact taskspace creation suite requires version 7 coverage for scoped and
scope-free names, nested composition and shared-only replay. See
[CLI taskspace creation with exact names](../../actions/action-composition.md#cli-taskspace-creation-with-exact-names).

The namespace seed suite covers atomic initial namespace creation and default
selection for persistent and temporary-memory startup. See
[workspace namespace seeding](../../actions/action-composition.md#workspace-namespace-seeding).

The durable history schema suite checks publication order, root ownership,
immutability, context consistency, conflict refusal, failed commits and upgrades.
The production tables remain separate from the test capture ledger. See
[durable storage](../../actions/action-history-storage.md).

The local, shared and shared-only installation suites require canonical empty
history for fresh staging, preserve destination metadata and test failed upgrades
and commits. These suites also run in the browser capture gate.

The origin writer suite publishes trusted capture receipts into the canonical
history tables. It verifies execution and effect attribution, projection read-back,
exact sequences, local publication receipts and rollback after failed commits.
See [origin publication](../../actions/action-history-storage.md#publish-an-origin).

The later history suite requires rebase and authoritative publication to preserve
original inputs, bindings and sequences. It covers changed and skipped children,
no-effect roots, replay savepoint rollback, failed commits and trusted local
publication. See [later execution sets](../../actions/action-history-storage.md#publish-later-execution-sets).

The automatic history capture suite verifies temporary SQL guards across
all 12 shared tables, handler attribution, exact intermediate images, physical
trigger order and publication into canonical history. It requires rollback and
temporary-object cleanup on failure. See [capture hooks](../../actions/action-history-storage.md#capture-sql-while-handlers-run).

The portable canonical image bridge suite verifies public composition capture,
finalized child-plan validation, invocation and intermediate image selection,
owned catalogs, missing descriptors and released-owner identity collisions.
Separate native filesystem tests run real standalone repair and composition
through the serialized host. They verify retained images after the last live
reference disappears, missing, changed and symlinked bytes, and failed outer
commits. Packed libsql and WASM consumers also exercise the public capture hooks.
See [canonical image capture](../../actions/action-history-storage.md#retain-images-with-canonical-capture).

The canonical reader suite verifies one-snapshot inspection, unchanged database
state, exact first-record sequences and full SQL images, immutable results,
no-effect executions and changed or skipped later children. It refuses pending
sets, missing root executions, malformed metadata, duplicate JSON,
invalid bindings, broken image chains and effect attribution. Packed libsql and
WASM consumers replay a root loaded from canonical history. See
[retained-root reading](../../actions/action-history-storage.md#read-retained-roots).

The canonical checkpoint suite captures local rows, complete selected effects,
actual executions and original records through one snapshot. It checks exact
existing descriptors, counts, order, skipped originals, large sequence strings,
owned inputs and refusal before hashing. Native file tests commit newer history
and local observations during source reads and hashing, then verify complete
old and new snapshots. Packed consumers exercise this public boundary on libsql
and WASM. See [canonical checkpoint capture](../../recovery/recovery-checkpoint-capture.md#capture-from-canonical-action-history).

The complete checkpoint registration suite verifies one-transaction catalog
publication, stored payload verification, matching partial chains, source-binding
conflicts and exact opaque metadata. Trigger tests suppress or change each
registration and alter earlier receipts, shared and local rows, migration
records, context and sequences. Failed commits preserve the source and permit
clean retries. Native file tests verify visibility across commit, matching
concurrent attempts, contention retries and restart. Packed libsql and WASM consumers verify
public registration and the retained four-catalog source chain. See
[checkpoint registration](../../recovery/recovery-checkpoint-capture.md#register-a-complete-checkpoint).

The complete checkpoint payload suite saves and loads all four registered files
with exact contents, independent limits and isolated native or WASM validation.
It verifies existing-loader compatibility, immutable matching retries, retained
prefixes and temporary evidence, failed commits, source changes, file and
workspace replacement and complete refusal when any file is missing. This Node
host suite runs separately from browser capture checks. See
[complete checkpoint payloads](../../recovery/action-history-checkpoint-payloads.md).

The portable checkpoint asset suite derives exact baseline, selected-set and
combined requirements from verified canonical sources. It covers transient
effects, changed actual inputs, skipped originals, active local pins, inactive
identity collisions, missing descriptors and caller mutation while hashing.
Packed consumers verify the public recovery export on libsql and WASM. The
separate Node image suite saves all sources and manifests, commits pending
protection before prior transfer release, verifies cleanup protection and
retains pending owners after missing-byte and failed-commit refusals. See
[canonical checkpoint images](../../recovery/action-history-checkpoint-images.md).

The portable archive suite captures broader originals and explicitly selected
independent runs together with the current checkpoint. It covers unselected
roots, changed and skipped inputs, zero-effect runs, exact large sequences,
caller mutation, incomplete inventories, changed provenance or counts, invalid
before-states, pending history and read cleanup failures. Existing archive
verification and isolated SQL endpoint validation accept the results. Separate
Node file tests verify one snapshot across competing commits and hashing after
read completion. Packed libsql and WASM consumers use the public capture API.
See [canonical archive capture](../../recovery/action-history-archives.md).

The portable archive asset suite derives current and broader manifests from all
six verified sources. It checks independent per-run requirements, superseded
transient images, unselected inputs, skipped originals, active local pins, exact
unions, immutable identity collisions, changed contents and expectations, caller
mutation and baseline-only or empty run selections. Packed consumers verify the
public helper and existing broader manifest verification on libsql and WASM.
Separate Node tests reopen all eight saved files, transfer image protection
before cleanup and preserve pending owners after missing-byte and failed-commit
refusals. See [canonical archive images](../../recovery/action-history-archive-images.md).

The portable canonical bundle suite prepares the eight-source index and checks
owned immutable source parsing, getter refusal and separate authentication.
Packed public libsql and WASM consumers verify the same index chain. The Node
assembly suite saves all eight payloads, publishes and reopens the bundle,
retains archived-only images through transfer release and cleanup, and verifies
matching retries. It covers changed source hashes, all nine read limits, invalid
archived SQL endpoints, directory and file replacement, changed catalogs,
interrupted prefixes, temporary evidence, missing images, failed publication
commits and final verification failures. See
[complete canonical bundle assembly](../../recovery/action-history-recovery-bundles.md).

The Node staging suite coordinates complete and shared-only recovery from real
canonical bundles. It checks exact shared integers and local observations,
independent receiving identities, protected archived images, nine retained
artifacts and completed retries without source access. It also checks partial
row retries, image conflicts, failed retention commits, changed source file and
catalog bindings, temporary destination evidence, eager input ownership, all
nine read limits and separate validation factories. A WASM destination and WASM
validation databases use the same staged artifact workflow. See
[canonical destination staging](../../recovery/action-history-recovery-staging.md).

The portable history restoration suite installs complete origins, archived runs
and exact unsafe sequence integers into both staging modes. It checks rollback,
conflicting ledgers, retained image authority, validation failures and retries
that preserve later captured history and receiving edits. The Node staging suite
also restores history after the source goes offline and refuses changed artifact
identities and protected image bytes. See
[canonical history restoration](../../recovery/recovery-action-history.md).

The same portable recovery suite covers persistent write blocks in complete and
shared-only destinations, SQL refusal, captured no-op entry, local observations,
conflicting intent and callback and commit rollback. Node artifact tests verify
the guards from fresh processes with foreign keys and recursive triggers disabled
and refuse changed protected bytes before blocking. See
[recovery write blocking](../../recovery/recovery-write-block.md).

Canonical capture tests also check persistent root and child ownership, publication
phase, cleanup and rejection of pre-existing or forged runtime markers. The
packed libsql and WASM consumers observe the publication scope and verify that
it is cleared after successful capture. See
[transaction-owned capture scope](../../actions/action-capture-scope.md).
