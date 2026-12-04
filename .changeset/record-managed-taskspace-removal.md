---
"kozane": patch
---

Confirm managed HTTP taskspace deletion through a prepared shared action after journaled disk work. Commit shared removal and verified local confirmation together before capture publication, preserving pending recovery evidence after failed confirmation. Keep disk deletion and local journals outside shared replay.
