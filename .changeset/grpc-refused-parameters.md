---
'@tessere/listener-grpc': patch
---

`tessere export components` and the editor say what a `GrpcListener` answers when a workflow's or an agent's `Params` refuse a call's parameters: `INTERNAL`, as a mistake in the script, and not `INVALID_ARGUMENT`.
