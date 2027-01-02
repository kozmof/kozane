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
const assets = await describeRegisteredActionHistoryCheckpointAssets(options, imageCatalog);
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

| Manifest            | Required image references                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Baseline            | All baseline row TEXT values                                                                                           |
| Selected effect set | Full before and after row TEXT values, root invocation, actual execution inputs and every original input for that root |
| Combined checkpoint | Baseline and selected-set requirements plus active local uploads and manifest owners                                   |

Original inputs include skipped children and earlier arguments that differ from
a later execution. Intermediate effects remain required even when the final
live rows no longer refer to them. Opaque clock and device metadata are not
interpreted as image references. Existing execution and original-input coverage
checks validate the resulting manifests.

## Save, reserve and verify

Call `retainActionHistoryCheckpointAssets` from the same Node module to save the
manifest, commit pending protection and verify physical image bytes. Use
`reserveActionHistoryCheckpointAssets` when byte verification must happen later.
Supply execution and original-action limits on every call so all four saved sources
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
const { saved, reservation, retention } = await retainActionHistoryCheckpointAssets(
  imageOptions,
  imageCatalog,
);

// Choose whether this owner has other obligations before releasing it.
await releaseAssetManifest(db, priorTransferOwner, "Checkpoint images retained");
```

The helpers own options, identity, limits and catalog before asynchronous
work. They validate the four source payloads and refuse an oversized derived
manifest before registration. They retain workspace, directory and source-file
identities and all four original catalog expectations across derivation,
registration and file publication.

`saveActionHistoryCheckpointAssets` returns an immutable saved-file result with
`path` and `checkpoint`. Its `changed`
flag reports new file publication, and `registrationChanged` reports new asset
metadata. Matching retries revalidate the sources and reuse existing metadata
and files. Registration commits before manifest-file publication. A later refusal
can leave the matching metadata registered or retain interrupted file evidence.
Prior image owners stay intact for explicit retry. No complete result is returned
after a refused phase.

The combined reservation workflow returns `{ saved, reservation }`. Its `saved`
entry contains those file and registration results. The reservation is committed
pending protection or an already matching retained owner. All four source
expectations, the asset descriptor and saved file identities stay bound through
reservation and the final check.

The helper reads no image bytes and never releases prior owners. Release a prior
transfer owner only after the combined call succeeds, according to its other
obligations. Missing bytes remain retryable behind committed pending protection.
If reservation cannot commit, saved metadata and files remain reusable while
prior protection stays intact. A later refusal can leave a committed pending
owner in place, so explicit retries preserve that protection.

The retention workflow returns `{ saved, reservation, retention }`. The first two
entries describe the completed save and reservation phases. A successful
`retention` entry reports `state: "retained"` after physical byte verification.
The final source and manifest checks run before returning the complete result.

Missing or changed bytes and failed retention commits preserve the earlier
reservation and every prior owner. Restore the required bytes and retry with the
same trusted expectations. Matching retries verify bytes again even when the
owner was already retained, and preserve existing observations when nothing
changes. A final source refusal can leave committed retained protection in place
without reporting workflow completion. Earlier owners are never released
automatically.

Native retention crash tests stop on both sides of reservation and retention
commits and during an actual image read. Fresh connections verify the durable
owner state and confirm writer exclusion before commit. Uncommitted reservation
leaves no owner, interrupted byte verification leaves pending protection, and
committed retention survives restart.

Fresh-process retries use the saved checkpoint and trusted catalog metadata.
They finish retention or reverify matching retained bytes while preserving exact
catalog observations, earlier owners, manifests, checkpoint files and image
identities. No prior owner is released automatically during recovery.

Run the retention crash cases.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/lib/server/action-history-checkpoint-images.test.ts -t 'resumes checkpoint image retention after process death' --maxWorkers=1
```

Native process-death tests stop on both sides of asset registration and manifest
publication commits, and after temporary creation, write, sync, hard linking and
publication. Uncommitted registration rolls back. A committed asset descriptor
survives later interruption without changing prior image protection.

Temporary evidence remains intact for review, including matching hard links.
When no temporary evidence remains, a fresh process can complete or acknowledge
the workflow using saved sources and trusted catalog metadata alone. Repeated
retries preserve exact SQL observations, source files, image bytes and completed
manifest identities.

Run the image-manifest crash cases.

```sh
pnpm exec vitest run --config vitest.source.config.ts packages/kozane/src/lib/server/action-history-checkpoint-images.test.ts -t 'preserves image manifest workflow evidence after process death' --maxWorkers=1
```

Use `saveActionHistoryCheckpointAssets` when saving without reservation is needed.
For a reservation-only workflow, call `retainRegisteredRecoveryCheckpointImages`
separately or complete `retainActionHistoryCheckpointAssets` later. Hosts that
already own a derived payload can still register it with
`rememberRecoveryAssetCheckpoint` and save it with
`saveRegisteredRecoveryAssetPayload` separately.

The file and image helpers live in `lib/server/recovery-asset-payload.ts` and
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
and the broader history image workflow. Use a new checkpoint identity when
changing immutable requirements. The producer does not read image bytes, create
owners or install rows. Continue with the
[complete bundle workflow](action-history-recovery-bundles.md) to publish the
payloads and [epoch activation](recovery-epoch-activation.md) to admit writes in
the receiving workspace.
