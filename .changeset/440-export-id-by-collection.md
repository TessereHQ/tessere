---
'@tessere/dsl': patch
---

`tessere export components --type` says where a block's id is required and where it is refused, whatever its type says: `--type LogStep`, and the other steps, give `required in Workflow.Steps and BundleStep.Steps, none in ForEachStep.Step, SwitchStep.Case.Step and SwitchStep.Default.Step`, rather than only `id?`, which made the id look optional in a workflow's `Steps`.
