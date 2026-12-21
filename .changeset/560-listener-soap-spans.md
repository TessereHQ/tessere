---
'@tessere/listener-soap': minor
---

**Breaking:** A call's spans mirror the script. Its server span is named for the listener, `SoapListener(shop)`, where it was named for its service and operation, `OrderService/PlaceOrder`, which its `rpc.service` and `rpc.method` still give: sampling rules, queries and alerts keyed on the old span names must move to them. Inside it, the route that takes the call, `Route(place-order)`, each handler and responder tried, and a responder that replaces a fault of the listener's own, such as `Responder(sender)`, have spans of their own, named as the script writes them, with `tessere.condition` for a responder's condition. One of the listener's own `Handlers` or `Responders` that a route reaches through an alias keeps its `@`, as `Handler(@check-user)`. Each span gives its block as `tessere.block.type` and `tessere.block.id`, and where it is written as `code.file.path` and `code.line.number`.
