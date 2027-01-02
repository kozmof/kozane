# Retained compatibility corpus

These databases preserve stored data produced through the packed public core package.
Run `pnpm check:core-package` to verify their hashes and recorded view outcomes with
the current candidate. This check opens copies in wasm memory and requires read-only
validation. It never generates replacement fixtures or expectations.

The `core-0.1.0-rc1-wasm` cohort retains four databases and eleven selection
outcomes. They cover empty workspaces, a sole namespace, multiple namespaces without
a default, an explicit default, missing selections, shared scopes across namespaces,
Unicode, omitted card options, nullable width and content at the configured limit.
The manifest records the migration ID, package version, source revision, exact
producer archive hash, Drizzle version, wasm version, SQLite engine and Node runtime.
This producer is an unpublished candidate running the wasm driver under Node.

The `core-0.1.0-rc2-libsql` cohort adds the same public-service scenarios through
`@libsql/client` and Drizzle's libsql adapter. Driver-owned transactions and the native
migration batch produce four original files with eleven recorded outcomes. The packed
candidate's wasm reader accepts all 22 outcomes across both cohorts. Both cohorts remain
unpublished release candidates.

The `core-0.1.0-rc3-wasm-boundaries` and `core-0.1.0-rc4-libsql-boundaries` cohorts add
two fixtures per driver. One retains harmless whitespace and comments in the migrated
schema plus SQLite-owned statistics created by `ANALYZE`. The other holds exactly
2,097,152 bytes of valid SQLite data populated through public card services. It has
no appended file padding. These four earlier cohorts retain twelve databases and
26 recorded view outcomes.

The `core-0.2.0-migration20-wasm` cohort retains four new databases produced by the
packed candidate at source revision `5e16037`. It uses migration
`0020_taskspace_local` and records eleven view outcomes. Its manifest pins the
producer archive and driver versions.
These eleven outcomes now join the earlier-ID checks.

The `core-0.2.0-migration21-wasm` cohort retains four databases produced by the
packed candidate at source revision `4ff3e6b`. It uses migration
`0021_local_file_operation` and records eleven view outcomes.

The `core-0.2.0-migration22-wasm` cohort retains four databases produced by the
packed candidate at source revision `489f261`. It uses migration
`0022_taskspace_file_operations` and records eleven view outcomes.

The `core-0.2.0-migration23-wasm` cohort retains four databases produced by the
packed candidate at source revision `4d4737f`. It uses migration
`0023_taskspace_directory_operations` and records eleven view outcomes.

The `core-0.2.0-migration24-wasm` cohort retains four databases produced by the
packed candidate at source revision `17b6269`. It uses migration
`0024_local_operation_abandonment` and records eleven view outcomes. These earlier
cohorts retain thirty-two databases.

The `core-0.2.0-migration25-wasm` cohort retains two boundary databases produced by
the packed candidate at source revision `28c1e83`. It uses migration
`0025_local_image_upload` and records two view outcomes. The fixtures preserve
schema formatting and SQLite statistics and the exact recovery-size boundary.

The `core-0.2.0-migration25-wasm-basic` cohort adds four databases from the same
source revision with eleven service-scenario outcomes. The corpus now has
thirty-eight databases at migration 25.

The `core-0.2.0-migration26-wasm` cohort adds four databases produced by the
packed candidate at source revision `1504311`. It uses migration
`0026_local_asset_manifest` and records eleven service-scenario outcomes. These
earlier cohorts retain forty-two databases.

The `core-0.2.0-migration27-wasm` cohort adds four databases produced by the
packed candidate at source revision `a7a4fc6`. It uses
`0027_local_recovery_checkpoint` and records eleven service-scenario outcomes.
These earlier cohorts retain forty-six databases.

The `core-0.2.0-migration28-wasm` cohort adds four databases produced by the
packed candidate at source revision `33c1ee4`. It uses
`0028_local_recovery_shared_history` and records eleven service-scenario outcomes.
These earlier cohorts retain fifty databases.

The `core-0.2.0-migration29-wasm` cohort adds four databases produced by the
packed candidate at source revision `c5766f9`. It uses
`0029_local_recovery_assets` and records eleven service-scenario outcomes.
These earlier cohorts retain fifty-four databases.

The `core-0.2.0-migration30-wasm` cohort adds four databases produced by the
packed candidate at source revision `63e0f39`. It uses
`0030_local_recovery_executions` and records eleven service-scenario outcomes.
These earlier cohorts retain fifty-eight databases.

The `core-0.2.0-migration31-wasm` cohort adds four databases produced by the
packed candidate at source revision `4bce222`. It uses
`0031_local_recovery_actions` and records eleven service-scenario outcomes.
The corpus now has seventeen cohorts and sixty-two databases. Packed core and
client checks verify eleven current-ID outcomes and 149 earlier-ID envelope
outcomes without changing older fixtures.
Each manifest pins its producer archive, database hashes and driver versions.
Chromium execution for the schema-20 through schema-31 cohorts remains pending.

The `core-0.2.0-migration40-wasm` cohort adds four databases produced through
the packed public package with `0040_action_history`. The corpus now retains
98 databases. Packed checks verify eleven current-ID view outcomes and 248
earlier-ID envelope outcomes. Earlier fixtures and producer archives are unchanged.
Browser restoration of the new cohort runs in CI.

Add a new cohort explicitly after building the intended candidate.

```sh
node scripts/check-core-package.mjs --bootstrap-corpus=<new-cohort-id>
```

Select the locked libsql producer explicitly when adding a native cohort.

```sh
node scripts/check-core-package.mjs --bootstrap-corpus=<new-cohort-id> --corpus-driver=libsql
```

Select boundary scenarios to create schema-formatting and recovery-limit fixtures.

```sh
node scripts/check-core-package.mjs --bootstrap-corpus=<new-cohort-id> --corpus-scenarios=boundaries
```

Combine `--corpus-scenarios=boundaries` with `--corpus-driver=libsql` for the native driver.
Both generators use the same public-service scenarios. The libsql producer installs its
exact dependency graph from the repository lock in the isolated consumer, including native
platform artifacts. It does not import workspace core code. If the temporary mount blocks
native library execution, use an executable temporary directory, such as
`TMPDIR=/workspace/tmp` in the development workspace.

The bootstrap refuses an existing cohort name. Retain the original `producer.tgz`,
database bytes, manifest and index hashes in Git. Do not regenerate an old cohort
when a candidate rejects it. Investigate the regression or record an intentional
migration-ID change with explicit compatibility expectations.

The packed check also compares the current index with every committed index
reachable from HEAD. Earlier records must remain unchanged and in the same order. Each historical
manifest hash pins its expectations, producer metadata and original byte hashes. Rewriting
a fixture and all its current hashes still fails. Review remains necessary for changes
to validators, normalization, services and drivers.

Run `pnpm test:restoration-harness` to build the isolated browser harness and restore
every recorded selection under Chromium. CI includes this command in its browser job.
The browser cases verify fetched fixture hashes, require successful restoration, preserve
the saved envelope and compare the recorded view summaries. Browser execution of these
retained corpus cases passed in CI. Two additional earlier-ID envelope-policy cases
await CI execution. They do not claim to be historical producer fixtures.

Run `pnpm check:compatibility-retention` to check current bytes and Git retention without
building a candidate. This requires a full checkout. CI uses `fetch-depth: 0`, and a shallow
clone fails with instructions to fetch the missing history. Commit the initial corpus before
running release checks.

Run `pnpm release:check:core` or `pnpm release:check:client` to run packed candidate
checks, the client style browser case and all Chromium restoration cases. Each package's
`prepublishOnly` hook invokes its command before normal source publication.
The internal pack step runs its build hook without re-entering the publication hook.
Install the pinned Chromium runtime before running the release check.

Same-ID fixtures must still validate and match their original view summaries. A producer ID
from earlier in the candidate's bundled migration history is incompatible with recovery.
The packed check verifies that its envelope rejects with `incompatible`. Browser cases
require validated sample fallback before deletion. A failed sample preserves the copy.
Unknown producer IDs and malformed candidate histories block release checks.

When introducing a new migration ID, retain a new producer cohort through that candidate's
packed public services. The check requires at least one cohort for the current ID, so a run
containing only incompatible old fixtures cannot pass. Earlier fixtures and their recorded
outcomes remain unchanged. Any intentional acceptance restriction still needs a new bundled
migration record and review. Same-ID validator regressions cannot be relabeled incompatible.

Current-ID outcomes also pass through the packed client namespace, snapshot, tags and map
readers. Both source publication paths enforce this check. All retained corpus restoration
cases passed in CI under P3-18. New client browser cases still require CI execution.
