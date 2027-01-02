# Assemble a canonical recovery bundle

The Node host can save all eight registered canonical payloads and publish their
verified bundle index through one workflow. Use
`saveRegisteredActionHistoryRecoveryBundle` in
`lib/server/action-history-recovery-bundle.ts`.

First [capture canonical archives](action-history-archives.md) and
[derive current and broader image requirements](action-history-archive-images.md).
Establish the baseline and required root, action and run inventories under host
authority. Keep existing upload or transfer pins throughout assembly.

## Prepare and register the contents

Own the eight original contents and describe their index through the public
recovery entry.

```ts
import { parseRecoveryBundleSources, describeRecoveryBundleIndex } from "@kozane/core/recovery";

const contents = parseRecoveryBundleSources({
  localSnapshot: captured.local.snapshot,
  sharedHistory: captured.shared.payload,
  executions: captured.executions.payload,
  originalActions: captured.actions.payload,
  actionArchive: captured.actionArchive.payload,
  runArchive: captured.runArchive.payload,
  currentAssets: assets.currentAssets.payload,
  runAssets: assets.runAssets.payload,
});
const bundle = await describeRecoveryBundleIndex(assets.runAssets.checkpoint, contents);
```

`parseRecoveryBundleSources` copies and freezes the closed eight-field inventory.
It refuses accessors without invoking them. Structural parsing does not
authenticate contents or establish a publication receipt. Index preparation
verifies source contents and image coverage against their trusted descriptors.
Preserve `bundle.checkpoint` independently before starting file work.

Register the [four current checkpoint descriptors](recovery-checkpoint-capture.md#register-a-complete-checkpoint),
the [action archive](shared-recovery-action-archives.md#retain-trusted-archive-descriptors),
the [run archive](shared-recovery-run-archives.md#retain-trusted-run-descriptors),
the [current assets](recovery-asset-checkpoints.md) and
the [broader run assets](run-archive-asset-checkpoints.md#retain-trusted-descriptors).
All eight catalogs must retain the same source chain. Await every owning commit
before assembly. The workflow requires these existing registrations.

## Save and publish

Supply the independently chosen identity, bundle expectation, original contents,
workspace root and validation factory. All nine read limits must be positive
safe integers chosen by the host. `maxBytes` bounds the final index read.

```ts
const saved = await saveRegisteredActionHistoryRecoveryBundle({
  root,
  db,
  expected: expectedIdentity,
  checkpoint: bundle.checkpoint,
  input: bundle.index,
  contents,
  localMaxBytes,
  sharedMaxBytes,
  executionMaxBytes,
  actionMaxBytes,
  actionArchiveMaxBytes,
  runArchiveMaxBytes,
  assetMaxBytes,
  runAssetMaxBytes,
  maxBytes: indexMaxBytes,
  createValidationDatabase,
});
```

The factory owns separate empty canonical validation databases and their
disposal. Returning the catalog database is refused. Native and WASM validation
follow the existing payload validators. The workflow performs no handler replay
or row installation.

Inputs, identity, limits, path and factory are captured before asynchronous work.
Workspace and recovery directory identities are bound before hashing. The helper
checks all eight source hashes and index contents before SQL validation or file
publication. It then validates the local snapshot, current shared projection
and every archived run's full before and after state in isolated databases.

Before saving a new prefix, every expected payload and index path must be absent
or contain matching final bytes with no temporary evidence. Publication follows
dependency order.

1. Save the four current payloads through the complete checkpoint workflow.
2. Save the action archive and run archive.
3. Save current assets and broader run assets.
4. Publish the index through the existing complete bundle publisher.
5. Reopen the complete bundle through the registered loader.

All eight catalog expectations are checked around every phase. The workflow
retains file identities as matching files are verified and rechecks them through
completion. Matching-byte replacement, changed directories, changed bindings or
failed final revalidation withhold success.

Image reservation commits before physical image reads in the publisher. The
index becomes usable only with complete source files and matching retained image
protection. Keep prior pins until the assembly result returns, then explicitly
release owners whose other obligations are complete. Earlier owners are never
released automatically. Cleanup continues to protect superseded effects and
unselected original inputs through the retained recovery owner.

## Read the receipt and retry

The immutable result has three fields.

| Field         | Contents                                                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publication` | Existing publisher receipt with `path`, `index`, `checkpoint`, image `owner` and index `changed` flag                                                            |
| `payloads`    | Eight immutable `{ path, changed }` receipts keyed by `local`, `shared`, `executions`, `actions`, `actionArchive`, `runArchive`, `currentAssets` and `runAssets` |
| `contents`    | All eight payloads reopened and verified by the final registered loader                                                                                          |

`publication.changed` reports index publication only. Each payload reports its
own new file. A matching complete retry leaves every flag false.

Failures preserve matching completed prefixes, prior image pins and temporary
evidence. A missing archived image can leave all eight payloads saved with a
pending recovery owner. A failed publication commit can also leave a matching
candidate index. A final read failure may leave retained protection and a valid
index while withholding the assembly result.

Retry explicitly with the original independent expectation and unchanged
contents after correcting the cause. Matching final files are verified and
reused. Temporary evidence, conflicting bytes and unsafe paths still require
review through the existing per-role inspection helpers. The workflow never
retries callbacks, overwrites evidence or removes interruption files.

Use [published bundle loading](recovery-bundles.md#reopen-a-complete-bundle)
again when completeness must be established. Continue with
[canonical destination staging](action-history-recovery-staging.md) to
coordinate one-time rows, protected images and retained artifacts under an
explicit mode. Then use [epoch activation](recovery-epoch-activation.md) to
record the initial bookkeeping and admit captured writes.
