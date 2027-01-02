---
"@kozane/client": patch
"@kozane/core": patch
"kozane": patch
---

Keep card text whose save fails after the user opens another card or draft, and offer to restore it.
Bind one clock per JSON import, so backups with more than 33,000 cards without a creation time can be
imported. Compare and record the real paths of taskspaces found by `kozane taskspace scan`.
Let writes wait while another process prepares the workspace, and name `kozane db migrate` when
that preparation was interrupted.
