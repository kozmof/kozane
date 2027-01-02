---
"@kozane/core": patch
"kozane": patch
---

Enroll normal CLI and server workspaces before shared writes. Discover and reserve
baseline images in the staging transaction, validate exact rows and bytes before
activation, and resume interrupted startup only through explicit database migration.
Keep prior history when adopting a known older epoch.

Commit action history, retained image manifests and upload completion together.
Keep historical images after their last live reference disappears. Preserve newer
or changed deletion targets, immutable image identities and pending cleanup
evidence. Keep static export on its separate source reader.
