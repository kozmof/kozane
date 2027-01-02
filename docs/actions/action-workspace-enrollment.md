# Enroll an action workspace

Normal CLI and server startup enroll migrated local workspaces before shared
writes. Enrollment binds a workspace, device and epoch to a validated shared
baseline. Action enrollment starts at schema 49. Earlier migrations remain
bundled so existing unenrolled databases can upgrade.

## Normal application startup

`kozane init` activates an empty baseline before recording its namespace seed.
Opening an existing workspace captures its exact populated baseline without
implicit repair. Startup discovers baseline image identities and reserves their
protection under the same writer lock. It validates the rows and physical image
bytes before activating enrollment. Identity remains stable across connections
and restarts.

The server uses `getServiceDb`. CLI writers use `openServiceDb`, including configured
local database paths. Both establish enrollment and bind the native capture host
before returning the database. Explicit memory sessions also capture their shared
writes. Their existing memory controls prevent image cleanup from changing the
persistent workspace.
Managed adapters refuse writes without a capture host or enrollment and reject
caller-supplied recording overrides. Managed JSON imports require the same host
and preserve destination-local rows. They never fall back to local replacement.
Read-only diagnostics and static prerendering use their separate readers and do
not create enrollment in the source database.

Failed initialization preserves its committed transition and image reservations.
Reopening does not resume it automatically. Shared writes remain blocked. Inspect
the failure and image evidence, then run `kozane db migrate` to resume the exact
reservation. This also applies when the bundled SQL migrations are already current.
Changed bytes cannot replace the recorded hashes. Future upgrades from supported
enrolled epochs require explicit migration and retain their original ledger.
Enrollment and activated recovery from development schemas before 49 are refused
without changing their rows or authority. Recreate development databases enrolled
at those removed intermediate epochs. Unenrolled main schema 19 and supported
0.1.0 release-candidate databases still migrate to schema 49.

The [startup checks](../../packages/kozane/src/lib/server/workspace-startup.test.ts)
cover populated initialization, stable identities, baseline images, interruption,
custom files, cached server connections, memory sessions and refusal of unsupported
epochs. Separate [released-schema upgrade checks](../../packages/kozane/src/cli/lib/released-schema-upgrade.test.ts)
migrate copies of the four 0.1.0 release-candidate cohorts and compare their stored
rows and original migration history. These checks leave retained files and the
corpus compatibility gate unchanged.
The [CLI checks](../../packages/kozane/src/cli/db.e2e.test.ts) verify captured seeding
and mandatory guards through the real entry point.

## Enroll before shared rows exist

For an embedding that owns its database adapter, import
`enrollEmptyActionWorkspace` and `readActionWorkspaceEnrollment` from
`@kozane/core/actions`. Start with a migrated database with no shared rows, prior
action history, recovery activation or active capture state.

```ts
const identity = { workspaceId, deviceId, epochId };
const enrollment = await enrollEmptyActionWorkspace(db, identity);
const current = await readActionWorkspaceEnrollment(db);
```

Enrollment owns identity values before asynchronous work. One transaction checks
the canonical schema, migration history, trigger policy and connection flags, then
commits enrollment, its immutable empty baseline and retained image owner. The
baseline hash binds canonical UTF-8 `[]` bytes. The schema and encoding versions
identify the shared row format. Later epoch activation can replace enrollment
authority through the [workspace recovery protocol](action-workspace-recovery.md).

Matching retries acknowledge the original enrollment, including after later
captured actions. Different identities refuse enrollment. Populated databases
refuse enrollment without changing their rows or history. An enrollment commit
failure leaves the workspace unenrolled and permits a fresh attempt.

## Capture enrolled writes

Include the expected workspace ID with the existing history capture metadata.
Use fresh hooks and bindings for each attempt.

```ts
const capture = createActionHistoryCaptureHooks({
  workspaceId,
  deviceId,
  epochId,
  schemaVersion,
  id: effectSetId,
  source: "origin",
  hlc,
});
```

Pass those hooks to the action group or
[recording session](action-execution-scopes.md). Entry requires matching workspace,
device, epoch and schema authority before a handler runs. Enrolled normal
workspaces currently accept origin capture. Rebase and authoritative application
belong to the later reconciliation boundary.

Persistent `BEFORE` guards cover inserts, updates and deletes on all twelve shared
tables. They require the owning handler scope and matching enrolled metadata.
Raw shared writes fail before, between and after captured roots. Context modes
alone grant no restore or migration authority. Guards remain effective across
other connections and database reopen. Device-local metadata remains outside
shared capture and enrollment authority stays outside portable snapshots.

Transaction-bound shared services require their owning captured handler after
enrollment. This includes no-effect operations, which have no row writes for SQL
guards to reject. A group without capture hooks cannot run those services. Caught
admission failures still fail the root and roll back its earlier work. Nested
services use the current child's captured scope and return to the parent's scope
when the child finishes. Local taskspace paths and observations remain writable
outside shared capture. Low-level unenrolled and historical adapters retain their
explicit integration behavior. Shipping service openers establish enrollment first.

Migration 0049 installs persistent capture triggers and transaction buffers.
Canonical completion clears buffer rows and durable ownership markers after
publishing the root and complete effects in the same transaction.
Callback or commit failures roll back rows, history and markers together. The
[portable enrollment suite](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts)
runs in every fixed adapter gate. The
[native host suite](../../packages/kozane/src/lib/server/action-workspace-enrollment.test.ts)
covers independent connections, reopen and a driver commit rejection.

## Capture an enrolled checkpoint

Import `readActionWorkspaceMaterialization` and `captureActionWorkspaceCheckpoint`
from `@kozane/core/recovery`. Supply the independently trusted enrollment identity
and a checkpoint ID.

```ts
const selected = await readActionWorkspaceMaterialization(db, identity);
const captured = await captureActionWorkspaceCheckpoint(db, identity, checkpointId);
```

The reader derives its baseline and ordered applied selection from durable epoch
authority, including roots with no row changes. It checks device, epoch and schema
identity and obtains execution and effect counts from complete canonical history.
The epoch ID names a normal workspace baseline. Recovered workspaces retain their
verified recovery baseline identity. Callers cannot supply a different selection
or reorder the roots through this reader.

Reconstruction checks each full before image from the selected baseline. Tagged
read-back must match every live shared row, including storage classes and exact
REAL values. Active capture, recovery authority, unsupported schema, incomplete
history and changed rows refuse inspection. The reader also accepts an existing
read transaction and changes no connection flags or rows.

Checkpoint capture reads the selection, local rows, shared effects, executions and
original actions in one snapshot. Content hashes start after successful read
completion. Returned descriptors use the existing recovery formats. Later service
actions extend subsequent checkpoints, including after the database reopens.

Populated initialization, selected restoration and epoch replacement use the
[workspace recovery protocol](action-workspace-recovery.md). Checkpoint capture
does not publish recovery files, reserve additional image protection or authorize
restoration. Retain the required history and images when assembling a complete
recovery bundle.

The [portable enrollment checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts)
cover exact sequence values beyond JavaScript's safe integer range, no-op roots,
local Unicode and NUL values, identity mismatches, damaged before images and failed
read completion. The
[managed service checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
capture production service history across database reopen.

## Guard shared record writers

After enrollment, every exported shared record writer requires the owning
captured handler. This includes namespace, partition, layer, scope, scope-area,
warp, card, inventory, membership, glue and compound operations. It also applies to operations that
return without changing rows, such as removing a missing scope from a namespace.
Admission runs before the writer validates input or returns early. Caught admission
and validation failures still roll back the owning action and its earlier writes.

Use the managed Node resource services below for ordinary application writes.
Portable hosts dispatch the matching action kind through a
[captured composition](core-write-boundaries.md#compose-shared-writes). Database
convenience methods do not open a captured action automatically. Unenrolled and
historical databases keep ordinary record behavior.

Layer, partition and inventory creation retain their allocation paths before admission yields.
The [enrollment checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts)
account for every shared writer and its public barrel aliases. They cover uncaptured
transactions, caught failures, no-effect actions, rollback and retry on every
adapter. The [production source audit](../../packages/kozane/src/action-production-routing.test.ts)
also follows indirect record writes and checks application action producers.

## Capture Node resource services

The server and CLI workspace commands automatically enroll and record resource
service calls on `<root>/.kozane/kozane.db`. Namespace, layer, card
and other resource service calls no longer need supplied recording hooks on those
connections. Each successful root publishes complete
history and a retained effect-set image manifest in the same transaction, including
roots that change no rows.

The server uses `getServiceDb` and workspace commands use `openServiceDb` to install
the native host. The low-level database opener records file identities without
depending on server services.

The host discovers image requirements from invocations and complete effects. It
retains image protection together with card upload completion. A failed handler,
image check, local completion or commit rolls back rows, history, manifests and
upload completion together. Existing upload pins and changed files remain available
for inspection and retry. The database file and managed directories must still
match the identities captured when the connection opened.
The workspace root, managed directory and database file must not be symbolic links.

The host allocates `node-service-v1:<milliseconds>:<counter>` clock metadata under
the writer lock. It advances from the last committed clock for that device and
epoch, including across connections and restarts. Backwards or unchanged wall time
increments the exact decimal counter. Other hosts' clock strings remain opaque.
Malformed metadata using this host's prefix refuses new automatic captures.

Explicit recording hooks retain their existing authority and publication duties.
Embeddings using raw database handles or portable adapters still supply trusted
capture explicitly. Custom local files opened through the shipping service
constructor use mandatory enrollment and the configured workspace's image root.
The [Node host tests](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
cover automatic routing, image handoff, clock ordering, owned inputs, rollback and
workspace replacement.

## Capture CLI action roots

CLI workspace commands establish enrollment and use the same native host for
prepared action roots. Reference resolution runs inside the root transaction.
Compositions publish their finalized child list, generated bindings and complete
effects together. Standalone inventory repair, taskspace prune and taskspace
reattach publish their own roots through this boundary.

Local deletion and taskspace observation callbacks remain in the owning
transaction. Image verification, retained manifests and upload completion commit
with history. Failure rolls back the complete operation and preserves earlier
pins and files for inspection and retry. Explicit CLI recording hooks continue
to own publication when supplied.

The [managed CLI tests](../../packages/kozane/src/cli/enrolled-actions.e2e.test.ts)
cover the consolidated contract, finalized compositions, image deletion,
upload handoff, local observations, repair retries and fresh CLI processes.

## Capture JSON imports

JSON imports accept formats 7, 8, 9 and 26. Formats 10–25 were unreleased and are
refused before opening the destination. Formats 7–9 retain their inline taskspace
path and observation conversion. Format 26 requires all current tables and
columns, including nullable journal abandonment fields. A missing field is not
treated as an empty catalog or a null value in a current dump.

`kozane db import` enrolls the destination and uses the managed host. It
validates and owns the dump before opening the database, then stages and verifies
incoming image requirements before shared replacement. The command records import
and inventory repair as ordered children of one composition. A repair or commit
failure rolls back shared rows, history, upload completion and the image handoff.

Enrolled imports preserve destination-local paths, pending file operations,
recovery records and installation authority. Incoming local rows stay outside
the recorded action. The import attaches an incoming taskspace directory only when
the taskspace is part of the import, has no local row or pending file operation,
and no other taskspace uses the same path. It reports all other incoming local rows
as ignored. No application path replaces local rows. Conversion tests use a test-only setup that refuses managed
connections and enrolled databases.

An import may hold up to 5,000,000 values and 134,217,728 UTF-16 string units.
Other actions keep the limits of 100,000 values and 8,388,608 string units.
`kozane db export` warns when its file exceeds the import limits.

Successful capture retains a complete effect-set manifest, including images from
deleted destination rows, before releasing the import staging owner. Failed
execution retains staging committed before the root. Changed files and earlier
pins remain available for inspection. A fresh import attempt uses a new root and
does not release protection from earlier failed attempts.

`importDbJson` retains its table-count result and records a standalone import by
default. The CLI requests inventory repair through `importDbJsonWithResult` and
reports its result after the combined group commits. Backups, path permissions
and limit warnings still apply. The
[managed import tests](../../packages/kozane/src/cli/enrolled-import.e2e.test.ts)
cover real CLI execution, local preservation, owned inputs, image changes,
workspace replacement and rollback after repair, publication and commit failures.

## Capture taskspace directory claims

Managed enrolled workspaces record shared taskspace creation before claiming a
directory. Scope-free and exact-name claims use version 1 `taskspaces.createExact`.
Claims with a validated name and scope use version 1 `taskspaces.create`. Both
commit the shared identity, complete history, retained image protection and pending
local claim intent together before touching the directory.

Directory confirmation updates only the receiving device's attachment and journal.
It does not add a shared action. If claiming fails, compensation records a separate
version 1 `taskspaces.remove` root after checking that the shared identity and local
intent still match. Existing files and the failed pending intent remain available
for inspection. Later shared edits prevent compensation from removing that identity.

A failed intent, image publication or creation commit rolls back the complete root
before directory work. Exact-name creation owns its input and completion callback
before capture admission. Explicit recording hooks continue to own publication.
The [native host tests](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
cover claims, compensation, image changes, rollback, retry and unenrolled behavior.
The [portable exact creation checks](../../packages/kozane/src/db/api/taskspace-exact-creation-action.test.ts)
cover the versioned action and replay contract.

## Production verification

P3 routing passed required CI at `46d79087`. Its production boundaries and checks
are recorded at the [P3 checkpoint](action-stamping-production-routing.md).
Default startup joins seeded and populated initialization to the validated
[workspace recovery boundaries](action-workspace-recovery.md). Image publication
uses the [serialized host boundary](action-history-storage.md#retain-images-with-canonical-capture).
The [filesystem verification](../filesystem/action-filesystem-coverage.md#production-assets-and-cleanup)
records production crash and cleanup evidence. The
[completion checklist](../plans/action-stamping-tasks.md) tracks CI and PR review.
