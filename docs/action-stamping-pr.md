# Stamping and restoration PR brief

## Title

Enable mandatory action capture with exact workspace restoration

## Description

Normal CLI and server writes now enroll the workspace and record versioned
actions, complete row effects and retained image requirements in one transaction.
For example, `kozane init` activates an empty baseline before capturing its seed,
and opening a populated workspace validates its exact baseline before admitting
shared writes. Unstamped shared writes fail after enrollment, including through
independent connections.

Baseline reconstruction and restoration preserve tagged SQLite storage classes,
signed 64-bit integers and exact finite REAL values. Initialization, selected
restoration and epoch migration retain durable progress and image protection
across process interruption. Exact restoration preserves historical timestamps
and device-local metadata. Requested inventory repair stays separate from exact
installation.

Taskspace file and directory changes commit local intent before disk work, then
confirm the observed result. Image uploads, retained history, staged imports and
recovery bundles keep their protection through rollback and cleanup. Managed JSON
imports record shared replacement and requested repair together while preserving
the destination's local attachments and authority.

Recorded action data has no automatic expiry. Editing or deleting live content
can leave earlier text and images in baselines, history and saved recovery data.
This release provides no complete text/history purge or compaction. The
operational limits below record the retention policy and cleanup boundaries.

The verification workflow splits source coverage and browser work across CI jobs
while preserving the complete suite inventory and global coverage gates. Recovery
fixtures reduce repeated preparation and collect detached native handles after
cleanup. Worker crashes remain failures with diagnostic artifacts.

## Review map

| Boundary                                      | Implementation and acceptance evidence                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts, bindings and writer coverage       | [Contract inventory](action-contract-inventory.md), [execution scopes](action-execution-scopes.md) and [production source audit](../packages/kozane/src/action-production-routing.test.ts). The historical [write inventory](action-stamping-write-inventory.md) remains a snapshot.                                                                                   |
| Capture and exact row installation            | [Fixed adapter gate](action-capture-prototype.md#run-the-checks), [codec checks](../packages/kozane/src/db/api/action-codec-compatibility.test.ts) and [restoration plan checks](../packages/kozane/src/services/action-restoration-plan.test.ts).                                                                                                                     |
| Mandatory shipping entry points               | [Startup contract](action-workspace-enrollment.md#normal-application-startup), [service constructors](../packages/kozane/src/lib/server/service-database.ts), [startup checks](../packages/kozane/src/lib/server/workspace-startup.test.ts) and [production routing](action-stamping-production-routing.md). Raw adapter embeddings supply trusted capture explicitly. |
| Baselines, restoration and epoch migration    | [Workspace recovery](action-workspace-recovery.md), [portable enrollment checks](../packages/kozane/src/db/api/action-workspace-enrollment.test.ts) and [production recovery integration](../packages/kozane/src/action-workspace-recovery.integration.test.ts).                                                                                                       |
| Local filesystem evidence and retained images | [Filesystem coverage](action-filesystem-coverage.md), [manifest contract](action-asset-manifests.md), [managed service checks](../packages/kozane/src/lib/server/enrolled-service-actions.test.ts) and [production crash checks](../packages/kozane/src/lib/server/managed-image-crash.test.ts).                                                                       |
| Retention and deletion limits                 | [Local retention policy](action-data-retention.md), [independent image owners](asset-manifest-retention.md#release-only-the-owners-protection) and [deletion and retention evidence](action-data-retention.md#evidence).                                                                                                                                               |

The checkpoint review traced the shipping constructors, service admission,
composition dispatch, trusted maintenance and filesystem boundaries against these
inventories. It found no remaining opt-in capture dependency in the normal managed
write path. Former prototype consumers now use production initialization,
canonical capture and workspace recovery. Low-level unenrolled adapters retain
their explicit embedding role. The prototype design notes are archived; the
fixed adapter gate paths remain current.

## Validation

The latest user-confirmed full CI pass follows `be6988f8` and covers CL-01
through CL-03. No elapsed time was provided. The earlier `6aaf17f5` checkpoint
passed in 35m 48s and covers CL-01, CL-02, the CI fixes and selected performance changes.
The earlier phase 1–5 CI pass followed `d4e3dcff`. The
[workflow](../.github/workflows/ci.yml) requires package checks and production
audit, source coverage and merge checks on both Node matrix entries, Node WASM,
browser capture and browser end-to-end tests. Earlier local checks covered
production interruption, codec compatibility, native capture, package contracts,
types, lint and formatting. See the [verification guide](verification.md) for
commands and artifact checks.

Earlier PR preparation passed all 44 contract, production routing and filesystem
audit checks locally. CL-04 adds migration 0049 for persistent production capture
and moves the remaining prototype fixtures to production protocols. The
[cleanup evidence](action-stamping-cleanup-tasks.md) records focused adapter,
restoration, image and interruption checks separately from full CI.
CL-05 consolidates the unreleased registries into contract 1 and removes the
version-suffixed public APIs. Five filesystem kinds retain explicit host recovery.
Namespace moves always bind new IDs by destination and exact name. Packed
core/client checks preserve old stored history and retained producers while
verifying new contract 1 recording. The [API migration guide](core-write-boundaries.md#replace-version-suffixed-action-apis)
and release note describe the breaking change.
CL-06 starts action schema support at 49. Main schema 19 and all 12 copied
release-candidate databases upgrade without losing their stored values or original
migration history. Unreleased enrolled and recovered epochs refuse admission
without changing their ledger or authority. Pending transitions recheck the source
before callbacks run. Current recovery, restoration, restart and packed-package
checks pass. Migrations and retained corpus bytes remain unchanged. See the
[released-schema upgrade suite](../packages/kozane/src/cli/lib/released-schema-upgrade.test.ts)
and [release note](../.changeset/drop-intermediate-action-epochs.md).
CI after `ab6c79d2` exposed stale CLI schema and contract expectations, missing
schema-49 checkpoint vectors and a portable test importing a Node host at runtime.
The follow-up updates those expectations, adds independently hashed vectors and
removes the runtime host import. Fresh-process recovery checks preserve refusal
and unchanged rows regardless of which applicable SQL guard reports first.
Production guards, migrations and retained cohorts are unchanged. Focused checks
passed 216 Node WASM tests and 29 native/source tests, including all seven
capture-crash cases with V8 coverage and a clean worker exit. The original worker
exit was not reproduced and remains unclassified without its signal or resource
details. The portable browser import graph passes. Browser runtime and the complete
CI rerun remain pending.
The later checkpoint-retention timeout prompted a measured setup change. Four
subprocess helpers now create independent validation copies from one pristine
migrated template. The covered reservation-before-commit case improved locally
from 19.62 s to 15.61 s without changing its 30-second budget. A separate CI job
refreshes scheduling estimates from completed passing suites when other suites
fail. Production guards and coverage admission remain unchanged. Overall CI
runtime still needs a complete run. See the
[CI timing evidence](action-stamping-cleanup-tasks.md#ci-time-proposals).
The later [run 327 and 332 comparison](ci-performance-327-332.md) confirms a local
recovery fixture regression at the exact supplied revisions. Reusing the prepared
source with independent per-case database and file copies reduced the two covered
validation-factory refusal cases from 39.72 s to 20.24 s. Their default test budget
remains 30 seconds. The activation worker exit has not been reproduced locally
and remains unclassified. Both reported suites passed all 41 cases with coverage.
Five covered checks across the other four staging suites also passed, including
source-copy isolation and CLI and crash recovery.
The subsequent archive-image timeout exposed another fixture that migrated every
validation database. Validation copies and immutable SQL token reuse reduced its
covered local case from 38.70 s to 24.60 s. All three archive assertions passed
alongside block-commit activation recovery with two coverage workers and unchanged
60-second case limits. Schema and recovery checks passed 74 native cases with
coverage and 195 SQLite WASM cases. The
[schema inspection report](schema-inspection-performance.md) records the broader
production-code measurements and verification limits. The user-reported 44-minute
CI run failed, so it does not establish the duration of a complete passing run.
The subsequent 2,000-card glue failure exceeded its 60-second budget in the
four-worker WASM gate. The case now has a 120-second budget and an explicit
6,003-effect assertion. Its workload and rollback checks are retained. All 156
targeted cases passed on both native with coverage and SQLite WASM. CI now retains
WASM JSON reports even on failure. Gate checks still require the complete passing
inventory and remove stale reports. See the
[glue limit follow-up](glue-limit-ci-followup.md) for measurements and the remaining
runtime gap. This change does not establish an improvement to the reported
40-minute workflow.
Production receipt decoding now converts validated hex directly into bytes.
Three fresh receipt observations over 2,000–6,000 effects measured about 63%
faster locally. The complete 2,000-card WASM glue case fell from about 19.1 s to
12.0 s with all 6,003 effects retained. All 408 focused cases passed on native
with coverage and SQLite WASM. The
[receipt decoding report](receipt-decoding-performance.md) records the raw
measurements, unchanged receipt fingerprints and workload limits. Complete CI
runtime remains unverified.
CL-01 through CL-06 implementation and focused verification are complete.
CL-07 now accepts JSON formats 7–9 and 26 and refuses unreleased formats 10–25
before reading rows or opening the destination. Legacy inline taskspace evidence
is preserved, and current dumps require all tables and columns. Conversion,
staging and capture checks passed 233 native cases. Full conversion coverage
passed 166 cases with 100% parser lines and 98.7% parser branches. CLI and corpus
assertions passed, as did 35 Node WASM cases and packed core/client checks.
All 35 retained cohorts and their producer bytes remain unchanged. The packed
restoration harness built, but its Chromium run could not bind the local server.
CL-07 remains open for that runtime check. CL-08's local retention policy is
recorded below, and CL-09 requires final verification after the remaining
cleanup. The 15-minute CI target remains unmet. Per-job and queue timings from
several complete runs are still needed for further performance work.

CL-08's documented local retention policy matches the existing implementation.
All 113 focused cases passed across captured deletion, manifest ownership,
captured image retention, epoch image retention and image cleanup on Node
26.13.1 at `d095a942`. This check adds no purge implementation or runtime change.

Local final-verification preparation at the same revision passed all 23 current
contract inventory, production routing and filesystem audit checks. Consolidation
reduced the contract inventory from 25 cases to four, while routing still covers
19 cases. Another 24 released-schema upgrade and startup cases passed, including
all twelve supported release fixtures and populated main schema 19. Both Node
matrix entries, Chromium and full CI remain pending.

## Operational limits and follow-up

Failed initialization leaves writes blocked and retains its reservation. Inspect
the evidence and explicitly run `kozane db migrate` to resume. Known older enrolled
epochs also require explicit migration. Changed image hashes and unsafe paths are
refused. Supported schema and contract versions remain explicit.

Filesystem checks detect observed identity and byte changes. Node's final rename
and unlink operations cannot compare file identity atomically against arbitrary
external writers. Retain the journal and inspect changed files before recovery.

Retain recorded action data without automatic expiry for this release. Editing
or deleting a live row does not erase its earlier text from baselines, original
inputs, actual executions or complete row effects. Recovery catalogs, saved
payloads, exports and backups can contain additional copies. JSON import,
restoration and epoch changes do not constitute a complete purge.

There is no supported text/history purge, automatic history eviction, compaction or
secure erasure guarantee. History and required image protection can keep growing.
Pending and retained image owners do not expire. A trusted host's explicit owner
release records its reason and drops only that owner's protection. It does not
delete bytes or rewrite retained records. Queued image deletion waits for all
live references and pins to disappear. Ordinary collection may archive unpinned
images after 24 hours while retaining their bytes. These are cleanup rules, not
a deletion deadline or complete erasure. See the
[retention policy](action-data-retention.md) for copy boundaries and evidence.

Cross-device retention, compaction and coordinated purge remain in
[phases 6–9](action-sync-tasks.md), alongside network transport, hub acceptance,
spoke reconciliation and conflict handling. Begin those after the stamping and
restoration PR is reviewed and merged. The local policy is decided for CL-08.

## PR state

The local title, description, review map and validation record are ready. Opening
the PR, maintainer review and merge remain outstanding. No branch has been pushed
as part of this checkpoint.
