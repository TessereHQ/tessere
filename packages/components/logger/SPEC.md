# @tessere/logger specification

This document specifies logging in Tessere: the logger component, the log records it produces, and how it delivers them to log sinks. It is part of the Tessere specification: read [Logging in section 1.5 of the top-level SPEC.md](../../../SPEC.md#15-capabilities-that-span-layers) first. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a first draft. It records the decisions made so far; the open points are [OQ-19](../../../SPEC.md#oq-19-app-logging-in-scripts) to [OQ-22](../../../SPEC.md#oq-22-logs-in-debug-sessions).

## 1. Two streams

Tessere logs two streams, for two audiences:

|               | System log                                                                                          | App log                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| For           | Software engineers who run Tessere in production, and those who build components                    | DSL authors and the end users of the application                                        |
| Holds         | Events of Tessere as an engine: a listener starting, a route not matching, a connector call failing | What the script asks for: the state of a step, or an outcome such as a functional error |
| Written by    | Components, through the injected `ILogger` (CORE-005)                                               | The workflow component, on the script's instructions                                    |
| Structure     | Fixed by Tessere (LOG-004)                                                                          | Fields chosen by the author, within the organization's rules (LOG-016)                  |
| Configured by | The distribution and the operator (LOG-013)                                                         | The script ([OQ-19](../../../SPEC.md#oq-19-app-logging-in-scripts))                     |

Both streams produce the same kind of record, a `LogRecord` (section 2), and both are delivered to **log sinks**: components that send records to a destination, such as the console, a file, OpenTelemetry or Splunk (section 6). What is logged is separate from where it goes.

```
components ──ILogger──► system stream ──┐
                                        ├──► Logger ──(out of band)──► sinks: console, OpenTelemetry, Splunk, ...
steps and log outcomes ──► app stream ──┘
                    ▲
          log context (AsyncLocalStorage): trace, correlation, execution, workflow and step ids
```

- **LOG-001** (MUST) The logger MUST keep two streams, `system` and `app`, and MUST mark each record with the stream it belongs to.
- **LOG-002** (MUST) Each stream MUST be configurable on its own, with its own minimum level and its own sinks.

## 2. Log records

Core defines the record (`LogRecord`), its levels (`LogLevel`) and its context (`LogContext`), so that sinks depend only on Core (CORE-034).

| Field       | Contents                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `timestamp` | When the record was written, ISO 8601 in UTC                                                          |
| `level`     | `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR` or `FATAL`                                                  |
| `stream`    | `system` or `app`                                                                                     |
| `message`   | A message for people                                                                                  |
| `event`     | An object with attributes specific to the message, such as an error or a step's state                 |
| `context`   | Trace id, correlation id, execution id, workflow id, step id, and the component that wrote the record |

- **LOG-003** (MUST) Every record MUST hold a timestamp, a level, its stream, a message, its event (if any) and the log context of the code that wrote it (section 3).
- **LOG-004** (MUST) The structure of system records MUST be fixed by Tessere and the same in every distribution, so that operators can build queries, dashboards and alerts on it. Changing it MUST be treated as a breaking change of Core (CORE-003).
- **LOG-005** (SHOULD) Each system record SHOULD carry a stable event name in its event, such as `listener.started` or `step.failed`, in the same way that errors carry stable codes (CORE-004). The event names, and the attributes of each, are to be specified here.

## 3. Log context

The ids that tie a record to an execution are not passed around by components. The logger reads them from the async context of the code that writes the record, kept with Node.js `AsyncLocalStorage` by `LogContextStore` (which implements `ILogContextStore` from Core). A listener starts each execution inside the context it establishes; the workflow component extends that context with the workflow id, and with each step's id while the step runs. Everything the step calls, directly or asynchronously, then logs with those ids.

- **LOG-006** (MUST) The logger MUST take each record's log context from the active async context, through `LogContextStore`, which MUST be implemented with `AsyncLocalStorage`. Components MUST NOT pass context ids to the logger themselves.
- **LOG-007** (MUST) `LogContextStore.run` MUST extend the current context for the code it runs, without changing the context outside it, so that nested runs (an execution, a workflow, a step) add to the ids of the enclosing ones. Listeners and the workflow component use it to meet OBS-002 and LSN-007.

## 4. Delivery

Logging never holds up an execution. A call to the logger builds the record and returns; delivery happens out of band.

- **LOG-008** (MUST) The `ILogger` methods MUST return without waiting for delivery. The logger MUST build the record when it is called, so that it carries the context and values of that moment, and MUST deliver it in a later turn of the event loop (`setImmediate`).
- **LOG-009** (MUST) The logger MUST collect the records written since its last delivery and pass them to each sink of their stream as one batch (`ILogSink.write`).
- **LOG-010** (MUST) A failing sink MUST NOT fail, delay or change the outcome of an execution, and MUST NOT stop delivery to other sinks.
- **LOG-011** (MUST) Whether a failed batch is retried MUST be up to each sink, according to its destination. A sink that delivers over a network, such as Splunk, SHOULD keep the records of a failed batch and send them again with a later batch, within a limit. A console sink need not retry. Limits, and what is dropped when they are reached, are open ([OQ-21](../../../SPEC.md#oq-21-log-delivery-limits-and-failures)).
- **LOG-012** (MUST) When the service shuts down (FW-005), the logger MUST deliver its pending records and call each sink's `flush` before the process exits.

## 5. System log

The system log is for the people who keep a Tessere service running, and for those who build components and need to see what their component does inside the engine. Its records come from components, through the `ILogger` the service locator injects (`@Logger` in a manifest's `construct.args`).

- **LOG-013** (MUST) The system stream MUST be configured by the distribution, in its service definition, which declares the logger and its sinks as shared services (CORE-024). The operator MUST be able to set its minimum level through an environment variable, `LOG_LEVEL`, without changing the script.

Whether a script may change anything about the system log, such as its level, is open ([OQ-19](../../../SPEC.md#oq-19-app-logging-in-scripts)).

## 6. App log

The app log is for the people who write and use the script. It lets an author follow what a workflow does, without the VS Code extension, and record outcomes that matter to the application, such as a functional error that needs investigation. Records are written by the workflow component, on the script's instructions. For example, a step with logging turned on:

```
ConnectorStep(resource_data) {
  logging = true
  logLevel = "info"
  connector = @my-http-api-connector
  options = {
    method = "GET"
    path = "/test"
  }
}
```

The attribute names, the points at which a step writes records, and how an author logs an outcome are open ([OQ-19](../../../SPEC.md#oq-19-app-logging-in-scripts)).

- **LOG-014** (MUST) Authors MUST be able to turn on app logging for a step, with a level. A step with logging on MUST write app records at defined points of its execution, each holding the step's state at that point.
- **LOG-015** (MUST) Authors MUST be able to write an app record for a specific outcome, as part of a workflow and its error handling, such as a functional error that needs investigation.
- **LOG-016** (MUST) The fields that app records contain MUST be configurable by the author, and an organization MUST be able to set rules for them, such as fields that are required or never logged ([OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails)).

Both streams are bound by NFR-002: secrets never appear in log records. How the logger recognizes a secret value at run time is part of [OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails).

## 7. Sinks

A sink delivers records to one destination. Sinks are components named `sink-<type>`, such as [`sink-console`](../sink-console/SPEC.md). [`sink-splunk`](../sink-splunk/SPEC.md) is scaffolding. Proposed sinks are `sink-file` and `sink-otel`.

- **LOG-017** (MUST) Sinks MUST implement `ILogSink` (CORE-034) and MUST be components of kind `sink` (CORE-019).
- **LOG-018** (MUST) Tessere's logging contracts MUST NOT depend on OpenTelemetry. Tessere MUST support OpenTelemetry logs through a sink, `sink-otel`, which maps records to the OpenTelemetry logs data model: levels to severity numbers, and the log context to trace and span ids.
- **LOG-019** (MUST) A sink MUST report a failed delivery by rejecting the promise `write` returns, and MUST NOT write to the logger it delivers for.

## 8. Debugging

Whether, in debug mode, log records go to the VS Code extension instead of, or as well as, the configured sinks is parked ([OQ-22](../../../SPEC.md#oq-22-logs-in-debug-sessions)).

## Status

`Logger` builds each record when it is called, with the context from `LogContextStore` (LOG-006, LOG-007), and delivers the records in one batch per turn of the event loop (LOG-008, LOG-009). A failing sink does not affect the others (LOG-010), and `flush` delivers what is pending (LOG-012). It writes the system stream only: the app stream (LOG-014 to LOG-016), per-stream configuration (LOG-002) and event names (LOG-005) do not exist yet.
