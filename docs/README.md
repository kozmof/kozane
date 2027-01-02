# Documentation

Use these guides to run Kozane, work on its code and inspect recovery data.
The [project README](../README.md) covers installation and the main workflows.

| Task                              | Start here                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Use the browser                   | [Browser guide](guides/browser-ui-handbook.md)                                                                           |
| Run a production workspace        | [Production](guides/production.md), [security boundaries](guides/security-matrix.md)                                     |
| Look up commands or HTTP requests | [CLI reference](../spec/cli.md), [HTTP reference](../spec/http.md)                                                       |
| Choose checks for a change        | [Verification](testing/verification.md)                                                                                  |
| Understand captured writes        | [Write boundaries](actions/core-write-boundaries.md), [action contracts](actions/action-contract-inventory.md)           |
| Work with files and images        | [Local file operations](filesystem/local-file-operations.md), [image upload staging](filesystem/image-upload-staging.md) |
| Capture or restore a workspace    | [Recovery guide index](recovery/README.md)                                                                               |
| Investigate runtime or CI cost    | [Performance reports](performance/README.md)                                                                             |
| Review outstanding work           | [Plans](plans/README.md)                                                                                                 |

## Action and storage contracts

Start with [composition](actions/action-composition.md),
[execution scopes](actions/action-execution-scopes.md) and
[capture ownership](actions/action-capture-scope.md).
[How card operations stay fast](guides/operation-latency.md) explains which checks an edit can skip and why.
[History storage](actions/action-history-storage.md) describes the SQL ledger.
[Enrollment](actions/action-workspace-enrollment.md) and
[workspace recovery](actions/action-workspace-recovery.md) describe its lifecycle.

[Data retention](actions/action-data-retention.md) defines what a device keeps.
[Image manifests](actions/action-asset-manifests.md) and
[manifest retention](actions/asset-manifest-retention.md) cover retained image owners.
[Production routing](actions/action-stamping-production-routing.md) and the
[filesystem coverage inventory](filesystem/action-filesystem-coverage.md) map these
contracts to application writers.

## Operations and development

[Release preparation](guides/releases.md), [cache behavior](guides/cache.md) and
[HTTP errors](guides/http-errors.md) supplement the production guide.
Use the [verification guide](testing/verification.md) for commands and CI gates.

## Historical material

The [archive index](archive/README.md) separates earlier stamping progress and
prototype design notes from current guides. Active review tasks and future sync
work remain in [plans](plans/README.md). Historical benchmark data stays beside
its [performance reports](performance/README.md).
