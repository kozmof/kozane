---
"@kozane/core": minor
"kozane": patch
---

Add contract version 6 for taskspace identity reattachment and route CLI scan reattachment through it. Record the discovered ID, exact name, selected namespace and one creation clock. Keep local attachment updates atomic before capture publication, preserve marker handling and continued scanning after failures, and leave destination attachments untouched during shared replay.
