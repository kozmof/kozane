---
"@kozane/core": minor
---

Add a consistent-snapshot reader for canonical action history. Return immutable
originals and completed origin, rebase and authoritative execution sets with
exact sequence strings and full tagged effects. Validate record structure,
attribution and within-set image chains, and refuse partial or malformed history.

Trusted hosts can replay from loaded original invocations and bindings. Baseline
selection, materialization order, enrollment and recovery activation remain
separate responsibilities.
