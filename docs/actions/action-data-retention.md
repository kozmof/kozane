# Retained action data

The stamping and restoration release keeps recorded action data without automatic
expiry. Editing or deleting a card changes its live state and records that change.
It does not erase earlier content kept for restoration. This is the local
retention policy selected for CL-08.

There is no supported command to purge all copies of a text value, remove a
published root or compact away completed history. No fixed retention duration,
automatic history eviction or secure erasure guarantee is provided. Operation
and payload size limits bound individual requests rather than total retained
workspace storage.

## What can retain deleted or replaced content

| Record or copy                         | Retained content and supported behavior                                                                                                                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace baselines                    | Shared rows can include card text and other labels from enrollment or an earlier epoch. Deleting live rows does not rewrite these baselines.                                                                                     |
| Original actions and actual executions | Inputs and bindings remain with published history. An invocation can retain text or image references even when it produced no row effects.                                                                                       |
| Row effects                            | Complete before and after images retain overwritten and deleted values, including intermediate writes. Published effects remain immutable.                                                                                       |
| Recovery records and saved payloads    | Selections, baseline projections, snapshots, action archives and bundles can preserve earlier content. Catalog records and payload files are separate copies.                                                                    |
| Images and local bookkeeping           | Baseline, effect-set and recovery manifests protect required bytes. Local operation intents, upload records and manifest decisions can also retain filenames, paths or other supplied text.                                      |
| Exports and backups                    | JSON dumps contain exported live rows and local catalogs. Canonical action history uses separate retained-history protocols. Database backups, saved payloads and copied image directories can outlive changes to the workspace. |

Changing the selected materialization does not erase deselected origin history.
Restoration and epoch changes are recovery operations. They do not establish that
all earlier copies are gone. A JSON import preserves destination history and
local authority, so replacing visible rows through import is also not a purge.

Published roots, executions and effects are protected by the
[history storage guards](action-history-storage.md#publication-and-immutability).
Baselines and selections use the
[workspace recovery boundaries](action-workspace-recovery.md). Their exact
contents and image identities are required for validated restoration. This
release does not rewrite those records to redact text or reclaim space.

## Image protection and cleanup

Normal managed capture publishes image protection for the baseline and every
completed effect set. Requirements include original inputs, before and after
images, and intermediate changes. Removing the last live image card does not
remove protection needed by that recorded history. Deselecting the history does
not release its owners.

Pending and retained manifest owners both protect their complete manifests.
Unfinished uploads and live card references provide additional protection.
Owners do not expire by age. A trusted host can release one owner with an
explicit reason through the
[manifest API](asset-manifest-retention.md#release-only-the-owners-protection).
Release retains the owner's manifest and decision. It neither deletes bytes nor
releases another owner's protection. Atomic handoffs can release a staging owner
after a retained owner takes responsibility for the same requirements.

Releasing protection required by a retained baseline or recovery artifact can
make later validation or restoration refuse. The application has no end user
history-owner release or purge command. A release made by an embedding host is
that host's explicit retention decision, not a complete data-erasure operation.

Existing image maintenance has three distinct behaviors.

- An unreferenced, unpinned live image older than 24 hours can move to
  `.kozane/assets/images/.retained`. Its bytes remain readable from the archive.
- An abandoned upload's temporary file older than 24 hours can be removed when
  no live reference or active pin protects it.
- A queued image deletion can remove live and archived files only after live
  references and all upload and manifest pins are gone. Changed files or paths
  preserve the request for inspection or retry.

The 24-hour threshold is eligibility for maintenance, not a promised deletion
deadline. These operations run under the image writer lock. A queued request can
remain pending indefinitely while history or recovery protection is active.
Memory sessions do not collect persistent workspace image files.

## Erasure limits and later protocol work

Deleting live content, releasing an image owner, importing a dump and changing
an epoch do not establish complete erasure. None of these operations coordinates
removal from every baseline, original input, effect, recovery file, export or
backup. They also make no claim about SQLite free pages, WAL files or storage
outside the workspace. Existing copies remain under their owners' control.

The compatibility corpus has a separate append-only retention policy. CL-08
does not remove cohorts or change their stored bytes, manifests or producer
archives.

[Phase 6](../plans/action-sync-tasks.md#6-resolve-sync-policy-questions) must define any
future compaction or purge protocol before implementation. It must identify
the records and files being removed, keep surviving reconstruction and image
ownership valid, define what happens to affected recovery artifacts, and resume
safely after interruption. Cross-device retention, outcome receipts, rejected
text and offline or remote copies require their own explicit decisions. This
release's local policy provides no remote erasure guarantee.

## Evidence

The following existing suites exercise the behavior behind this policy.

- [Captured card deletion](../../packages/kozane/src/db/api/card-deletion-action.test.ts)
  verifies exact retained effects and replay after live rows are removed.
- [Captured image retention](../../packages/kozane/src/lib/server/action-image-retention.test.ts)
  keeps baseline, intermediate and invocation-only images after deletion and
  history deselection.
- [Epoch image retention](../../packages/kozane/src/lib/server/action-epoch-image-retention.test.ts)
  preserves old protection and pending reservations through activation and failure.
- [Manifest ownership](../../packages/kozane/src/db/api/asset-manifest.test.ts)
  verifies independent owners, explicit releases and atomic protection transfers.
- [Image cleanup](../../packages/kozane/src/lib/server/image-cleanup.test.ts)
  checks archive preservation and refusal after filesystem evidence changes.
