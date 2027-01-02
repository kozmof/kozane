---
"@kozane/core": minor
---

Add internal opt-in SQL capture hooks for action groups and replay. Capture exact intermediate row images and handler attribution across all shared tables, remove temporary guards before durable history publication, and roll back capture state with failed transactions or savepoints. Workspace enrollment and persistent capture activation remain pending.
