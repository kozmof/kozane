---
"@kozane/core": minor
"kozane": patch
---

Retain the ordered applied history of activated recovery destinations. Seed the
list during activation, append completed captured runs atomically and expose
`readActiveRecoveryMaterialization` for verified checkpoint capture in one snapshot.
