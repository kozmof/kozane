---
"kozane": patch
---

Make edits faster after an image upload, after a server start and in workspaces with a long history.
An upload no longer causes a complete check of the action history. The server makes that check in the
background shortly after its first page. Each edit compares stored image records once instead of four
times. Open boards no longer load their data again after a commit that changed nothing.
