# Action stamping pre-PR cleanup tasks

Complete CL-01 through CL-09 before opening the stamping and restoration PR
(PR-02 in the [completion checklist](action-stamping-tasks.md)). The
[merge plan](action-stamping-merge-plan.en.md) defines the scope and rationale.
CL-01 is complete. CL-02 through CL-09 remain open. Earlier phase 1–5 evidence
does not establish completion of the remaining cleanup.

Follow the order below. Keep task IDs stable and add evidence links when closing
a task. Preserve supported database upgrades, exact restoration and filesystem
recovery throughout the cleanup.

Run focused local checks as each task changes behavior. The user will run full CI
after cleanup implementation and local verification are complete. Keep CL-09 open
until the final CI evidence is recorded.

## Remove compatibility and duplicate paths

- [x] CL-01 Remove old-client compatibility. Remove the combined taskspace rename
  `PATCH`, directory movement in `renameTaskspace`, its legacy combined journal
  and recovery, `managed-taskspace-rename-action.ts`, and V1 local-only lifecycle
  handlers. Remove the read-only fallback and HTTP error mappings after checking
  current-client usage. Resolve whether CLI layout movement is sufficient when
  directory rename leaves the UI. Record the `@kozane/client` breaking change in
  release notes. Preserve the filesystem recovery and legacy layout handling
  listed in [what stays](action-stamping-merge-plan.en.md#6-what-stays).

  The first batch (`9193e465`) removes the page-data fallback and duplicate-name status 400
  overrides. [Client selection checks](../packages/kozane/src/lib/client-session.test.ts)
  cover explicit metadata and embedded-data precedence.
  [Loader checks](../packages/kozane/src/lib/server/page-client.test.ts) cover live
  read-only servers and static exports. [HTTP adapter checks](../packages/kozane/src/lib/server/http/api-handler.test.ts)
  and the [client mutation contract suite](../packages/client/tests/client/mutation-contract.test.ts)
  cover status 409 and the conflict code. The [release note](../.changeset/require-explicit-page-client-metadata.md)
  records these integration changes.

  First-batch validation passed with 435 tests across 20 focused Vitest suites,
  `pnpm check` (no errors or warnings), `pnpm exec oxlint` and `git diff --check`.
  This evidence covers the first batch.

  The second batch removes the combined rename endpoint, its journal and recovery
  branches, both obsolete rename wrappers and V1 local-only lifecycle declarations.
  Shared lifecycle handlers remain in versions 2–8 until CL-05. The
  [contract checks](../packages/kozane/src/db/api/action-taskspace-v2.test.ts)
  verify refusal of removed V1 kinds. The [route checks](../packages/kozane/src/routes/[namespaceId]/api/taskspaces/[taskspaceId]/server.test.ts)
  retain deletion capture and rollback coverage. [Directory checks](../packages/kozane/src/lib/server/taskspace-service/directory-operation.test.ts)
  and [recovery checks](../packages/kozane/src/lib/server/taskspace-service/recover-directory.test.ts)
  cover layout and removal, including refusal of obsolete intents without changing
  files or evidence. The fixed capture inventory retains its 87 remaining suites.

  CLI layout movement through `kozane doctor --fix` is sufficient for this PR.
  The UI changes labels only. [CLI layout checks](../packages/kozane/src/cli/lib/taskspace-layout-journal.test.ts)
  cover complete path plans and preserve large integer, REAL, text and blob
  observations through interrupted confirmation recovery. Layout readers omit
  unnecessary timestamps. The [breaking-change release note](../.changeset/remove-combined-taskspace-renames.md)
  covers the client endpoint and core contract changes. File recovery, managed
  deletion and legacy layout handling remain supported.

  Second-batch validation passed with 702 tests across 23 focused suites, followed
  by 116 route and recovery checks, 44 CLI layout checks and 24 source/spec audit
  checks. Both inventory runner suites passed all 13 checks. Final `pnpm check`
  reported no errors or warnings, and lint and whitespace checks passed.
  The full native gate remains incomplete after a worker `EPIPE` on the first
  attempt. The isolated retry passed 20 suites before stalling and was stopped.
  Full native, WASM, browser and CI validation remain required by CL-09.
- [ ] CL-02 Remove managed-host opt-in branches. Remove optional `recording?`
  arguments and unrecorded managed write paths. Keep the explicit
  `@kozane/core/actions` boundary for portable embeddings that supply trusted
  capture and recovery. Verify normal CLI and server startup still establish
  mandatory enrollment and capture.
- [ ] CL-03 Clean up write entry points and duplicate implementations. Replace
  production `composeWrite` usage and remove exported `*InTx` bypasses while
  preserving transaction ownership and atomic host bookkeeping. Remove the legacy
  local JSON replacement helper. Merge standalone inventory repair into captured
  production repair. Verify shared replacement, image handoff and requested repair
  remain atomic. Record removed published APIs as an `@kozane/core` breaking change
  in release notes. List affected exports and give migration guidance to the
  supported action boundary while preserving caller-owned transaction needs.
- [ ] CL-04 Move prototype-dependent tests to production implementations, then
  remove `test-utils/action-capture.ts`, `action-epochs.ts` and
  `action-initialization.ts`. The plan currently identifies 108 affected test
  files. Resolve whether persistent recording is included now or deferred before
  removing the persistent-capture prototype. Preserve the fixed native, Node WASM
  and browser gate coverage and update suite inventories when paths change.

## Consolidate contracts and formats

- [ ] CL-05 Consolidate contracts V1–V8 into contract version 1 using the latest
  semantics. Resolve which local-only kinds remain in the registry. Switch
  production callers and client operation kinds to the consolidated registry and
  types. Rename public APIs whose names include a version. Keep persisted
  `contract_ver` and version-based selection for future contracts. Replace obsolete
  per-version tests with final-behavior coverage.
- [ ] CL-06 Squash migrations 0020–0048 into 0020. Generate the schema changes
  from the 0019 snapshot and preserve required data migrations and all handwritten
  DDL, including triggers, checks, defaults, unique indexes and foreign keys with
  their deferral semantics. Follow the schema preservation requirements in
  [section 3.3 of the merge plan](action-stamping-merge-plan.en.md).
  Include taskspace-local data transfer, explicit timestamp refusal,
  enrollment guards and baseline/epoch infrastructure. Exclude the removed combined
  rename kind. Regenerate migration metadata, snapshots, generated migrations and
  the schema manifest. Update schema numbers and supported ranges. Verify populated
  main schema 19 and supported rc databases upgrade without data loss. Compare the
  resulting live schema with schema 48 from a fixed pre-cleanup revision, allowing
  only explicitly reviewed cleanup differences. Verify constraint enforcement and
  deferred foreign keys independently of the regenerated manifest. Document
  that branch-build development databases must be recreated.
- [ ] CL-07 Consolidate JSON formats 10–26 into format 10 and rebuild the
  compatibility corpus. Keep reading formats 7–9. Remove the 30 unreleased cohorts
  identified in the plan, create one cohort for the squashed 0020 and retain all
  four 0.1.0 rc cohorts. Document the exception to the corpus append-only policy
  as limited to unreleased cohorts. Update `scripts/compatibility/retention.mjs`
  with the replacement so package verification accepts only removal of the exact
  30 historical records from a fixed pre-cleanup index revision. Keep all other
  historical records unchanged and in order, and keep fixture validation active.
  Verify the permitted replacement passes and protected record removal,
  alteration or reordering fails. Verify replacement and future cohorts remain
  protected. Verify legacy JSON imports and final-format round trips.

## Set operational limits and verify completion

- [ ] CL-08 Decide a minimal retention and purge policy for deletions and text.
  Address retained copies in baselines, history/effects, inputs, recovery records
  and assets where applicable. Record supported behavior and limits in
  [the PR brief](action-stamping-pr.md) before opening the PR. Keep remaining
  protocol policy work in the [sync checklist](action-sync-tasks.md).
- [ ] CL-09 Verify the final cleanup and update its evidence. Rerun full CI,
  including native, both Node versions, Node WASM, browser capture and end-to-end,
  package checks and coverage. Repeat P4-08 checks for the corpus, populated
  upgrades, restoration constraints, corrupt images and interrupted activation.
  Rerun the contract, production routing and filesystem audit suites (44 checks at
  the previous checkpoint). Update the completion checklist, PR validation record
  and review map, migration references and contract names. Rewrite the PR brief
  around the final cleanup scope and remove claims about fixtures or adapters
  deleted by this work. Link final validation to the tested revision.

Done when all nine tasks have acceptance evidence and the PR materials describe
the final implementation. Then continue with PR-02 and PR-03.

The sync appendix's [required verification cases](action-stamping-merge-plan.en.md#required-sync-verification)
belong to phases 6–9. Implement them with the sync work after the stamping PR.
