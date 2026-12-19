---
"@kozane/core": minor
"kozane": patch
---

Replace the SQL wall-clock fallback with explicit timestamp validation for new card inserts. Preserve existing rows during migration and exact historical timestamps during trusted restoration. Keep import timestamp normalization in action bindings and support schema 46 across retained action contracts.
