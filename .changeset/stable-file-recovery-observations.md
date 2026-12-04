---
"kozane": patch
---

Verify file identity, size and nanosecond modification metadata across recovery content reads. Refuse stale matching bytes after file or parent replacement, preserve pending evidence and newer files, and roll back confirmation if the final read changes.
