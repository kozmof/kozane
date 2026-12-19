---
"@kozane/core": patch
"kozane": patch
---

Require shared service calls in enrolled workspaces to use their owning captured
handler, including operations that change no rows. Roll back caught admission
failures while preserving ordinary unenrolled transactions and local taskspace
path and observation updates.
