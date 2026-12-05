# Durable action history storage

Schema 40 adds durable action history tables. Application writes continue to use
in-memory groups unless a trusted host supplies persistent capture. This migration
does not install application capture triggers, enroll a workspace or activate sync.

## Stored records

| Table | Purpose |
| --- | --- |
| `action` | First-record sequence, original invocation and bindings, root and parent identity, kind, contract, device, epoch, HLC and schema metadata |
| `action_effect_set` | One root execution identified as origin, rebase or authoritative, with an explicit publication flag |
| `action_execution` | Actual invocation, bindings, parent and entry ordinal for each action that ran in a set, including actions with no effects |
| `action_effect` | Ordered full before and after row images, complete row key and execution attribution |
| `action_context` | One persistent context row with root, set and current action markers, independent effect and execution counters, and execution mode |

The first-record sequence is a SQLite integer. Read it with the tagged SQL codec
or a decimal-string query rather than converting it through a JavaScript number.
Tests preserve a sequence beyond the JavaScript safe integer range.

Original children require an existing parent with matching root, contract, schema,
device and epoch metadata. A root references itself and has no parent. Executions
belong to the same root, kind and contract as their original action. Their actual
parent relation is retained separately from the original relation.

## Publication and immutability

Effect sets start pending. Publication requires the root execution at ordinal
zero, contiguous execution and effect ordinals, and parents that precede their
children in the same set. Empty effect sets remain valid when their root ran.
Foreign keys are deferred to the transaction boundary and remain enforced at
commit. Only one origin set can exist for a root.

Original invocations and bindings may be finalized before the root's first set
is published. Identity, routing metadata and first-record sequence cannot change.
Once a set completes, the root's original records, that set and its executions
and effects are immutable. Later rebase and authoritative sets retain independent
invocations and effects without replacing originals. An omitted child has no
execution in the later set.

Effects are append-only even before publication. SQL duplicate checks refuse
replacement and ignored inserts independently of recursive trigger settings.
Completed records cannot be deleted through ordinary SQL. Retention and purge
protocols remain pending.

Effects accept only the 12 shared application tables. SQL checks require JSON
row-key and image objects and the before/after null pattern for each operation.
The trusted writer must still validate complete tagged rows, binding contents
and invocation envelopes. Storage constraints do not replace the row codec or
reconstruction checks.

The context starts clear in record mode. Setting active markers requires a pending
set and, when present, an execution in that set. Restore and migrate modes require
empty markers and zero counters. The singleton cannot be deleted or replaced.
Mode storage alone grants no capture, restoration or migration authority.

## Imports and recovery

History tables are excluded from application capture, shared projections, portable
local snapshots and version 26 JSON dumps. JSON imports leave existing history
and context unchanged and ignore transported history fields. History belongs in
the retained-history protocols rather than the application table map.

Shared replacement has no foreign keys into history. Destination preservation
receipts include these tables, and isolated validation requires empty history
with one clear default context. Fresh local and shared-only staging also require
this empty state before isolated validation. They accept the default context and
refuse retained actions or another context mode. Shared and portable local coverage remains
12 and 14 tables, with three separate destination authorities.

Action contracts 1–7 now accept schema 40 while retaining their earlier supported
schemas and handler meanings. The compatibility corpus verifies upgrades from
retained earlier databases. No action contract or JSON format version changes.

## Remaining integration

Production capture must publish these records in the owning data transaction,
bind workspace and epoch authority, verify complete receipts and connect image
retention. Initial baseline activation, migration transitions, durable outcomes,
restoration installation and sync bookkeeping remain separate work.

The fixed native, WASM and browser capture gates include storage constraints,
publication, immutability, failed transaction and upgrade tests. Browser runtime
verification runs in CI. See [capture checks](action-capture-prototype.md#run-the-checks)
and the [task list](action-stamping-tasks.md).
