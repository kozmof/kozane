---
"@kozane/core": patch
"kozane": patch
---

Make CLI edits faster in workspaces with a long history. The first write on a connection now reads and
verifies the whole action history once instead of several times.
Edits also refuse a second row for the action sequence, which the quick check did not read.
