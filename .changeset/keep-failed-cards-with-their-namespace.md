---
"@kozane/client": patch
"kozane": patch
---

Keep a card whose save fails after the user opens another namespace, and restore it only in its own.
Failed cards now outlive the composer and a board reload. Save an uploaded image again into a
partition that still exists, and never into a namespace opened during its upload.
Confirm renames of symlinks and renames that change only letter case, which reported an error
after they had succeeded.
