---
"kozane": patch
---

Refuse image upload completion when triggers change any manifest owner or upload outside the declared batch. Preserve unselected history, abandonment evidence and exact SQL metadata, and roll back dependent card writes after refused publication.
