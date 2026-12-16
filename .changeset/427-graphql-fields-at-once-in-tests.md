---
'@tessere/runtime': patch
'@tessere/listener-graphql': patch
---

In `tessere test`, a GraphQL query whose fields run the same workflow at once, such as a field of each item of a list, or workflows that share a definition, is answered as the service answers it, instead of failing with `Internal error` because the workflow "depends on itself". Its chapter of the agent skill no longer says to mock the workflow.
