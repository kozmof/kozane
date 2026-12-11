# Block writes in a recovered destination

Persist a write block after verifying a staged destination's rows, history,
bookkeeping and images. The block survives new connections and process restarts.
Local observations remain writable while shared application and canonical history
rows are blocked.

## Verify and block the destination

Complete [destination staging](action-history-recovery-staging.md),
[history restoration](recovery-action-history.md) and
[initial bookkeeping](recovery-materialization-installation.md) first. Keep the
destination out of service during those earlier stages. Blocking requires their
exact completed state and does not protect an earlier incomplete staging attempt.

Call the Node helper with the same destination options and independent expectations.

```ts
import {
  blockStagedRecoveryWrites,
} from "./lib/server/recovery-action-history-installation.js";

const blocked = await blockStagedRecoveryWrites({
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
[bundle read limits](recovery-bundles.md#reopen-a-complete-bundle). The source
workspace can be offline. The Node boundary validates staged artifacts, isolated
SQL states, retained destination protection and actual image bytes. It rechecks
file identities and bytes under the writer lock before the block commits.

## Keep shared rows and history blocked

Schema 42 adds the immutable singleton `recovery_write_block` and persistent
guards for inserts, updates and deletes on all twelve shared tables and all five
canonical history tables. The descriptor retains the verified checkpoint,
receiving identity, mode, baseline and ordered selection. Its integer timestamp
is protected without JavaScript number conversion.

An empty block table leaves existing workspace writes unchanged. A committed
block refuses shared and history row changes on every connection. Setting the
history context to restore mode is also blocked. The guards remain effective
when a fresh connection disables foreign keys or recursive triggers. Captured
no-op roots check the block before entering their handlers.

Reads, local taskspace observations and other local metadata remain available.
The block does not freeze local image ownership or physical bytes. Future
activation must verify those requirements again.

The writer requires matching initial bookkeeping, the exact restored ledger and
sequence head and exact reconstructed shared rows. It inserts the block in the
same transaction as the final checks. Exact receipts protect all other managed
rows, every sequence counter and the block's raw descriptor and timestamp through
host verification. Callback refusal, changed evidence and failed commits roll
back the new block and preserve the earlier destination.

## Retry without replacing the block

Matching retries verify current prerequisites and physical evidence again and
return `changed: false`. Receiving local observations remain intact. Changed
shared rows, extra history, conflicting blocking intent, released protection or
damaged images refuse success. SQL guards refuse updates, deletes and replacement
of the blocking record.

The final Node file check can withhold a result after the block commits if
artifact identities change immediately afterward. Revalidate with the same
independent expectations after reviewing the cause. The installer performs no
automatic file repair, owner release or pending filesystem operations.

The block stays outside portable local snapshots, shared projections and version
26 JSON exports. Transported JSON cannot install it in another destination.

## Use the portable boundary

`blockRecoveryWrites(destination, options)` is exported from
`@kozane/core/recovery`. It accepts `RecoveryActionHistoryOptions`, including all
eight contents and optional trusted `verify(tx)` for physical checks. Use the
Node helper for filesystem verification. The immutable
`RecoveryWriteBlockInstallation` includes the verified materialization record
and `changed`.

Read stored intent with `readRecoveryWriteBlock(dbOrTx)`. Reading metadata alone
does not verify current rows or physical bytes. Activation preflight remains
available while blocked through `verifyRecoveryActivation` or the Node helper.

The block alone grants no write authority. Continue with
[captured recovery epoch activation](recovery-epoch-activation.md) to admit
canonical handlers and publication while keeping direct writes blocked. There
is no general unblock API. Default application capture routing remains separate.
