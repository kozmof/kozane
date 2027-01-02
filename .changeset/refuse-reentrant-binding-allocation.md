---
"@kozane/core": patch
---

Refuse reentrant allocation of the same binding path while its source callback is running. Keep recorded IDs and clocks consistent with replay and release unfinished paths after source failures.
