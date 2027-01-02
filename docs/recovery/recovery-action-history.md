# Restore canonical history in a staged destination

Restore archived originals and sealed runs after staging the destination rows,
images and bundle files. The installer preserves the staged application state
and local observations. It does not execute action handlers.

## Restore from destination artifacts

Complete [canonical destination staging](action-history-recovery-staging.md)
first. Keep the independently trusted bundle descriptor, originating identity,
receiving identity and explicit mode used for staging.

Call the Node host installer with the destination database and root.

```ts
import { installStagedRecoveryActionHistory } from "./lib/server/recovery-action-history-installation.js";

const installed = await installStagedRecoveryActionHistory({
  db: destination,
  root: destinationRoot,
  checkpoint,
  expected: originatingIdentity,
  destinationExpected,
  mode: "shared-only",
  createValidationDatabase,
  ...readLimits,
});
```

The options use `StagedRecoveryBundleOptions`. Supply all nine positive safe
read limits from the [bundle loader](recovery-bundles.md#reopen-a-complete-bundle).
The factory owns separate empty databases with the bundled migrations and their
disposal. Returning the live destination is refused. The source workspace can
be offline.

The host authenticates all nine destination files, every nested source binding,
isolated SQL states, retained destination image protection and actual image
bytes. It retains directory and artifact file identities throughout validation.
Before commit, it verifies the files, protection and image bytes again under the
destination writer lock. Matching bytes in a replaced artifact are refused.

## Require restorable origins

Every root in the original-action archive must have exactly one complete origin
in the run archive. That origin must execute every archived original with its
first-recorded input and child bindings. Originals in one root must share the
recorded device and clock. Selected and archived runs must satisfy the existing
bundle, attribution and SQL endpoint checks.

An archive can be valid for retention while lacking these origins. Such a bundle
cannot restore canonical history. The installer refuses it before allocating SQL
validation databases and leaves the staged artifacts intact.

Before writing live history, validation reconstructs every archived run's before
and after states in isolated databases. It also inserts the complete proposed
ledger into an empty validation database, seals every set through the normal SQL
constraints and reads every root through the canonical reader. A savepoint rolls
back these temporary rows. Exact history and sequence receipts, schema and
connection checks verify cleanup before the live writer starts.

## Preserve exact history and receiving data

The live transaction requires matching complete or shared-only staging metadata
and the exact retained destination image owner. It temporarily enters restore
mode, installs originals, executions and attributed effects, seals all sets and
returns the context to record mode. Rows and sequence changes commit together.

Original sequence values remain decimal strings until SQL integer insertion.
The action sequence high-water mark becomes the largest restored sequence.
The bundle does not export a source sequence counter beyond its selected
original inventory.

Tagged effects preserve storage classes, values, row keys, ordinals and action
attribution. Recovery payloads canonicalize tagged object fields. Internal SQL
JSON strings are re-encoded from those payloads, so their field order can differ
from the original database's internal effect JSON.

Exact receipts protect application rows, local observations, catalogs, staging
metadata, image ownership and unrelated sequence counters. Host callback
changes, invalid history, SQL failures and failed commits roll back the whole
ledger attempt. Existing staged rows, files and protection remain available for
a fresh explicit retry.

The immutable result includes the staging identity, `changed`, `rootIds`,
`effectSetIds`, `selectedEffectSetIds`, `actionCount`, `executionCount` and
`effectCount`. Selected IDs describe the bundle and do not create persistent
selection authority.

## Acknowledge matching retries

A matching retry rechecks every expected sealed SQL row and the action sequence
high-water mark. It returns `changed: false` without allocating core ledger
validation databases. Later appended history, application edits and local edits
remain intact. A partially matching or conflicting populated ledger is refused
rather than merged.

The Node host still loads and validates the complete destination artifact set on
every retry. Missing files, changed images or released protection refuse success.
Its final file identity check can withhold the host result after the ledger has
committed if evidence changes immediately afterward. Retry with the same trusted
expectations after review. Matching rows acknowledge the earlier commit without
inserting duplicates. The installer does not repair files or release owners.

## Inspect the restored materialization

Call `inspectRecoveryMaterialization(destination, options)` from
`@kozane/core/recovery` with the same independently trusted bundle expectations
and eight contents. Its `RecoveryMaterializationOptions` omit the writer
callback. Supplying that callback at runtime is refused.

The inspector authenticates the bundle before opening one destination read
snapshot. It requires matching staging metadata, retained image ownership,
every expected restored SQL row and a valid action sequence high-water mark.
It reads all archived roots through the canonical reader, reconstructs the
selected shared projection and compares its exact tagged rows with the current
shared tables. Changed shared rows refuse the inspection. Receiving local
observations remain independent of the shared projection.

The immutable `RecoveryMaterializationInspection` contains the staging identity
and an `ActionHistoryCheckpointSelection` in `selection`. The selection retains
the original baseline, selected set order, root IDs, effect counts and execution
counts. Superseded runs and unselected roots stay archived without joining that
selection. The inspector performs no SQL writes, handler execution or validation
database allocation.

This is a snapshot for preparing persistent bookkeeping. It does not persist a
selection or authorize activation, and later writes can invalidate it. Physical
artifact checks remain the host's responsibility. Revalidate all authority and
rows under the transaction that eventually installs bookkeeping or activates
the destination.

## Use the portable core boundary

`installRecoveryActionHistory` is exported from `@kozane/core/recovery`, together
with `RecoveryActionHistoryOptions`, `RecoveryActionHistoryInstallation` and
`RecoveryActionHistoryError`. Pass the destination, a separate validation
database factory and an options object containing `index`, `checkpoint`,
`expected`, `destinationExpected`, `mode` and all eight `contents`.

The core owns and freezes source payloads and expectations before hashing. It
authenticates contents and staged SQL authority but cannot inspect physical
files. A trusted host can supply `verify(tx)` to check physical artifacts under
the live writer lock. Core receipts recheck history, protected rows, schema,
connection flags and sequences after that callback. Use the Node installer for
filesystem verification.

History restoration adds no separate history installation receipt. Existing
staging metadata binds the bundle and receiving identity. Continue with
[initial materialization bookkeeping](recovery-materialization-installation.md)
to persist the verified baseline and selection under schema 41, then use
[captured epoch activation](recovery-epoch-activation.md) for guarded writes.
Managed services capture automatically after activation.
