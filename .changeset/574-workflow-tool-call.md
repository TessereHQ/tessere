---
'@tessere/workflow': minor
---

While the operator captures `prompts`, which is experimental, the run of a workflow that an agent calls as a tool carries the tool call's arguments and result, as `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result`, masked by its `Params` and `Result`.
