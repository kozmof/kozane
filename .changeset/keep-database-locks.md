---
"kozane": patch
---

Prevent lost edits after a CLI command writes to a workspace that the server has open. The server
checked for changes by opening and closing the database file, which released its SQLite locks. A CLI
command could then delete the write-ahead log that the server still used. The server reported later
edits as saved, but other processes never saw them.
