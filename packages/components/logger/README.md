# @tessere/logger

The Tessere logger. It collects the log records written by Tessere itself and the events your script's components report, adds the context of the execution they belong to, and delivers them to log sinks such as [`@tessere/sink-console`](../sink-console).

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it: the distribution sets it up, and your script chooses where its own logs go.

## Two logs

Every record is one JSON object: `timestamp`, `level`, `stream`, `message` and `event`, then where it comes from: `component`, `session` and `workflow`. `stream` says which log it belongs to:

- **`system`**: what happens to Tessere as an engine, such as a listener starting or a sink failing. It is for the people who run the service, and the distribution configures it. Set its level with the `LOG_LEVEL` environment variable: `trace`, `debug`, `info` (the default), `warn`, `error` or `fatal`.
- **`app`**: what happens to your application, such as a request that was answered or a step that failed. Components report these as events, which their manifests declare, each with a level chosen by the component's developer. The logger writes each event at or above the app log's level as a record:

```json
{
  "timestamp": "2026-11-11T09:30:12.418Z",
  "level": "INFO",
  "stream": "app",
  "message": "The request was answered",
  "event": {
    "name": "request.completed",
    "type": "HttpListener",
    "data": { "route": "greet", "method": "GET", "path": "/greet/Ada", "statusCode": 200, "duration": 3.2 }
  },
  "component": "api",
  "session": { "id": "…" }
}
```

`component` names the block that reported the record. `session` ties it to the request it belongs to, by its `id`, and `workflow` to the workflow (`id`) and the step (`stepId`) that was running, and in a for-each step's run for an item, to the item's position (`index`). A field is left out where it doesn't apply: this record has no `workflow`, because the listener reports a request after its workflow has finished.

Tessere gives a session only its `id`. To find a request's records by values of your own, such as the id the request came in with, give the listener a `Session` block. What it takes from the request is in every record of that request, beside the session's `id`, and nothing else of the request reaches the log:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
  // ...
```

The console writes them with the rest of the record. [`OpenTelemetrySink`](../sink-otel/README.md) exports the session's `id` and each of its values over OTLP, as `tessere.session.<name>`, such as `tessere.session.requestId`, the names every span of the request gives them while telemetry is on, so that a backend finds a request's records and its trace by them. What the `Session` holds leaves the process on every exported record, so keep credentials out of it. What more leaves the process, the `Logger` block's `layout` chooses: the sink exports its fields beside its own attributes.

## The app log in a script

Without any setup, the app log goes with the system log: to the same sinks, from the same level. To give it its own, add a `Logger` block to the service, with the level, and in its `Sinks` collection the sinks the app log is delivered to:

```text
Service
  name = "Orders"

  Config
    logLevel = %env(APP_LOG_LEVEL, "info")%

  Logger
    level = {{ config.logLevel }}

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"
```

Leave out `level` to keep the system log's level, or `Sinks` to keep its sinks. `Sinks` accepts a sink from any package in the distribution. A script can't change the system log.

### More for one workflow or step

`logLevel` on a `Workflow` or a step sets the app log's level while it runs, for everything it does, including the calls its connectors make. The innermost one wins:

```text
ConnectorStep(stock)
  logLevel = "debug"
  connector = @warehouse
```

### One record on purpose

A `LogStep` writes one record with your level, message and data, if its `condition` holds. Its record shows if its level is at or above the level that applies. It doesn't change the workflow's state or result:

```text
LogStep(order_rejected)
  condition = {{ state.check.approved === false }}
  level = "warn"
  message = "The order was rejected"
  data
    order = {{ params.orderId }}
    reason = {{ state.check.reason }}
```

## In a distribution

A distribution declares the logger and the system log's sinks as shared services, and names the logger as the subscriber to events, in its `services.yaml`. The logger's second argument is `$context`, the service's execution context, which the runtime provides: it ties each record to its session, workflow and step. It also lists `@tessere/logger` among its components, which gives scripts the `Logger` block:

```yaml
components:
  - '@tessere/logger'
  - '@tessere/sink-console'
  # ...

services:
  SystemConsole:
    class: '@tessere/sink-console#ConsoleSink'
    args: ['Writes the system log to stdout.', true, 'stdout', 'json']
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole']]

events:
  subscribers: ['@Logger']
```

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/logger
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
