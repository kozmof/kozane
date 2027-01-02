# Install initial recovery bookkeeping

Persist the recovered baseline and ordered effect-set selection after restoring
canonical history. The record describes the initial recovery state and survives
later receiving edits. It grants no epoch or write authority.

## Install from staged destination artifacts

Complete [destination staging](action-history-recovery-staging.md) and
[canonical history restoration](recovery-action-history.md) first. Use the same
independently trusted descriptor, originating identity, receiving identity and
explicit mode throughout.

Call the Node installer with the destination database and root.

```ts
import { installStagedRecoveryMaterialization } from "./lib/server/recovery-action-history-installation.js";

const installed = await installStagedRecoveryMaterialization({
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

The options use `StagedRecoveryBundleOptions`, including all nine positive safe
[bundle read limits](recovery-bundles.md#reopen-a-complete-bundle). The validation
factory owns separate empty databases with the bundled migrations and their
disposal. The originating workspace can be offline.

The Node boundary reloads and validates the complete staged bundle on every
attempt. It binds directory and artifact identities, verifies isolated SQL
states and requires retained destination image protection. It rechecks all nine
files and actual image bytes under the destination writer lock before commit.
Changed artifacts, released protection and missing images refuse success.

## Commit the initial selection once

Schema 41 adds `recovery_materialization_installation`. Its immutable singleton
contains a version 1 descriptor and an integer installation timestamp. The
descriptor records the bundle checkpoint, receiving identity, staging mode,
baseline projection and ordered selected sets with root IDs and independent
effect and execution counts. Archived unselected roots and superseded runs
remain outside that selection. A baseline-only selection remains empty.

The installer owns all source payloads and expectations before hashing. It
authenticates the complete bundle, requires matching staging and retained image
authority and verifies every expected restored history row and the action
sequence high-water mark. Every archived root passes the canonical reader.
Before first installation, current shared rows must exactly match the selected
projection reconstructed from the original baseline and full effects.

Preflight uses one read snapshot. The writer repeats these checks after acquiring
the installation lock and inserts the complete descriptor atomically. Exact SQL
receipts protect application rows, local observations, history, migration records,
catalogs, image owners and every sequence counter. A final raw receipt also
protects the descriptor and exact installation timestamp through host callbacks.
Schema and connection checks run before commit.

Invalid history, changed shared rows, conflicting descriptors, callback refusal,
protected-row changes and failed commits leave the earlier destination intact.
Retry explicitly with the same expectations after correcting the cause.

## Preserve later edits on matching retries

An existing matching descriptor acknowledges initial installation with
`changed: false`. It still requires matching staging authority, retained image
protection and the expected restored history. The Node host still validates
physical artifacts and images. Later shared rows and local observations are
preserved without replaying the original projection or updating the record.

The initial record does not describe the destination's current materialization
after later changes. Use [materialization inspection](recovery-action-history.md#inspect-the-restored-materialization)
to compare current shared rows with the original bundle. Inspection refuses
changed shared rows even when the initial installation record still matches.

SQL constraints refuse updates, deletes and replacement of the singleton.
Schema upgrades preserve existing application and history rows and start without
initial materialization authority. The record stays outside portable local
snapshots, shared projections and version 26 JSON exports. JSON imports preserve
an existing destination record and cannot transport one into another destination.

## Verify current activation prerequisites

Call `verifyStagedRecoveryActivation` from the same Node module with the same
destination options after bookkeeping installation. The originating workspace
can remain offline. The helper reloads all nine artifacts, validates isolated
SQL states and verifies physical images before entering the destination writer.

The preflight requires matching installed bookkeeping and the exact original
ledger, including every archived run and the restored action sequence head.
It reconstructs the selected shared projection and compares current SQL rows.
Later appended history, including no-effect runs, refuses verification even
when an installation retry can still acknowledge its original record. Later
shared edits also refuse verification. Existing local observations remain intact.

Under the writer lock, the host verifies file identities, retained image
protection and actual bytes again. Exact SQL receipts protect every managed
table and sequence counter through that callback. Callback changes or refusal,
schema changes and failed transaction completion withhold the result. The
preflight creates no installation record or activation marker.

The portable `verifyRecoveryActivation(destination, options)` uses
`RecoveryActionHistoryOptions` and returns an immutable
`RecoveryMaterializationRecord` after transaction completion. It authenticates
the eight contents and SQL state. Supply trusted `verify(tx)` for host physical
checks, or use the Node helper for filesystem verification.

The result describes the checked snapshot. Later SQL writes, image changes or
owner release can invalidate it.
[Captured recovery activation](recovery-epoch-activation.md) repeats the checks
inside the transaction that grants authority. Use
[durable recovery write blocking](recovery-write-block.md) to hold a completed
destination afterward. After activation, managed services capture automatically,
and an
[epoch transition](../actions/action-workspace-recovery.md#capture-and-publish-a-complete-bundle)
can adopt the recovery.

## Use the portable boundary

`installRecoveryMaterialization(destination, options)` is exported from
`@kozane/core/recovery`. It accepts `RecoveryActionHistoryOptions`, including all
eight contents and optional trusted `verify(tx)` for physical checks under the
writer lock. The portable installer needs no validation database factory because
the migrated destination already contains the staged projection and restored
ledger. Physical verification remains the host's responsibility.

The immutable `RecoveryMaterializationInstallation` contains the version 1
`RecoveryMaterializationRecord` and `changed`. Read stored metadata with
`readRecoveryMaterializationInstallation(dbOrTx)`. Reading metadata alone does
not authenticate current rows, physical bytes or activation authority.

The final Node file check can withhold success after a committed record if
artifact identities change immediately afterward. A matching retry acknowledges
that commit after fresh verification. No installer repairs files, releases image
owners, repeats pending filesystem operations or activates writes. Mutable sync
selections belong to the [later sync work](../plans/action-sync-tasks.md).
