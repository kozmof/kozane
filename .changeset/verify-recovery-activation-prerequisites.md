---
"@kozane/core": minor
"kozane": patch
---

Add a recovery activation preflight that requires installed initial bookkeeping,
the exact restored ledger and sequence head, matching current shared rows and
retained image authority. Protect every managed SQL row and sequence counter
through trusted host verification without creating activation authority.

Expose a Node preflight that rechecks staged artifact identities and physical
image bytes under the destination writer lock without the source workspace.
Epoch guards and write activation remain separate work.
