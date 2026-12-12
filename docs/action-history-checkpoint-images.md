# Protect images from a canonical checkpoint

Derive image requirements from the four verified checkpoint payloads, then use
the Node host to protect and verify their bytes. The public recovery helper
`describeActionHistoryCheckpointAssets` produces the existing version 1 recovery
asset payload and descriptor without SQL or filesystem access.

First [capture and register a canonical checkpoint](recovery-checkpoint-capture.md#capture-from-canonical-action-history)
and [save its four payloads](action-history-checkpoint-payloads.md). Keep the
expected identity, descriptors and byte limits under host control. Retain any
existing upload or transfer protection while preparing the asset payload.

## Derive the asset payload

For saved checkpoints, call `describeRegisteredActionHistoryCheckpointAssets`
from `lib/server/action-history-checkpoint-assets.ts`. Supply the independently
trusted expected identity, four source read limits, validation database factory
and a catalog of immutable image names, byte lengths and SHA-256 hashes.

```ts
import { rememberRecoveryAssetCheckpoint } from "@kozane/core/recovery";

const assets = await describeRegisteredActionHistoryCheckpointAssets(options, imageCatalog);
await rememberRecoveryAssetCheckpoint(db, assets.checkpoint);
```

The host helper owns the catalog before loading any source. It reopens all four
registered files through the complete checkpoint loader, including content hashes,
isolated SQL validation and final file and catalog checks. It then derives the
asset payload from those owned contents. Missing files and incomplete source
chains refuse the result. Original captured arrays are not required after restart.
Native and WASM validation databases are supported. The host owns their disposal.

Derivation reads no image bytes, writes no catalog records and creates or releases
no image owners. Keep registration and byte retention explicit, as shown below.
The portable `describeActionHistoryCheckpointAssets` helper remains available for
hosts that already own the four source contents and their trusted descriptors.

The producer copies and parses every source, descriptor and catalog entry before
hashing yields. It verifies all four content hashes and nested source bindings.
Missing required descriptors and conflicting immutable local identities cause
failure. Collision checks include released owners and completed uploads even
when they no longer require bytes. Unrelated catalog entries are omitted.

Requirements come from the complete verified contents.

| Manifest | Required image references |
| --- | --- |
| Baseline | All baseline row TEXT values |
| Selected effect set | Full before and after row TEXT values, root invocation, actual execution inputs and every original input for that root |
| Combined checkpoint | Baseline and selected-set requirements plus active local uploads and manifest owners |

Original inputs include skipped children and earlier arguments that differ from
a later execution. Intermediate effects remain required even when the final
live rows no longer refer to them. Opaque clock and device metadata are not
interpreted as image references. Existing execution and original-input coverage
checks validate the resulting manifests.

## Save, reserve and verify

Save the derived payload through the existing Node asset workflow. Supply both
execution and original-action limits on every call so all four saved sources
remain part of verification. All limits must be positive safe integers chosen
by the host.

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
};
await saveRegisteredRecoveryAssetPayload({
  ...imageOptions,
  input: assets.payload,
});
const reserved = await reserveRegisteredRecoveryCheckpointImages(imageOptions);

// Release a prior transfer owner only after the reservation commits.
await releaseAssetManifest(db, priorTransferOwner, "Recovery reservation committed");
const retained = await retainRegisteredRecoveryCheckpointImages(imageOptions);
```

The Node helpers live in `lib/server/recovery-asset-payload.ts` and
`lib/server/recovery-checkpoint-images.ts`. The owner release helper lives in
`db/api/asset-manifest.ts`. Choose whether to release a prior owner according to
its other obligations. These helpers never release it automatically.

Reservation commits pending protection before image reads. Retention verifies
the actual protected bytes in a separate transaction. Missing or changed bytes
and failed final commits preserve the committed pending owner for an explicit
retry. Cleanup honors that pending protection after earlier transfer owners are
released. See [saved checkpoint images](recovery-checkpoint-images.md) for path,
archive and retry rules.

## Scope

This manifest covers the selected checkpoint and its original inputs. Row
effects from unselected origin or superseded runs require the
[archive image producer](action-history-archive-images.md) with all six sources
and the broader history image workflow.
Use a new checkpoint identity when changing immutable requirements. The producer
does not read image bytes, create owners or install rows. Baseline authority,
workspace enrollment, complete bundle publication and recovery activation remain
separate work.
