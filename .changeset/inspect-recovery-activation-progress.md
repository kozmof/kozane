---
"@kozane/core": patch
---

Add read-only recovery activation progress inspection. Verify committed phases
and current materialization in one snapshot, reject inconsistent authority and
preserve later captured work without writes or validation database allocation.
