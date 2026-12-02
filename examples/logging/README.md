# Logging example

A small order service that shows how a Tessere service logs: the app log kept apart from the system log, more detail for one step, and records the script writes on purpose. The [User Guide](../../docs/user-guide.md#logging) explains each part.

`POST /orders` takes an item and a quantity. The workflow looks up how many of the item there are, and accepts the order with a 201 if there are enough, or refuses it with a 409 if not.

## Run it

```bash
tessere run --script examples/logging/index.tess
```

In another terminal, place an order that can be met, and one that can't:

```bash
curl -X POST localhost:8080/orders -H 'content-type: application/json' -d '{"item":"tea","quantity":2}'
# 201 {"accepted":true,"message":"2 tea ordered"}

curl -X POST localhost:8080/orders -H 'content-type: application/json' -d '{"item":"tea","quantity":12}'
# 409 {"accepted":false,"message":"Only 10 left"}
```

## What it writes

The service writes two logs, to two places:

- The **system log**, about the service itself, goes to stdout: as lines for reading when stdout is a terminal, and as JSON lines when it's redirected to a file or a pipe. The distribution sets it up, and the script can't change it. `LOG_FORMAT=json` or `LOG_FORMAT=pretty` picks one format wherever it goes.
- The **app log**, about what the application does, goes to stderr in a format for reading, because the script's `Logger` block says so.

The system log, at the default level, `info`, in a terminal:

```
… INFO  system The service is starting {"distribution":"@tessere/tessere","version":"0.1.0","script":"examples/logging/index.tess"}
… INFO  system The HTTP listener started {"listener":"api","host":"0.0.0.0","port":8080}
… INFO  system The service started {"project":"Logging","listeners":["api"]}
```

And redirected, as `> system.log` writes it:

```
{"timestamp":"…","level":"INFO","stream":"system","message":"The service is starting","event":{"distribution":"@tessere/tessere","version":"0.1.0","script":"examples/logging/index.tess"}}
{"timestamp":"…","level":"INFO","stream":"system","message":"The HTTP listener started","event":{"listener":"api","host":"0.0.0.0","port":8080}}
{"timestamp":"…","level":"INFO","stream":"system","message":"The service started","event":{"project":"Logging","listeners":["api"]}}
```

The app log for the two orders, with the timestamps, ids and details shortened:

```
… DEBUG app    The step started (component=place-order session.id=495c… workflow.id=place-order workflow.stepId=stock) {"name":"step.started",…}
… DEBUG app    The step completed (component=place-order session.id=495c… workflow.id=place-order workflow.stepId=stock) {…,"data":{"output":10,"duration":0.1}}
… INFO  app    Order placed: 2 tea (component=placed session.id=495c… workflow.id=place-order workflow.stepId=placed) {…,"data":{"item":"tea","quantity":2}}
… INFO  app    The request was answered (component=api session.id=495c…) {…,"data":{"route":"orders","responder":"accepted",…,"statusCode":201,"duration":3}}
… DEBUG app    The step started (component=place-order session.id=c179… workflow.id=place-order workflow.stepId=stock) {"name":"step.started",…}
… DEBUG app    The step completed (component=place-order session.id=c179… workflow.id=place-order workflow.stepId=stock) {…,"data":{"output":10,"duration":0}}
… WARN  app    An order was refused: not enough stock (component=short session.id=c179… workflow.id=place-order workflow.stepId=short) {…,"data":{"item":"tea","wanted":12,"available":10}}
… INFO  app    The request was answered (component=api session.id=c179…) {…,"data":{"route":"orders","responder":"refused",…,"statusCode":409,"duration":0.6}}
```

Each line names where the record comes from: `component`, the block that reported it, and `session.id`, which is the same for every record of one request, so you can follow one order through the log. Inside a workflow, `workflow.id` and `workflow.stepId` name the workflow and the step that was running.

To watch one log at a time, send the other elsewhere: `> /dev/null` leaves only the app log, and `2> /dev/null` only the system log.

## How it works

- **The `Logger` block** sends the app log to a `ConsoleSink` on stderr, in the `pretty` format, from the level in `APP_LOG_LEVEL`, by default `info`. Without the block, the app log would go with the system log: to stdout, in the system log's format, from `LOG_LEVEL`.
- **`logLevel = "debug"` on the `stock` step** writes everything that step does from `debug` up: its start, and its end, with the value it produced. The step's level replaces the app log's while it runs, so its records show even when `APP_LOG_LEVEL` is `warn`. On a `ConnectorStep`, it would show the connector's call as well.
- **`LogStep(short)`** writes a warning for an order that is refused, with the item, the quantity wanted and how many there are. Its `condition` makes it write only then. It comes before the `HaltStep` that refuses the order, since a halt ends the workflow.
- **`LogStep(placed)`** writes a record of each order placed. Its message is a template, worked out each time the step runs, so that it says what was ordered; its level is the same for every record. A log step produces no value, so the workflow's result is still that of its last `DataStep`.

## Try it

| Change                                         | What the app log shows                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `APP_LOG_LEVEL=debug`                          | Everything: for each request, `request.received`, the workflow's start and end, and every step |
| `APP_LOG_LEVEL=warn`                           | Only the refusal, and the `stock` step's records, whose level is its own                       |
| `LOG_LEVEL=debug`                              | The same as before: `LOG_LEVEL` sets the system log's level, and the app log has its own       |
| Uncomment `logLevel = "debug"` on the workflow | Every step of `place-order`, whatever `APP_LOG_LEVEL` says                                     |
| Remove the `Logger` block                      | The app log goes to stdout, mixed with the system log and in its format, from `LOG_LEVEL`      |

For every block and event used here, see the [Reference](../../docs/reference.md): [Logger](../../docs/reference.md#logger), [ConsoleSink](../../docs/reference.md#consolesink), [LogStep](../../docs/reference.md#logstep) and the [events](../../docs/reference.md#events).
