---
"kozane": patch
---

Allow the opt-in staged JSON runner to record explicitly requested inventory
repair in the import transaction. Preserve staged image protection and roll back
import rows, repair and captured history together when either action fails.
