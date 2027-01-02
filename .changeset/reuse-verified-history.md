---
"kozane": patch
---

Make card operations faster in a running server. Each write used to read and verify the whole action
history. The server now remembers what it verified on its own connection and checks only the new
action. It verifies everything again after any other change to the database, an error or a restart.
