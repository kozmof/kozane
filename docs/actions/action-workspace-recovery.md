# Recover an action workspace

Production workspaces can stage a populated baseline, restore a selected history
and resume an interrupted epoch change. Migration 0048 adds the tables for
baselines, ordered selections, run contexts and maintenance progress. Normal
application startup uses these boundaries for initial enrollment. Restoration
remains explicitly requested.

Import the portable functions below from `@kozane/core/recovery`. The host owns
workspace and device identities, image catalogs, physical image readers and the
lifetime of isolated validation databases. Use fresh database connections to
resume after a restart.

## Initialize a populated workspace

Start with the bundled schema and complete migration history. Choose a fresh
initialization ID and epoch identity. Request inventory repair before staging if
it is needed.

```ts
const staged = await stageActionWorkspaceInitialization(
  db,
  { id: initializationId, identity, repair: "inventories" },
  catalog,
);
await repairActionWorkspaceInitialization(db, staged.request);
await prepareActionWorkspaceBaseline(
  db,
  staged.request,
  createValidationDatabase,
  catalog,
  readAsset,
);
await activateActionWorkspaceBaseline(db, staged.request, readAsset);
```

Omit `repair` and its repair call when no repair was requested. Staging owns the
request and captures provisional rows and image requirements under the writer
lock. It commits pending image protection and durable write blocking together.
Raw shared writes, ordinary services, no-op actions and captured entry stay
blocked across other connections and database reopen.

Repair runs in the pinned migration batch. Its rows, progress and mode cleanup
commit together. A matching committed retry does not call repair again. It does
not create action history or normalize historical card timestamps. Local paths,
operation journals, uploads and earlier image owners remain intact.

Preparation commits candidate image protection before physical reads or isolated
SQL validation. Validation checks the canonical schema, migration history, table
constraints, foreign keys, inventory invariants and exact tagged read-back. It
suppresses mutating business triggers and timestamp admission during exact loads.
Unsupported encodings, storage-class changes, changed REAL bits and cyclic load
schemas refuse validation.

Final preparation rechecks live rows, source history, authority, image bytes and
pin state under the writer lock before retaining the candidate. Activation
rechecks that evidence and atomically selects the baseline and enrollment. A
failed validation or commit leaves writes blocked and protection available for
inspection. A matching completed retry preserves later actions and reviewed
retention decisions.

`inspectActionWorkspaceTransition` reads progress without changing connection
flags, reading image bytes or allocating validation databases. Pending phases
report `repair-pending`, `validation-pending` or `activation-pending`. Completed
transitions report `active`.

The managed Node helper `initializeManagedActionWorkspace` joins these steps for
an opened `.kozane/kozane.db`. It binds the database and directory file identities,
uses the trusted catalog and checks live or retained image bytes. It refuses
symbolic links, changed files and outstanding upload evidence. The host still
owns the validation database factory.

For required images whose identities have not yet been recorded, trusted hosts can
use `stageActionWorkspaceInitializationWithAssets` or
`beginActionWorkspaceEpochTransitionWithAssets`. The callback receives the owning
transaction and immutable required names. It discovers bytes while that writer
lock is held. Staging refuses changed rows, authority or connection flags and
commits the complete image reservation with the blocked transition. Matching
retries reuse the original catalog without rediscovery.

The shipping Node startup follows this path automatically. It supplies a temporary
validation database and closes it after activation or failure. Its automatic
transitions have stable stored requests. `kozane db migrate` explicitly resumes
those requests after inspection. An interrupted explicit restoration keeps its
separate recovery workflow.

## Restore an ordered selection

Read the current materialization or retain an earlier trusted selection. Stage
that selection against the same workspace and epoch.

```ts
const selection = await readActionWorkspaceMaterialization(db, identity);
// Retain selection independently before subsequent writes.
const staged = await stageActionWorkspaceRestoration(
  db,
  { id: restorationId, identity, selection },
  catalog,
);
await prepareActionWorkspaceBaseline(
  db,
  staged.request,
  createValidationDatabase,
  catalog,
  readAsset,
);
await activateActionWorkspaceBaseline(db, staged.request, readAsset);
```

The selection names the exact baseline and complete effect sets in
materialization order. Resolution reads retained canonical history, checks counts
and reconstructs every full before image. It refuses another baseline, epoch or
schema, incomplete sets and conflicting images before installing shared rows.

Activation enters trusted restore mode while guards remain installed. It
suppresses capture, inventory cleanup and timestamp admission, deletes shared
rows in reverse dependency order and installs exact tagged values. It then
replaces the ordered selection and completes the transition in the same commit.
Local metadata, logs, original actions, unselected runs and archived baselines
remain unchanged.

SQLite maintains indexes and foreign-key structures during installation. Every
relational business row belongs to the exact shared projection. Restoration
does not run inventory repair or reinterpret those rows as derived data.
Explicit repair belongs to a recorded action or a separately requested epoch
batch.

For reconciliation that already owns a transaction, call
`installActionWorkspaceRestorationInTx(tx, staged.request, readAsset)` after
preparation. It uses the same checks and a savepoint. Failure rolls back that
replacement before rejecting. A later parent failure rolls back replacement,
selection and progress together. Local work already owned by the parent remains
part of its transaction. The [later sync work](../plans/action-sync-tasks.md)
will connect to this boundary.

## Change epochs with restartable batches

Choose the ordered batch inventory before beginning the transition.

```ts
const staged = await beginActionWorkspaceEpochTransition(
  db,
  { id: transitionId, source: identity, epochId: nextEpochId, batches: batchIds },
  catalog,
);
await runActionWorkspaceMigrationBatch(db, staged.request, 0, migrateFirstBatch);
```

Only the next uncommitted batch can run. Matching earlier retries acknowledge
durable progress without invoking the callback. The callback runs inside the
owning write transaction and trusted migrate mode. Schema, rows, migration
history, progress and mode cleanup share the commit. The bundled schema and its
guards must be present when the batch completes. The callback must preserve the
exact transition progress and owning boundary rows; publication refuses changes
instead of overwriting them. A callback, guard, validation
or commit failure rolls back the batch.

After all batches complete, prepare and activate the target baseline with the
same functions used for initialization. Earlier baselines and canonical history
stay retained. The new epoch starts with an empty materialization selection.
Source-epoch actions cannot be selected against its baseline.

Action epochs start at schema 49. Future upgrades from supported enrolled schemas
remain blocked until a new epoch baseline is validated and activated. Supply the
independently trusted source identity to the transition. Development epochs before
49 and unsupported row encodings refuse admission, including when resuming pending
maintenance. Recreate development databases enrolled at those intermediate epochs.
Schema labels do not authorize arbitrary layouts or historical loads.

## Capture and publish a complete bundle

`captureActionWorkspaceCheckpoint` captures matching local rows and selected
shared history. `captureActionWorkspaceArchives` also includes every original
root and complete run retained in the active epoch. Both obtain their selection
from durable authority in one consistent read transaction. Content hashing starts
after successful read completion.

Each production capture stores its original materialization context with the
completed effect set. A run created after an earlier restoration therefore keeps
its actual before-state. Broader archives preserve unselected runs and their
independent contexts. Restored bundles install verified contexts with their
canonical ledger, so subsequent backups retain them too.

Run contexts use three local formats. Version 1 stores a complete selection.
Version 2 stores the explicit baseline of an imported run. Version 3 links to a
run on an earlier root in the same epoch. Capture writes a link only when the
parent's recorded selection matches the entire prefix before the last selected
run. Otherwise it writes a complete version 1 selection.

During export, the reader reconstructs each linked selection in order and checks
its digest against the expanded selection, including the baseline and execution
counts. It applies the parent run once and shares the result across branches.
Existing records stay intact. Use a version 3 capable reader to export a workspace
after it receives linked contexts. The exported bundle format stays the same.

`describeActionWorkspaceRecoveryBundle` joins those contents with trusted image
requirements and the existing complete bundle format. It performs no file writes
or owner releases. Local snapshots include local recovery evidence. Shared
restoration continues to exclude source-device directory attachments and pending
filesystem operations.

The managed Node workflow separates capture from publication.
These helpers live in the server's
[workspace recovery host](../../packages/kozane/src/lib/server/workspace-recovery.ts).

```ts
const prepared = await prepareManagedWorkspaceRecoveryBundle({
  db,
  identity,
  checkpointId,
  catalog,
});
const saved = await publishManagedWorkspaceRecoveryBundle(db, prepared, createValidationDatabase);
```

Keep the immutable plan for publication retries. Recapturing would include local
catalog and ownership changes made by publication itself. Registration, saved
payloads and image protection use the existing recovery protocols. The index
publishes only after every required payload and image verifies. Earlier owners
are retained, and interrupted or conflicting evidence is preserved. After
restart, use the registered payload and staged bundle readers with independently
retained expectations. No retry repairs or replaces conflicting files.

Complete and shared-only recovery destinations acquire automatic managed service
capture after epoch activation. Before activation, services and raw writes remain
blocked by staging authority. Subsequent checkpoints derive their materialization
from recovery authority and include newly captured runs.
An epoch transition can adopt an activated recovery into normal workspace
authority. It retains the old recovery receipts and materialization as an immutable
archive, validates a new baseline and starts a fresh ordered selection. Ordinary
services and stamped imports then preserve that archived authority.

## Verification

The [portable enrollment and recovery checks](../../packages/kozane/src/db/api/action-workspace-enrollment.test.ts)
run in the fixed native, Node WASM and browser inventories. They cover populated
initialization, explicit repair, historical timestamps, exact ordered replacement,
parent rollback, epoch changes, refusal of intermediate epochs, complete branch archives and
damaged metadata.

The [managed host checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
exercise real files, independent connections, reopen, missing or changed images,
retention through cleanup and complete publication retries. The
[recovery integration checks](../../packages/kozane/src/action-workspace-recovery.integration.test.ts)
cover activation, subsequent capture, epoch adoption and stamped CLI imports.
Native subprocess checks kill writers before
and after staging, batch, reservation, preparation and activation commits. Fresh
connections verify integrity, guards, progress and a successful explicit retry.

The [codec compatibility checks](../../packages/kozane/src/db/api/action-codec-compatibility.test.ts)
and [restoration plan checks](../../packages/kozane/src/services/action-restoration-plan.test.ts)
cover exact storage classes, REAL bits, malformed rows and unsupported dependency
graphs. Packed consumers exercise the retained compatibility corpus against the
bundled schema. Browser runtime verification remains part of the fixed adapter
and restoration CI gates.
