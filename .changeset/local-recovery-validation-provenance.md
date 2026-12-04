---
"@kozane/core": patch
---

Reject temporary schema objects during local recovery capture and validation. Recheck the local schema after checkpoint readers return, read snapshot rows from the main database, and require complete bundled migration history before isolated local validation loads any rows. Preserve persistent data after refused capture or validation.
