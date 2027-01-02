---
"kozane": patch
---

Close the record of a taskspace or file operation that was refused without changing the disk. Such
refusals no longer fail `kozane doctor` or block attachment and layout moves. Create and attach
taskspaces through symlinks by recording the real directory. Refuse a symlinked `.kozane` or
`kozane.db` before migrating, and name the repair.
