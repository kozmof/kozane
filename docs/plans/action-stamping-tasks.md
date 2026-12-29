# Action stamping completion tasks

Complete phases 1–5 and the [pre-PR cleanup](action-stamping-cleanup-tasks.md),
take stamping and restoration through a PR, then start
[later sync work](action-sync-tasks.md). This is the active completion checklist.
The [implementation history](../archive/stamping/action-stamping-progress.md) preserves earlier work
and maps every original open requirement to a task below.

| Stage      | Status                       | Completion gate           |
| ---------- | ---------------------------- | ------------------------- |
| Phases 1–5 | CI pass confirmed by user    | Passed after `d4e3dcff`   |
| Cleanup    | CL-01 through CL-09 complete | Passed after `e8d15cb5`   |
| PR         | Brief prepared locally       | Open PR, review and merge |
| Phases 6–9 | Deferred until after the PR  | Separate sync checklist   |

The [current cleanup plan](action-stamping-merge-plan.en.md) keeps migrations
0020–0048 and the compatibility corpus unchanged. CL-06 removes intermediate-epoch
support code. CL-07 keeps JSON formats 7–9 and 26 and removes readers for 10–25.
On 2026-12-29, the user confirmed all CI tests passed after
[`e8d15cb5`](https://github.com/kozmof/kozane/commit/e8d15cb5). This closes
CL-01 through CL-09, including the Chromium and final-matrix checks that could
not run locally. No run URL or elapsed time was supplied. The result is recorded
as user-confirmed rather than independently retrieved from GitHub. The
[final PR brief](action-stamping-pr.md) is ready for publication or update.
PR-02 and PR-03 remain open, and sync phases 6–9 remain deferred until merge.

After `6aaf17f5`, the user confirmed that all CI checks passed in 35m 48s. This
validated CL-01 and CL-02 at that earlier checkpoint, including the CI fixes and
performance changes. CL-03 implementation and focused checks are now complete.
The user confirmed all CI passed after `be6988f8` on 2026-12-27, covering
CL-01 through CL-03. No elapsed time was provided. CL-07 implementation now
accepts JSON formats 7–9 and 26 and refuses 10–25 before destination access.
Native, Node WASM, CLI, packed package and unchanged corpus checks passed.
The local Chromium server could not bind a socket. The final CI confirmation
closes that CL-07 gap. CL-08's [local retention policy](../actions/action-data-retention.md)
is complete. Recorded data has no automatic expiry or complete purge command.
Image cleanup and explicit owner release retain their existing limits. Cross-device
compaction and coordinated purge remain phase 6 work.
Persistent production recording is implemented in migration 0049 for CL-04,
with an appended compatibility cohort. CL-04 removes all three prototype helpers
and moves their remaining consumers to production protocols. Source, Node WASM,
native restart and image checks, acknowledged crash cases and packed corpus
checks passed. Fixed adapter gate paths are unchanged. The final CI pass now
completes CL-09's matrix verification after the cleanup.
CL-05 consolidates the unreleased contracts into contract 1 with unversioned
public APIs. Production service and CLI preparation and client operation types
use the consolidated registry. Exactly five filesystem kinds remain local-only.
Namespace moves retain destination/name bindings. Source, Node WASM, native HTTP,
CLI and packed core/client checks passed. Stored history, migrations and retained
corpus bytes are unchanged. See the [API migration guide](../actions/core-write-boundaries.md#replace-version-suffixed-action-apis).
CL-06 starts action schema support at 49 while keeping all bundled migrations
unchanged. Populated main schema 19 and all 12 copied release-candidate databases
upgrade without losing their stored rows. Unsupported development epochs refuse
without replacing their ledger or authority. Current recovery, pending transition
refusal, native restart and packed-package checks pass. See the
[CL-06 evidence](action-stamping-cleanup-tasks.md#remove-compatibility-and-duplicate-paths).
The selected [CI time improvements](action-stamping-cleanup-tasks.md#ci-time-proposals)
CI-02 and CI-03 are implemented. The 15-minute target remains unverified, and the other
proposals remain unselected.

CL-02 implementation and focused checks are complete. Managed service and CLI
writes require host capture, and preparation accepts no recording arguments.
Managed imports require enrollment and preserve destination-local rows.
The label-only helpers, shared taskspace lifecycle services, kept-directory
removal, managed creation, exact-name creation and managed removal now require a
host and accept no recording argument. Namespace, layer, partition, warp and glue
writes also require a host and accept no recording argument. Inventory creation,
updates, removal, stow and take now require a host and accept no recording argument.
Scope creation, rename, board removal, membership changes and area changes also
require a host and accept no recording argument.
Card creation, updates, splitting, deletion, placement and namespace moves now
require a host and accept no recording argument. Upload completion stays in the
owning transaction, and deletion keeps file cleanup after commit.
CLI layer movement also requires a host and accepts no recording argument.
CLI scope creation, membership changes and workspace deletion now require a host
and accept no recording argument.
CLI warp and inventory creation also require a host and accept no recording argument.
CLI warp deletion and inventory rename and deletion now require a host and accept
no recording argument.
CLI inventory put and take now require a host and accept no recording argument.
CLI inventory repair now requires a host and accepts no recording argument.
CLI taskspace pruning and reattachment now require a host and accept no recording
argument.
Workspace namespace seeding now requires a host and accepts no recording argument.
CLI namespace creation, default selection and deletion now require a host and
accept no recording argument.
CLI card creation also requires a host and accepts no recording argument.
CLI batch card creation also requires a host and accepts no recording argument.
CLI card deletion also requires a host and accepts no recording argument.
CLI card namespace moves also require a host and accept no recording argument.
CLI glue, additive glue, list alignment and unglue also require a host and accept
no recording argument.
Shared resource preparation now uses one host-only entry point and accepts no
recording argument.
Shared CLI execution now uses `runHostedCliAction` without an unbound fallback.
Preparation for contracts 3, 4, 5, 6 and 8 accepts no recording argument. Contracts
3 and 6 take trusted local completion as the second argument. The legacy
application JSON replacement helper is removed, completing that part of CL-03.
Conversion-only test setup refuses managed file connections and enrolled databases.
The first CL-03 batch removes `composeWrite` from the public database entry.
Shared service composition checks use registered captured children. Local image
maintenance keeps explicit transaction ownership. The
[migration guide](../actions/core-write-boundaries.md) preserves caller-owned recording
sessions and identifies the remaining exports and repair consolidation.
The second CL-03 batch removes the unused server image deletion wrapper.
Filesystem fault fixtures refuse managed and recorded databases. Captured
deletion keeps queue publication in the transaction and cleanup after commit.
The third CL-03 batch removes the public inventory repair service wrappers and
their application aliases. `system.repair` calls the shared kernel directly.
The fourth CL-03 batch removes the standalone Node repair runner. Its callers
exercise public recording sessions and production image capture through test-only
orchestration. Other transaction-bound exports remain open.
The fifth CL-03 batch removes namespace, layer and partition `*InTx` service
exports and their application aliases. Registry handlers are internal. Captured
recording sessions preserve caller-owned rollback and commit. Other service
families and transaction-bound record exports remain open.
The sixth CL-03 batch removes the nineteen scope, warp, inventory and glue
`*InTx` service exports and their application aliases. Their registry handlers
are internal. CLI result types use the retained DB-level service methods. Card,
card batch, taskspace and record transaction exports remain open.
The seventh CL-03 batch removes six taskspace `*InTx` service exports and
`cardBatch.createInTx`. Their handlers are internal. Public input types and
DB-level taskspace methods remain. Captured recording sessions retain taskspace
lifecycle, batch creation and local bookkeeping under one outer commit. Card
service and record transaction exports remain open.
The eighth CL-03 batch removes eight card placement, move, deletion and squash
transaction exports and their application aliases. Their handlers are internal.
Captured sessions preserve card writes and local bookkeeping through rollback
and retry. Image fault fixtures call the internal deletion handler. Card creation
and editing transaction exports and record transaction exports remain open.
The ninth CL-03 batch removes `cards.createInTx` and `cards.updateInTx` and their
application wrappers. Every published service transaction export is now removed.
Managed creation and editing keep captured upload completion. Raw card fixtures
are test-only and reject managed connections and canonical recording or recovery
authority. Record-level transaction exports remain open.
The tenth CL-03 batch removes `repairInventories` and `repairInventoriesInTx`
from both inventory record namespaces and application aliases. The registered
`system.repair` action uses the unchanged private kernel. Conflict readers and
repair result types remain public. Other record transaction exports remain open.
The eleventh CL-03 batch removes four `records.scopeRel` transaction exports
and application aliases. Scope and card actions use private membership handlers.
DB-level methods, readers and result types remain public. Caller-owned recording
sessions verify memberships through rollback and fresh retry. Other record
transaction exports remain open.
The twelfth CL-03 batch removes layer and partition cascade transaction exports,
layer transaction reordering and both composite reassignment transaction exports.
The same private handlers preserve structural removal and reordering. DB-level
helpers, readers and result types remain. Caller-owned sessions verify ordering,
card reassignment and local bookkeeping through rollback and fresh retry.
The final CL-03 batch removes thirty remaining shared record transaction writers
and their aggregate aliases, covering 48 qualified exports. Public DB-level
helpers, readers and types remain. The stacking read helper and local attachment
transaction helper remain public. Source, WASM, native capture, interruption,
packed API and unchanged corpus checks passed. CL-03 implementation and focused
verification are complete. CL-04 through CL-06 and CL-08 are also complete.
CL-07 and CL-09 are complete with the final user-confirmed full CI result at
`e8d15cb5`.
CLI layer creation, rename and deletion and partition creation and deletion now
require a host and accept no recording argument.
CLI card layer and partition assignment now require a host and accept no recording
argument.
CLI card position and text changes now require a host and accept no recording
argument.
Their portable and HTTP tests and native claim, directory and recovery fixtures
use production enrollment and capture. Inventory repair now uses the enrolled CLI
entry or the portable captured action boundary.

Existing opt-in primitives are evidence for these tasks, not completion of a
whole phase. Close each task only when its production path and acceptance checks
are covered. Browser runtime verification runs in CI.

## Checklist maintenance

Keep the task IDs stable. Update these tasks with evidence links and a short
remaining gap instead of adding a checkbox for each helper or test. Record
implementation details in the relevant guide. Keep the history as a snapshot.
Do not close an integration task solely because a lower-level prototype passes.

## Version one

Finish the contract and adapter gates before enabling production capture. Keep
guards opt-in until write coverage and exact restoration checks pass. Complete
all five phases before enabling mandatory guards and preparing the PR.

### 1. Inventory writes and define action contracts

- [x] P1-01 Complete the [write inventory](../archive/stamping/action-stamping-write-inventory.md)
      against every service, record, CLI, HTTP and system writer. For every registered
      kind, specify the complete envelope, routing and target IDs, `syncable` or
      `local-only` eligibility, and replay or filesystem recovery handler.
      Evidence is in the [contract inventory](../actions/action-contract-inventory.md) and its
      linked coverage test. Production routing and local journals remain in phases 3–5.
- [x] P1-02 Finish stable bindings for entity IDs, child action IDs and clocks.
      Preserve bindings when query ordering or replay branches change. Audit remaining
      callers against the [execution scope contract](../actions/action-execution-scopes.md).
      Evidence is in the [binding audit](../actions/action-execution-scopes.md#invocations-and-allocations),
      allocation and replay suites, and contract 8 namespace-move coverage.
- [x] P1-03 Replace migration 0019's timestamp fallback with explicit bindings
      and record-mode validation. Normalize imported timestamps when recording and
      preserve historical timestamps during exact restoration.
      Evidence is in [migration 46](../../drizzle/0046_explicit_card_timestamps.sql) and the
      [adapter migration and restoration checks](../../packages/kozane/src/db/api/card-timestamp-migration.test.ts).
- [x] P1-04 Verify complete envelopes, changed replay branches, import timestamp
      normalization and versioned contract compatibility across the covered writers.
      Evidence is in the [cross-version replay checks](../../packages/kozane/src/db/api/action-contract-compatibility.test.ts)
      and the [writer coverage evidence](../actions/action-contract-inventory.md#coverage-evidence).

Done when every writer has an explicit contract or local recovery boundary and
the coverage checks account for every inventory entry.

### 2. Prove capture and restoration on every adapter

- [x] P2-01 Complete the persistent `BEFORE` capture and unconstrained projection
      gate on native, Node WASM and browser adapters. Require the full fixed suite
      inventory without skipped, missing or focused suites. Obtain browser runtime
      results from CI and verify `foreign_keys` and `recursive_triggers` at runtime.
      The [fixed adapter gate](../archive/prototypes/action-capture-prototype.md#run-the-checks) includes
      projection, connection, execution and replay checks. Native, Node WASM and
      Chromium passed CI for `4572336c`, including runtime connection flags and the
      fixed suite inventory. New capture changes remain subject to those CI gates.
- [x] P2-02 Prove exact capture, reconstruction and installation together. Cover
      signed 64-bit integers without JavaScript number conversion, storage classes,
      finite REAL bits, NULL, Unicode, embedded NUL characters and blobs. Refuse
      malformed encodings and unsupported baseline or stamped values without changing
      application data. Refuse activation if an adapter fails the codec contract.
      Evidence is in the [codec compatibility checks](../../packages/kozane/src/db/api/action-codec-compatibility.test.ts)
      and [exact installation checks](../archive/prototypes/action-capture-prototype.md#reconstruct-and-verify-installation).
      Native, Node WASM and browser runtime checks passed as part of P2-01.
- [x] P2-03 Verify nested triggers, repeated updates, foreign-key cascades and
      intermediate row images under different trigger creation orders. Restrict
      mutating business triggers to `AFTER` execution. Refuse primary-key changes and
      unsupported skipped-write behavior.
      The [trigger admission and ordering checks](../archive/prototypes/action-capture-prototype.md#business-trigger-policy)
      cover independent capture and business trigger creation orders, exact intermediate
      images, primary keys and skipped or replacement writes. The fixed native,
      Node WASM and browser gates passed CI for `53246f88`.
- [x] P2-04 Connect [durable history](../actions/action-history-storage.md) to production
      capture and enrollment after the adapter gate passes. Verify unstamped raw
      writes fail and marker cleanup survives success, rollback and failed commit.
      [Empty-workspace enrollment](../actions/action-workspace-enrollment.md) now binds an
      explicit workspace, device and epoch to persistent guards and canonical
      history capture. Native, Node WASM, browser and package checks passed CI
      for `0c7edc3b`, including service admission and composition preparation.
      Default host routing continues in P3-01 and
      populated initialization in P4-02.

Done when the [capture gate](../archive/prototypes/action-capture-prototype.md) proves lossless behavior
on every supported adapter and production enrollment uses that verified path.

### 3. Route writes through stamped boundaries

- [x] P3-01 Route every service and record write through a stamped adapter
      transaction, including direct layer creation and rename. Require active action
      groups in transaction-bound methods and account for CLI, HTTP and system callers.
      The [production routing audit](../actions/action-stamping-production-routing.md#production-boundaries)
      covers the managed Node host, CLI roots, label and directory paths, and every
      exported shared record writer. Portable admission checks include empty batches,
      missing targets and caught failures. Device-local observations remain separate.
- [x] P3-02 Finish production stamped import and CLI repair routing. Join the
      existing recording, history and image-retention primitives at the persistent
      host boundary and verify rollback of the complete operation.
      [Managed JSON imports](../actions/action-workspace-enrollment.md#capture-json-imports)
      record staged shared replacement and explicit repair together while preserving
      destination-local authority. Required CI passed through `4913da17`. The legacy
      local-replacement helper now also refuses enrolled destinations under the root
      writer lock, including when explicit capture hooks are supplied.
- [x] P3-03 Migrate composition callers that use direct SQL or need replayed
      control flow to dispatcher calls or named handlers. Follow the
      [composition API](../actions/action-composition.md).
      The [composition caller audit](../actions/action-stamping-production-routing.md#composition-and-replay)
      accounts for migrated CLI readers, ordered dispatch, named descendants and
      callback-free replay. Source checks reject unhosted application action producers
      and shared-row SQL outside the core handlers and trusted import infrastructure.
- [x] P3-04 Separate filesystem handlers from syncable database handlers. Refuse
      local-only children in generic compositions and named syncable handlers. Verify
      shared restoration preserves local taskspace metadata and installs no remote
      directory attachments.
      The [filesystem boundary](../actions/action-stamping-production-routing.md#filesystem-separation)
      covers all contract versions, destination-local preservation and real enrolled
      file, rename, removal and recovery workflows. Source checks reject filesystem
      dependencies in portable handlers.
- [x] P3-05 Verify production write coverage, caught failures, overlapping calls,
      outstanding children, nested execution order and serialized composition replay.
      Reconcile the results with the phase 1 inventory.
      The [completion evidence](../actions/action-stamping-production-routing.md#completion-checkpoint)
      joins the contract and source inventories with portable capture, composition,
      record admission and managed host checks. Failed directory confirmation retains
      pending evidence and explicit recovery captures the change once.

P3 implementation and verification are complete for enrolled managed workspaces.
Required CI passed for `46d79087`. Chromium runtime verification remains in CI.
P5 now connects this routing to mandatory enrollment at normal startup.

Done when normal application writes use stamped boundaries and the coverage
matrix has no unexplained writer or replay path.

### 4. Implement baselines, restoration and migration recovery

- [x] P4-01 Finish normal workspace and epoch authority with schema and encoding
      versions, baseline hashes and ordered restoration selections. Connect existing
      recovery primitives to production enrollment.
      Schema 48 persists validated baselines, ordered selections and immutable run
      contexts. [Production workspace recovery](../actions/action-workspace-recovery.md)
      connects populated enrollment, checkpoints and epoch replacement.
- [x] P4-02 Finish restartable initial baseline capture for populated and seeded
      databases. Block application writes across connections and restarts until
      validated activation completes.
- [x] P4-03 Integrate baseline reconstruction and selected complete effect sets
      in materialization order. Check every full before image. Validate in an isolated
      database with epoch constraints, foreign keys and trigger invariants. Read back
      with the tagged codec and compare storage classes and exact REAL bits. Refuse
      unsupported or cyclic load schemas before changing live rows.
- [x] P4-04 Finish trusted restore mode with guards active and capture, mutating
      business triggers and timestamp normalization suppressed. Stage standalone
      restoration and atomically activate only after validation and installation of
      required history and bookkeeping. Provide atomic shared-row replacement inside
      a caller-owned reconciliation transaction while preserving local metadata and
      log tables. Connect the sync protocol to this boundary in phase 9.
- [x] P4-05 Rebuild derived data after installation. Keep explicitly requested
      repair separate from exact restoration.
      SQLite maintains indexes and foreign-key structures during installation.
      Exact shared rows remain authoritative. Inventory repair runs only in an
      explicit action or requested epoch batch.
- [x] P4-06 Integrate full local recovery snapshots and shared checkpoint
      selections from one consistent database read transaction. Retain required
      history and assets throughout bundle assembly and publish only complete bundles.
      Use the [recovery bundle contract](../recovery/action-history-recovery-bundles.md).
- [x] P4-07 Finish durable epoch transitions and trusted migrate mode. Block
      application writes across connections and restarts. Commit schema, data,
      migration history, progress and mode cleanup in atomic batches. Resume without
      rerunning committed repair, then validate guards and rows before atomically
      activating the new baseline. Follow the
      [production epoch transition workflow](../actions/action-workspace-recovery.md#change-epochs-with-restartable-batches).
- [x] P4-08 Verify baseline replay against the compatibility corpus, populated
      upgrades, restoration constraints, corrupt images and interrupted activation.
      Reject storage-class or REAL-bit mismatches even when constraints pass and
      preserve the destination on failure. Verify consistent local snapshots and
      interruption before and after every durable migration boundary.

The [verification evidence](../actions/action-workspace-recovery.md#verification) covers
portable reconstruction, native file recovery, process interruption and the
retained schema 48 compatibility cohort. Required CI passed through `1c8c1979`
for the completed P4 batch. Chromium runtime verification stays in CI.

Done when normal enrollment, exact restoration and migration recovery use the
validated production path and survive interruption without losing local evidence.

### 5. Record filesystem operations and protect assets

- [x] P5-01 Complete the filesystem coverage audit against
      [local file-operation records](../filesystem/local-file-operations.md). Require pending and
      confirmed records with affected paths and intended hashes where applicable.
      The [filesystem inventory](../filesystem/action-filesystem-coverage.md) and source audit
      account for mutation capabilities and taskspace helper consumers. The audit
      found an unjournaled CLI marker correction, which now records both hashes
      and supports explicit confirmation without disk replay. Source, journal,
      recovery and CLI reattachment checks pass locally, including failed commits
      and preservation of newer marker bytes.
- [x] P5-02 Integrate [asset manifests](../actions/action-asset-manifests.md) with production
      baselines and effect sets. Cover invocations and full before and after images.
      Protect assets needed by live rows, uploads, staged transfers, pending work,
      retained history and recovery records. [Default startup](../actions/action-workspace-enrollment.md#normal-application-startup)
      discovers baseline images and reserves their identities with the blocked
      transition. Production capture retains invocation-only requirements and full
      before and after images, including intermediate and unselected history.
- [x] P5-03 Commit image references, manifests and staging completion together.
      Preserve staging pins after rollback. Serialize file installation, staging
      transitions and cleanup decisions so protection transfers without a gap.
      The [managed capture checks](../../packages/kozane/src/lib/server/enrolled-service-actions.test.ts)
      and [import handoff checks](../../packages/kozane/src/lib/server/shared-import-image-publication.test.ts)
      verify atomic history, retained manifests, upload completion and staging release.
      Callback and commit failures preserve earlier reservations and newer files.
- [x] P5-04 Verify cleanup races and crashes before file creation, after
      installation and after action commit across the production paths. Preserve
      newer files and retained recovery evidence when interrupted work is inspected.
      The [production interruption and cleanup evidence](../filesystem/action-filesystem-coverage.md#production-assets-and-cleanup)
      covers managed service process death, deletion acknowledgment, changed or
      newer targets, symlink replacement and immutable hashes after timestamp reset.
      The broader image crash suite also passes with bounded child heaps.
- [x] P5-05 Enable mandatory guards only after P1-01 through P5-04 and their
      verification pass. Confirm the shipping defaults use production capture,
      enrollment and stamped routing. `openServiceDb` and `getServiceDb` validate
      and activate enrollment before returning writable service connections.
      [Startup checks](../../packages/kozane/src/lib/server/workspace-startup.test.ts)
      cover populated, custom-path, cached, memory and interrupted workspaces,
      refusal of unsupported epochs and unsafe files before reservation. Real CLI
      checks verify captured seeding and default imports. Static export retains
      its separate source reader.

P5 implementation and verification are complete. The user confirmed all CI checks
passed after `d4e3dcff`, including the final P5 implementation at `d667b06b` and
its source and browser regression follow-up. The
[PR brief](action-stamping-pr.md) records the tested checkpoint and review evidence.

Done when all filesystem paths have durable evidence, asset protection survives
crashes and cleanup, and version one can ship with mandatory guards.

## PR checkpoint

- [x] PR-01 Confirm all phases 1–5 tasks are checked with evidence. Review the
      write inventory, restoration and migration boundaries, and filesystem coverage
      together. Resolve remaining opt-in or prototype gaps in the shipping path.
      The [checkpoint review map](action-stamping-pr.md#review-map) joins the
      production entry points and acceptance evidence. The original 44 contract,
      production routing and filesystem checks passed locally. After contract
      consolidation, all 23 current audit checks passed at `d095a942`. Active guides now
      distinguish mandatory managed capture from explicit portable embeddings.
- [ ] PR-02 Publish or update the stamping and restoration PR with its scope,
      behavior, compatibility changes, validation and remaining sync work. Require
      passing browser runtime verification in CI.
      The [final title and description](action-stamping-pr.md) and all cleanup
      acceptance evidence are ready. The user confirmed all CI tests passed after
      `e8d15cb5`, including the previously missing browser and matrix checks.
      GitHub access is unavailable here, so PR publication or update and its
      current remote state remain unverified. No PR was created or updated in
      this documentation follow-up.
- [ ] PR-03 Address review and CI failures and complete the repository's PR
      process before starting phases 6–9.

Continue with the [later sync checklist](action-sync-tasks.md) after this
checkpoint. Start with phase 6 policy decisions before implementing the protocol.
