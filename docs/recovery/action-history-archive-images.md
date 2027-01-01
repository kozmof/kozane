# Protect images from canonical archives

`describeActionHistoryArchiveAssets` derives current and broader image manifests
from six verified checkpoint and archive sources. It returns the existing
version 1 asset payloads without SQL or filesystem access. Import the helper
from `@kozane/core/recovery`.

First [capture canonical archives](action-history-archives.md) with trusted
inventories and independent run baselines. Keep all six descriptors under host
control. Supply the captured contents and a catalog of immutable image names,
byte lengths and SHA-256 hashes.

```ts
import { describeActionHistoryArchiveAssets } from "@kozane/core/recovery";

const assets = await describeActionHistoryArchiveAssets(
  {
    localSnapshot: captured.local.snapshot,
    sharedHistory: captured.shared.payload,
    executions: captured.executions.payload,
    actions: captured.actions.payload,
    checkpoints: {
      local: captured.local.checkpoint,
      shared: captured.shared.checkpoint,
      executions: captured.executions.checkpoint,
      actions: captured.actions.checkpoint,
    },
    actionArchive: captured.actionArchive.payload,
    runArchive: captured.runArchive.payload,
    actionArchiveCheckpoint: captured.actionArchive.checkpoint,
    runArchiveCheckpoint: captured.runArchive.checkpoint,
  },
  imageCatalog,
);
```

The same `ActionHistoryArchiveAssetSources` can use saved payloads and descriptors
verified by their registered loaders. Source payload claims alone do not establish
expectations. Both archive descriptors must retain the exact current source chain.

## Keep independent requirements

The immutable result has `currentAssets` and `runAssets`. Each contains its
existing `payload` and `checkpoint`. The current result matches
`describeActionHistoryCheckpointAssets` for the same four current sources and
catalog.

| Result                    | Required image references                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| Current assets            | Current baseline, selected effects and inputs, current originals and active local requirements |
| Each archived baseline    | All TEXT image references in that run's complete before-state                                  |
| Each archived effect set  | Full before and after row images plus actual root and child inputs                             |
| `originalImages`          | Every input in the broader original archive, including unselected roots and skipped children   |
| Broader combined manifest | Exact union of current assets, all archived run manifests and `originalImages`                 |

Original inputs remain required when no archived run executes them. An empty
run inventory may still produce a nonempty broader manifest. Baseline-only
current checkpoints also retain all requested broader requirements. Opaque
clock and device metadata are not interpreted as original input references.

The producer copies every source, expectation and catalog entry before hashing
yields. It verifies all six contents, nested bindings and existing per-record
coverage rules. Missing descriptors cause failure. Immutable identity checks
include released local owners and completed uploads even when they no longer
require bytes. Unrelated catalog entries are omitted from both results.

## Save and protect the bytes

Register the six captured descriptors and save their payloads through the
[current checkpoint](action-history-checkpoint-payloads.md),
[action archive](shared-recovery-action-archive-payloads.md) and
[run archive](shared-recovery-run-archive-payloads.md) workflows. Those loaders
also validate exact SQL states in independent databases. The manifest producer
does not allocate validation databases or install rows.

Register `assets.currentAssets.checkpoint` with `rememberRecoveryAssetCheckpoint`
and `assets.runAssets.checkpoint` with `rememberRunArchiveAssetCheckpoint`. Await
the owning commits before saving the asset files.

Use the existing Node helpers with host-owned read limits.

```ts
const imageOptions = {
  root,
  db,
  expected: expectedIdentity,
  createValidationDatabase,
  localMaxBytes,
  sharedMaxBytes,
  executionMaxBytes,
  actionMaxBytes,
  assetMaxBytes,
  actionArchiveMaxBytes,
  runArchiveMaxBytes,
  runAssetMaxBytes,
};
await saveRegisteredRecoveryAssetPayload({
  ...imageOptions,
  input: assets.currentAssets.payload,
});
await saveRegisteredRunArchiveAssetPayload({
  ...imageOptions,
  input: assets.runAssets.payload,
});
const reserved = await reserveRegisteredRecoveryCheckpointImages(imageOptions);

// Release a prior transfer owner only after the broader reservation commits.
await releaseAssetManifest(db, priorTransferOwner, "Broader recovery reservation committed");
const retained = await retainRegisteredRecoveryCheckpointImages(imageOptions);
```

All eight limits must be positive safe integers. Make the first image reservation
with all eight limits. An existing current-only reservation cannot expand under
the same checkpoint key. Use a fresh checkpoint identity when changing immutable
requirements. The helpers never release prior owners automatically.

Reservation commits pending protection before image reads. Cleanup honors this
owner after earlier transfer protection is released. Missing or changed bytes
and failed final commits keep the pending owner for an explicit retry. Native
integration checks reopen all eight saved payloads and verify superseded and
unselected images through cleanup and refused retention.

See [saved broader manifests](run-archive-asset-payloads.md) and
[broader image protection](recovery-checkpoint-images.md#check-saved-broader-run-images)
for file, archive and retry rules. This workflow covers the trusted archive
inventory. Continue with
[complete bundle assembly](action-history-recovery-bundles.md) to save all eight
registered payloads and publish a verified index. Then use
[canonical staging](action-history-recovery-staging.md) and
[epoch activation](recovery-epoch-activation.md) in the receiving workspace.
