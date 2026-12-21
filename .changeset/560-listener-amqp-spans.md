---
'@tessere/listener-amqp': minor
---

**Breaking:** A message's spans mirror the script. Its consumer span is named for the listener, `AmqpListener(shop)`, where it was named for its address, `process /queues/orders`, which its `messaging.destination.name` still gives. The routes of its address are now tried inside it, each in a span of its own, `Route(placed)`, with the result of its condition as `tessere.condition`, and the route that takes the message holds the runs of the workflow or agent it calls, a run again after a failure beside the one before it. A message that no route takes now has a span too, with `tessere.outcome` `unmatched` and a false `Route` for each route of its address. Each span gives its block as `tessere.block.type` and `tessere.block.id`, and where it is written as `code.file.path` and `code.line.number`. `tessere.route.id` stays on the consumer span, set once its routes have been tried, and the listener's events are emitted in it.
