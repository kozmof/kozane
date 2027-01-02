---
"@kozane/core": minor
"kozane": patch
---

Add action contract 8 with namespace-move identity bindings keyed by the destination and exact source name. Route new HTTP and CLI namespace moves through this contract so replay can skip matching names while retaining the remaining recorded IDs. Earlier contracts keep their existing allocation paths.
