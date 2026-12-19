---
"kozane": patch
---

Record CLI inventory repair and post-import repair through version 3 actions with an explicit workspace-wide target. Preserve repair results, no-op output, card timestamps and local metadata. Keep post-import repair in its separate transaction so a repair failure preserves the committed import and backup.
