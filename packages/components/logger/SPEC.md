# @tessere/logger specification

This document specifies logging in Tessere: the logger component, the log records it produces, the events components emit for the app log, and how records are delivered to log sinks. It is part of the Tessere specification: read [Logging in section 1.5 of the top-level SPEC.md](../../../SPEC.md#15-capabilities-that-span-layers) first. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> The points still open are [OQ-19](../../../SPEC.md#oq-19-app-logging-in-scripts) and [OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails). [OQ-21](../../../SPEC.md#oq-21-log-delivery-limits-and-failures) is resolved in section 4, and [OQ-22](../../../SPEC.md#oq-22-logs-in-debug-sessions) in section 10.

## 1. Two streams

Tessere logs two streams, for two audiences:

|               | System log                                                                               | App log                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| For           | Software engineers who run Tessere in production, and those who build components         | DSL authors and the end users of the application                                         |
| Holds         | What happens to Tessere as an engine: a listener starting, a port in use, a sink failing | What happens to the application: a request, a workflow, a step, a call to another system |
| Written by    | Components, through the injected `ILogger` (CORE-005)                                    | The logger, from the events components emit (section 6)                                  |
| Structure     | Tessere's record (LOG-004), in the distribution's layout (section 8)                     | Tessere's record, in the script's layout or the distribution's (section 8)               |
| Configured by | The distribution and the operator (LOG-013)                                              | The script; until it does, the app log follows the system log (section 7)                |

Both streams produce the same kind of record, a `LogRecord` (section 2), which a layout can shape into what an organization's standard asks for (section 8), and both are delivered to **log sinks**: components that send records to a destination, such as the console, a file, OpenTelemetry or Splunk (section 9). What is logged is separate from where it goes.

A component has one way to write to each stream. It writes a system record by calling the logger. It never writes an app record: it emits an event, and the logger turns the events the script asks for into app records.

```
            ┌── ILogger ───────────────────────► system stream ──┐
component ──┤                                                    ├──► Logger ──(out of band)──► sinks
            └── emitter ──► event dispatcher ──► app stream ─────┘
                                   │
                                   └──► other subscribers, later: the debugger, a test run
     ▲
session context (from the runtime): session, workflow and step
```

- **LOG-001** (MUST) The logger MUST keep two streams, `system` and `app`, and MUST mark each record with the stream it belongs to.
- **LOG-002** (MUST) Each stream MUST be configurable on its own, with its own minimum level and its own sinks.
- **LOG-035** (MUST) The logger MUST NOT depend on any `@tessere` package but `@tessere/core`, nor name another component, its types or its events: components and the logger meet only in Core's contracts (CORE-005, CORE-034, CORE-040). It receives events as a subscriber (CORE-041) and delivers records to any type of kind `sink` (LOG-017), so that a component can be added or changed without changing the logger.

## 2. Log records

Core defines the record (`LogRecord`) and its levels (`LogLevel`), so that sinks depend only on Core (CORE-034).

| Field       | Contents                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timestamp` | When the record was written, ISO 8601 in UTC                                                                                                                |
| `level`     | `TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR` or `FATAL`                                                                                                        |
| `stream`    | `system` or `app`                                                                                                                                           |
| `message`   | A message for people                                                                                                                                        |
| `event`     | An object with attributes specific to the message, such as an error or a step's state. For an app record, the event's name, type and data (section 7.1)     |
| `component` | The id of the component that wrote the record, if known                                                                                                     |
| `session`   | The session the record belongs to (section 3): its `id`, and beside it what its listener's session mapping gave, if anything                                |
| `workflow`  | The workflow the record belongs to: its `id`; `stepId`, the step that was running, if any; and `index`, the item of a for-each step's run, if any (EXC-005) |
| `trace`     | The trace of the code that wrote the record, its `id`, and `spanId`, the span that was current, and whether it is `sampled`, if a span was current          |

A field that does not apply is left out, such as `workflow` outside a workflow, or `trace` while telemetry is off. The fields have the names a layout reads them by (section 8), so a record written without a layout shows the names to use in one.

- **LOG-003** (MUST) Every record MUST hold a timestamp, a level, its stream, a message, its event (if any), the component that wrote it (if known), and the session and workflow it belongs to, from the session context of the code that wrote it (section 3). Its fields MUST have the names a layout reads them by (section 8).
- **LOG-004** (MUST) The structure of the record Tessere builds MUST be the same in every distribution, so that layouts, sinks and tools can rely on it. Changing it MUST be treated as a breaking change of Core (CORE-003). What a sink writes is shaped by a layout (section 8), so that operators can build queries, dashboards and alerts in their organization's own standard.
- **LOG-005** (SHOULD) Each system record SHOULD carry a stable event name in its event, such as `listener.started` or `sink.failed`, in the same way that errors carry stable codes (CORE-004). The event names, and the attributes of each, are to be specified here.

## 3. Execution context

What ties a record to a session, a workflow and a step is not passed around by components, nor kept by the logger. It is the **execution** of the code that writes the record, which the runtime keeps and starts ([SPEC, Execution context](../../../SPEC.md#execution-context)): a listener handles each incoming event, such as an HTTP request or a message, in an execution of its own, whose session has the execution id of OBS-002 as its `id` and, beside it, what the listener's session mapping took from the event (EXC-004). The workflow component adds the workflow's id to the execution's scope, and each step's id while the step runs (EXC-005). Everything a step calls, directly or asynchronously, then logs with those. The logger reads them through the execution context the runtime gives it as `$context` (EXC-002), and a record holds them as `session` and `workflow` (section 2).

- **LOG-006** (MUST) The logger MUST take each record's session, workflow and step from the execution context of the code that writes it (EXC-002), when the record is written. Components MUST NOT pass them to the logger themselves.
- **LOG-007** _Withdrawn._ Previously required the logger's `LogContextStore` to extend the log context for nested runs. The runtime keeps executions and their scopes (EXC-002, EXC-005).

## 4. Delivery

Logging never holds up an execution. A call to the logger builds the record and returns; delivery happens out of band.

- **LOG-008** (MUST) The `ILogger` methods MUST return without waiting for delivery. The logger MUST build the record when it is called, so that it carries the context and values of that moment, and MUST deliver it in a later turn of the event loop (`setImmediate`).
- **LOG-009** (MUST) The logger MUST collect the records written since its last delivery and pass them to each sink of their stream as one batch (`ILogSink.write`).
- **LOG-010** (MUST) A failing sink MUST NOT fail, delay or change the outcome of an execution, and MUST NOT stop delivery to other sinks.

### 4.1 Retrying, within a limit

A destination can be down, or slower than the service writes. A sink that keeps records to send them again holds them in memory, so it holds a limited number, and when it is full it has to choose what to drop. It fills most often when debug records flood in, as when an author turns on `debug` for a busy workflow (LOG-014). Dropping by level keeps the warnings and errors of an outage, however many debug records come with them. Within a level, a sink keeps what it holds and drops what comes later, which keeps the start of an outage, where its cause usually is, and keeps the records in order. For records of one level, that is what OpenTelemetry's batch processor does.

The logger gives each sink a batch in every turn of the event loop in which something was logged (LOG-009). For a busy service that is a batch in almost every turn, so a sink that delivers over a network sends batches of its own, rather than a request for each.

- **LOG-011** (MUST) Whether a failed batch is retried MUST be up to each sink, according to its destination. A sink that delivers over a network, such as Splunk, SHOULD keep the records of a failed batch and send them again later. A sink that keeps records MUST hold no more than a limit, 2048 records unless the operator changes it as the sink's SPEC says, counting every record it has taken and not delivered: waiting to be sent again, waiting for its batch (LOG-038), or being sent. A console sink need not retry.
- **LOG-036** (MUST) When a record would take a sink past its limit, the sink MUST drop the newest record of the lowest level among those it holds, other than those being sent, and the one it is given: a debug record before an error, and of two records of the same level, the later.
- **LOG-037** (MUST) A sink that keeps records MUST give the logger, through `stats` (CORE-034), how many records it holds, and how many it has dropped since it was created, by level. It MUST count as dropped every record it will not deliver: at its limit (LOG-036), in a batch it does not send again, and what it still holds after `flush` (LOG-012). Records it drops because it is turned off, such as `sink-otel`'s while telemetry is off, are not counted.
- **LOG-038** (SHOULD) A sink that delivers over a network SHOULD send records in batches of its own: when it holds a full batch, 512 records by default, or when the oldest record it holds has waited a delay, one second by default, whichever comes first, and no larger than its destination accepts. It SHOULD have at most one request in flight, and after a request that failed SHOULD wait before it tries again: a second, and then twice as long after each failure in a row, up to 30 seconds. Its `flush` sends what it holds at once, and its `write` settles with the outcome of its next request (LOG-019).

### 4.2 Reporting

A sink that fails cannot carry the report of its own failure, and a report sent back to it would fail again. So a sink never reports (LOG-019): the logger does, since it sees the outcome of every delivery and, through `stats`, what each sink holds and drops. A failing sink is the operator's concern (section 6.1), so the reports are system records, delivered to the system log's other sinks, and written on standard error when no other is left. In the Standard Distribution, the console is the system log's only sink: a sink of the app log that fails, such as an `OpenTelemetrySink`, is reported on the console, and a console that fails is reported on standard error.

| Event             | Level | When                                                                    | Data                                                                                           |
| ----------------- | ----- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `sink.failed`     | warn  | A delivery failed. The sink sends again what it keeps: nothing lost yet | `sink`, `streams`, `error`, `failures` since the last report, `held`                           |
| `records.dropped` | error | The sink dropped records, which will never be delivered (LOG-037)       | `sink`, `streams`, `count`, and `dropped`, by level                                            |
| `sink.recovered`  | info  | A sink whose failure was reported delivered again                       | `sink`, `streams`, `duration` of the failure in milliseconds, `failures` since the last report |

Sinks have no ids, so `sink` names the sink's class, such as `OpenTelemetrySink`, and `streams` the streams it delivers: `system`, `app`, or both. `held` is left out for a sink without `stats`.

- **LOG-039** (MUST) The logger MUST report a sink whose delivery fails, by `write` or `flush`, records a sink drops (LOG-037), and a sink that delivers again after a failure that was reported, as system records with the names, levels and data of the table above (LOG-005). A report belongs to no execution: it MUST NOT carry a session, a workflow or a trace. The logger MUST deliver it to the sinks of the system log, except the sink it is about and any sink whose last delivery failed, and MUST write it on standard error instead if no sink is left.
- **LOG-040** (MUST) The logger MUST write `sink.failed` and `records.dropped` at most once a minute each, for each sink. What a minute holds back MUST be counted, and given by the sink's next report of the same kind, by its `sink.recovered`, or when the log is flushed (LOG-012), whatever the minute.
- **LOG-041** (SHOULD) While telemetry is on, the logger SHOULD also count the records its sinks drop as a metric, so that an operator can alert on it, as OpenTelemetry's SDK counts the records it drops itself.

### 4.3 Shutting down

A service has a grace period to stop in before its platform kills it: 10 seconds after `docker stop`, and 30 by default on Kubernetes (RT-007). Its listeners drain first (LSN-002), and the telemetry engine flushes after the logger (FW-017). So the logger's flush stops at a deadline, which a destination that doesn't answer cannot hold up.

- **LOG-012** (MUST) When the service shuts down (FW-005), the logger MUST deliver its pending records, wait for its deliveries in flight, and call each sink's `flush` before the process exits. This includes the sinks a script declares for its app log (LOG-028). It MUST stop waiting at a deadline: 5 seconds after the flush began, unless a distribution sets the logger's `flushTimeout`, or sooner, when the signal the runtime gives the logger's `flush` aborts. It MUST give each sink's `flush` a signal that aborts at the deadline. At the deadline, it MUST write on standard error what it could not report: the sinks that had not finished, the records they still held, and their failures and drops not yet reported (LOG-040).

### 4.4 Durable executions

A durable execution resumes after a crash from the snapshot of its last completed step, and runs the step that was interrupted again (DUR-002 to DUR-004). The step's work, such as its calls to other systems, may then happen twice, which is what an operator needs to see. The records of its first attempt may never have been delivered, since the process that wrote them ended before it delivered them (LOG-008).

- **LOG-042** (MUST) A step that a durable execution runs again on resume (DUR-004) MUST write its records again, and they MUST tell its attempt apart from the first. What an execution restores from a snapshot without running it, and code that an engine runs again only to rebuild its state, as a `TemporalWorkflow` would replay its history (DUR-011), MUST write no records. The records of a resumed execution SHOULD keep the session of the first, so that one execution can be followed across the crash. How a record marks its attempt is a change to the record (LOG-004), to be specified with durability.

## 5. System log

The system log is for the people who keep a Tessere service running, and for those who build components and need to see what their component does inside the engine. Its records come from components, through the `ILogger` the service locator injects (`@Logger` in a manifest's `construct.args`).

- **LOG-013** (MUST) The system stream MUST be configured by the distribution, in its service definition, which declares the logger and its sinks as shared services (CORE-024). The operator MUST be able to set its minimum level through an environment variable, `LOG_LEVEL`, without changing the script.
- **LOG-020** (MUST) A script MUST NOT be able to change the system log: not its level, its sinks or its layout. A value of the script's reaches a system record only where the distribution's layout reads the script's config (LOG-030). The system log belongs to the operator, and has to mean the same whichever script the service runs.

## 6. Events

A component reports what happens to the application as **events**. An event is a named occurrence, such as `request.completed` or `step.failed`, that the component's manifest declares together with its level and its message. The component emits the event when it happens. It does not decide who receives it, where it is written, or whether it is written at all.

The logger is the first subscriber: it writes events as app records (section 7). Because components only emit, other subscribers can be added without changing them, such as the debug session, which writes the app log's records to the debug console (DBG-017), or a test run that checks what a workflow did.

### 6.1 Which stream

Anything useful to the author or an end user of the application is an event. Anything about Tessere as a system goes to the system log:

| Write a system record (`ILogger`) when...                                  | Emit an event when...                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| It concerns the engine, whatever script it runs                            | It concerns the application the script describes                            |
| The operator has to act: a port in use, a sink failing, a drain timing out | The author or an end user wants to follow it: a request, a workflow, a step |
| It is a fault the script did not cause, such as a bug in a component       | It is an outcome of the script's own logic, including its errors            |

- **LOG-021** (MUST) A component MUST report what happens to the application a script describes, such as an incoming request, a workflow, a step or a call to another system, by emitting events (CORE-040), and MUST NOT write it to the system log. It MUST write to the system log what concerns the engine and its operator whatever the script: starting and stopping, resources, and faults the script did not cause. One occurrence SHOULD be reported in one of the two, not both.

Records of incoming requests, the access log, are therefore events. There is a gray area, and it is settled per event as each is found, in the list of section 6.4. The first case: a request that fails because of a bug in a component is both. The author needs to know that a request was answered with a 500, so the listener emits `request.failed`, without details; the operator needs the error itself, so the listener writes it to the system log.

### 6.2 Declaring events

Events are declared in the component's manifest, per type (CORE-039), so that tools can list them without running the component, as they can its attributes:

```yaml
# packages/components/listener-http/manifest.yaml (excerpt)
types:
  HttpListener:
    kind: listener
    events:
      request.completed:
        level: info
        message: The request was answered
        data:
          type: object
          properties:
            route: { type: string }
            method: { type: string }
            path: { type: string }
            statusCode: { type: integer }
            duration: { type: number, description: Milliseconds }
      request.unmatched:
        level: info
        message: No route matches the request
    construct:
      args: [$id, description, Config, '@Logger', $events]
```

The level is the component developer's judgement of how important the event is. It is theirs alone: the developer knows what the event means, and neither the author of a script nor the builder of a distribution should have to rate it, or be able to change it. `tessere export components` (CLI-003) and the editor show a type's events with their levels, so an author can see what a level will show before choosing it.

- **LOG-022** (MUST) Every event a component emits MUST be declared in its type's manifest with its name, level and message (CORE-039). The level MUST be set by the component's developer, and MUST be the same for every occurrence. A script or a distribution MUST NOT be able to change it. An occurrence whose importance varies MUST be declared as separate events, such as `call.completed` and `call.failed`, not as one event with a varying level.
- **LOG-023** (MUST) An event name MUST be lower-case words separated by dots, naming the subject and then what happened to it, in the past tense: `request.completed`, `step.failed`. It MUST be unique within its type. Event names are part of a component's public interface: renaming or removing one, or raising or lowering its level, MUST be treated as a breaking change of the component.

One kind of event is the author's own: the outcome a log step records (LOG-015). There the author is the one who knows what it means, so the manifest says that the level and the message are those the block gives. The message is a run-time value, evaluated each time the step runs, so that a record can say what it is about, such as which order:

```yaml
# packages/components/workflow/manifest.yaml (excerpt)
types:
  LogStep:
    kind: step
    schema:
      type: object
      properties:
        level: { enum: [trace, debug, info, warn, error, fatal] }
        message: { type: string, x-tessere: { expression: runtime } }
    events:
      outcome.logged:
        level: { attribute: level }
        message: { attribute: message }
```

The rule for the level stays the same: it is fixed by whoever defines the event, and is known before the service runs. For a component's events that is the manifest; for an author's own event it is the block in the script. The message is the author's text for people, as a log statement's is in code. It need not be fixed to tell the records of a log step apart: each has the event `outcome.logged`, and the step's id as its `component`.

### 6.3 Emitting

A component that declares events receives an **emitter** (`IEventEmitter`, CORE-040) from the service locator, by naming `$events` in its `construct.args` (CORE-020). The emitter belongs to that instance: it knows the instance's type and id and the events the type declares, so the component passes only the event's name and data.

```ts
this.events.emit('request.completed', { route, method, path, statusCode, duration });
```

For an event whose message is a run-time value, as a log step's is (CORE-039), the component evaluates the message and passes it too:

```ts
this.events.emit('outcome.logged', data, message);
```

- **LOG-024** (MUST) Emitting MUST NOT hold up, fail or change the outcome of an execution: `emit` MUST return without waiting for any subscriber, and a subscriber that fails MUST NOT affect the component or the other subscribers (FW-012). The one exception is a programming error in the component: an event the instance's type does not declare, a message given for an event whose message the type declares, or none given for one whose message is a run-time value (CORE-039). `emit` MUST then throw, so that the component's tests find it.
- **LOG-025** (MUST) An event's data MUST be plain data that can be written as JSON, and MUST NOT hold secrets (NFR-002). Data that is costly to build SHOULD be given as a `LogFactory` (CORE-005), which is called only if a subscriber reads the data, and at most once.

### 6.4 Events of the standard components

An initial proposal, to be adjusted as the components are built. Each component's manifest is authoritative once it declares its events. Every record also carries its session and workflow (section 2), so their ids are not repeated in the data.

**`HttpListener`** (`@tessere/listener-http`). Each request ends in exactly one of the five outcomes, so at `info` a request gives one record. All of them carry `method`, `path`, `statusCode` and `duration`, in milliseconds.

| Event                 | Level | When                                                                               | Further data                                                                                                       |
| --------------------- | ----- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `request.received`    | debug | A request matched a route, before anything else happens                            | `route`. No `statusCode` or `duration` yet                                                                         |
| `session.unmapped`    | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)         | `route`, if the request matches one; `error`. Emitted first. No `statusCode` or `duration`                         |
| `request.completed`   | info  | A handler's responder answered the request                                         | `route`, `handler` and `responder` if they have ids, `workflow`                                                    |
| `request.unmatched`   | info  | No route matches the request (404), or only with another method (405)              | `allow`, for a 405; `responder`, if one replaced the response                                                      |
| `request.malformed`   | info  | The request cannot be read, such as a body that is not valid JSON                  | `error`                                                                                                            |
| `request.rejected`    | info  | A validator refused the request, and its responder answered it                     | `route`; `handler`, `validator` and `responder` if they have ids; `reason`: `validation`; `problems`               |
| `request.failed`      | error | The request was answered with a 500                                                | `route`; `reason`: `mapping`, `parameters`, `validator`, `workflow`, `store`, `responder` or `internal`; see below |
| `request.cancelled`   | info  | The client went away before the response ended; nothing more was sent (LHTTP-021)  | `route`, `handler`, and `workflow` or `agent`, of the handler that was running                                     |
| `stream.event.failed` | warn  | An expression of a `Stream`'s `Event` block failed; nothing was sent for the event | `route`, `form`, `event`, `error`                                                                                  |

A request that a handler's validator refuses is answered by the validator's responder, with the status it gives, and reported with the reason `validation`, the `validator`, and each problem's `in`, `name`, `path`, `code` and `message`, none when it is the validator's condition that doesn't hold. This follows [the draft proposal for validators](../../../docs/proposals/http-validators.md).

The reasons a request fails: `mapping`, a handler's `params` could not be evaluated, with `workflow`, its id, and `error`; `parameters`, the workflow rejected the parameters the handler gave it, with `workflow` and the `problems`, since a workflow that rejects its parameters hasn't started and reports nothing itself (both are mistakes in the script, LSN-009); `validator`, a validator's condition could not be evaluated, with `validator`, its id, and `error`; `workflow`, a handler's workflow failed, with `workflow`, its id (the workflow reports the error itself, in `workflow.failed`); `store`, a handler's store failed, with `error`; `responder`, no handler answered, or a responder failed, with `responder`, its id, and `error`; and `internal`, a fault the script did not cause, without details. A listener-level responder that replaces the response (LHTTP-015) is named as `responder`.

**`OpenApiListener`** (`@tessere/listener-openapi`). The `HttpListener`'s events, which it emits through the HTTP listener it runs, with `operation` beside `route`: `request.rejected` also has the reason `validation`, for a request that doesn't match its operation in the document, with each problem's `in`, `name`, `path`, `code` and `message`; a request whose response doesn't match the document ends as `response.invalid` (error), with the `responder`, the `status` the response had and its `problems`; and `request.unmatched` is also for an operation that no route implements (501). When the service starts:

| Event                     | Level | When                                                                         | Data                                                                                             |
| ------------------------- | ----- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `operations.checked`      | info  | The document was read, and the routes match its operations                   | `operations`, `routes`, `unimplemented`                                                          |
| `operation.unimplemented` | warn  | No route implements an operation of the document                             | `operation`, or `method` and `path` for one without an operationId                               |
| `operation.unsupported`   | warn  | An operation's method, or a media type of its request body, isn't served yet | `operation`, `method`, `path`; `mediaTypes`                                                      |
| `response.unanswered`     | warn  | No responder of a route gives a response its operation documents             | `route`, `operation`, `status`; `builtIn` and `responder`, for one only the listener's own gives |

**`Workflow`** (`@tessere/workflow`). The workflow emits the events of its steps, so step types need not repeat them.

| Event                | Level | When                                                       | Data                                                                 |
| -------------------- | ----- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| `workflow.started`   | debug | An execution started                                       | `params`                                                             |
| `workflow.completed` | debug | An execution ended                                         | `result`, `duration`                                                 |
| `workflow.failed`    | error | An execution failed                                        | `step`, `error` (code and message), `location` (WF-031), `duration`  |
| `step.started`       | debug | A step started                                             | `type`, the step's type; for a switch step, `case`, the case it runs |
| `step.completed`     | debug | A step ended                                               | `output`, `duration`; `halted` if it ended the workflow              |
| `step.failed`        | warn  | A step failed. A warning, since the workflow may handle it | `error`, `duration`                                                  |

**`LogStep`** (`@tessere/workflow`).

| Event            | Level       | When                                 | Data               |
| ---------------- | ----------- | ------------------------------------ | ------------------ |
| `outcome.logged` | The block's | The step ran, and its condition held | The block's `data` |

**`HttpConnector`** (`@tessere/connector-http`). The `url` is given without its query string, which can hold secrets.

| Event            | Level | When                                        | Data                                      |
| ---------------- | ----- | ------------------------------------------- | ----------------------------------------- |
| `call.completed` | debug | The other system answered                   | `method`, `url`, `statusCode`, `duration` |
| `call.retried`   | info  | A call failed and is tried again (CONN-003) | `method`, `url`, `attempt`, `error`       |
| `call.failed`    | warn  | A call failed for good, or timed out        | `method`, `url`, `error`, `duration`      |

**`OpenApiConnector`** (`@tessere/connector-openapi`, COAPI-011). The `HttpConnector`'s events, which it emits through the HTTP connector it calls with, with the `operationId` of an operation that has one. The `url` is the base URL and the path as the document writes it, such as `/stock/{item}`: without the values of its parameters, which can be personal data, and without the query string.

| Event              | Level | When                                                                   | Data                                                                                                 |
| ------------------ | ----- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `document.checked` | info  | The document was read, when the service starts                         | `version`, `operations`                                                                              |
| `call.rejected`    | warn  | A request doesn't match its operation in the document, and wasn't sent | `operationId`, `method`, `url`, `problems`, each with its `in`, `name`, `path`, `code` and `message` |

**`McpConnector`** (`@tessere/connector-mcp`). No event holds a call's arguments or result, and the `url` is given without its query string. `operation` is `tools/list` or `tools/call`; `tool` is left out of a listing's.

| Event            | Level | When                                                 | Data                                     |
| ---------------- | ----- | ---------------------------------------------------- | ---------------------------------------- |
| `tools.listed`   | debug | The server's tools were listed                       | `url`, `count`, `duration`               |
| `call.completed` | debug | A tool was called; `isError` if it reports a failure | `tool`, `isError`, `duration`            |
| `call.retried`   | info  | A call got no answer and is tried again (CONN-003)   | `operation`, `tool`, `attempt`, `error`  |
| `call.failed`    | warn  | A listing or a call failed for good, or timed out    | `operation`, `tool`, `error`, `duration` |

**`FilesystemConnector`** (`@tessere/connector-filesystem`), a draft of [the proposal](../../../docs/proposals/filesystem.md). One event for each operation. None holds what a file contains, and paths are relative to the connector's root, which is never named.

| Event            | Level | When                                                                                             | Data                                                              |
| ---------------- | ----- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `call.completed` | debug | An operation finished                                                                            | `operation`, `path`, `to` for a move or copy, `bytes`, `duration` |
| `call.refused`   | warn  | A path was not one it takes, left the root, or led out through a link; or a change was read-only | `operation`, `path` as given, `reason`                            |
| `call.failed`    | warn  | The request was not valid, or the operation failed                                               | `operation`, `path`, `code`, `error`, `duration`                  |

**`PostgresConnector`** (`@tessere/connector-postgres`, CPG-013). One event for each operation and retry. None holds the value of a parameter or a row, nor Postgres's detail or context.

| Event             | Level | When                                                               | Data                                                                                |
| ----------------- | ----- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `queries.checked` | debug | Postgres checked the connector's queries, when the service started | `count`, `duration`                                                                 |
| `call.completed`  | debug | An operation completed                                             | `query` or `sql`, cut short at 200 characters; `statements`, `rowCount`, `duration` |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat (CONN-003)     | `query` or `sql`, `attempt`, `sqlState`, `error`                                    |
| `call.failed`     | warn  | An operation failed                                                | `query` or `sql`, `code`, `sqlState`, `error`, `duration`                           |
| `connection.lost` | warn  | An idle connection of the pool failed                              | `error`                                                                             |

**`MysqlConnector`** (`@tessere/connector-mysql`), a draft of [its proposal](../../../docs/proposals/mysql.md). The events of `PostgresConnector`, with MySQL's error number, `errno`, where they give `sqlState`.

| Event             | Level | When                                                            | Data                                                                                |
| ----------------- | ----- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `queries.checked` | debug | MySQL checked the connector's queries, when the service started | `count`, `duration`                                                                 |
| `call.completed`  | debug | An operation completed                                          | `query` or `sql`, cut short at 200 characters; `statements`, `rowCount`, `duration` |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat (CONN-003)  | `query` or `sql`, `attempt`, `errno`, `error`                                       |
| `call.failed`     | warn  | An operation failed                                             | `query` or `sql`, `code`, `errno`, `error`, `duration`                              |
| `connection.lost` | warn  | An idle connection of the pool failed                           | `error`                                                                             |

**`MongodbConnector`** (`@tessere/connector-mongodb`), a draft of [its proposal](../../../docs/proposals/mongodb.md). Each names the operation by its `collection` and `operation`, and its `query` if it is one, and gives MongoDB's number and name for an error, `serverCode` and `codeName`. None holds the value of a parameter or a document.

| Event             | Level | When                                                                   | Data                                                                                      |
| ----------------- | ----- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `queries.checked` | debug | The collections of the connector's queries were found, when it started | `count`, `duration`                                                                       |
| `call.completed`  | debug | An operation completed                                                 | `query`, `collection`, `operation`, `count`, `duration`                                   |
| `call.retried`    | info  | An operation failed in a way that is safe to repeat (CONN-003)         | `query`, `collection`, `operation`, `attempt`, `serverCode`, `codeName`, `error`          |
| `call.failed`     | warn  | An operation failed                                                    | `query`, `collection`, `operation`, `code`, `serverCode`, `codeName`, `error`, `duration` |

**`Neo4jConnector`** (`@tessere/connector-neo4j`), a draft of [its proposal](../../../docs/proposals/neo4j.md). Each names the query by its id, as `query`, or gives the step's Cypher, cut short at 200 characters, as `cypher`, and gives Neo4j's code for an error, such as `Neo.TransientError.Transaction.DeadlockDetected`, as `neo4jCode`. None holds the value of a parameter or a record.

| Event             | Level | When                                                        | Data                                                          |
| ----------------- | ----- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| `queries.checked` | debug | Neo4j checked the queries, when the service started         | `count`, `duration`                                           |
| `query.warned`    | warn  | Neo4j warned of a query when it checked it                  | `query` or `cypher`, `notification`, `message`                |
| `call.completed`  | debug | A query completed                                           | `query` or `cypher`, `rowCount`, `duration`                   |
| `call.retried`    | info  | A query failed in a way that is safe to repeat (CONN-003)   | `query` or `cypher`, `attempt`, `neo4jCode`, `error`          |
| `call.failed`     | warn  | A query failed, or took longer than the connector's timeout | `query` or `cypher`, `code`, `neo4jCode`, `error`, `duration` |

**`RedisConnector`** (`@tessere/connector-redis`), a draft of [its proposal](../../../docs/proposals/redis.md). Each names the step's command, as `command`, and gives Redis's word for an error, such as `WRONGTYPE`, as `redisError`. None holds a key, a field or a value.

| Event            | Level | When                                                          | Data                                                 |
| ---------------- | ----- | ------------------------------------------------------------- | ---------------------------------------------------- |
| `call.completed` | debug | A command ran                                                 | `command`, `duration`                                |
| `call.retried`   | info  | A command failed in a way that is safe to repeat (CONN-003)   | `command`, `attempt`, `redisError`, `error`          |
| `call.failed`    | warn  | A command failed, or took longer than the connector's timeout | `command`, `code`, `redisError`, `error`, `duration` |

**`KafkaConnector`** (`@tessere/connector-kafka`), a draft of [the Kafka proposal](../../../docs/proposals/kafka.md). One for each step that sends. Each names the `topic`. None holds a key, a value or a header.

| Event            | Level | When                                                 | Data                                                                        |
| ---------------- | ----- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `call.completed` | debug | Kafka has the step's messages                        | `topic`, `partition` and `offset` of the first message, `count`, `duration` |
| `call.failed`    | warn  | A step's send failed, or Kafka didn't answer in time | `topic`, `code`, `kafkaError`, `error`, `duration`                          |

**`AmqpConnector`** (`@tessere/connector-amqp`), a draft of [the AMQP proposal](../../../docs/proposals/amqp.md). One for each step that sends. Each names the `address`. None holds a body, a property or an annotation.

| Event            | Level | When                                                         | Data                                                             |
| ---------------- | ----- | ------------------------------------------------------------ | ---------------------------------------------------------------- |
| `call.completed` | debug | The broker has the step's messages                           | `address`, `messageId` of the first message, `count`, `duration` |
| `call.failed`    | warn  | A step's send failed, or the broker didn't settle it in time | `address`, `code`, `condition`, `error`, `duration`              |

**`GrpcConnector`** (`@tessere/connector-grpc`), a draft of [the gRPC proposal](../../../docs/proposals/grpc.md). One for each step that calls. Each names the `method`, as the step does. None holds a message or metadata.

| Event            | Level | When                                                                          | Data                                                                    |
| ---------------- | ----- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `call.completed` | debug | The server answered the call, with any status (CONN-009)                      | `method`, `code`, the status, `attempts` when more than one, `duration` |
| `call.failed`    | warn  | The call got no answer, or its request couldn't be made, or its response read | `method`, `code`, `status`, `error`, `duration`                         |

**`GraphqlConnector`** (`@tessere/connector-graphql`), a draft of [the GraphQL proposal](../../../docs/proposals/graphql.md). The HTTP connector's events, for each call it sends, each with the call's `query`, the id of the connector's query the step sent, if it sent one, its `operation`, `query` or `mutation`, and its `operationName`, if it has one; and one of its own. Their `url` is the endpoint without its query string. None holds a variable, a header or a value of the response.

| Event            | Level | When                                                        | Data                                                                             |
| ---------------- | ----- | ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `call.completed` | debug | The API answered, with any status and any errors (CONN-009) | `query`, `operation`, `operationName`, `method`, `url`, `statusCode`, `duration` |
| `call.retried`   | info  | An attempt of a query failed, and it is tried again         | `query`, `operation`, `operationName`, `method`, `url`, `attempt`, `error`       |
| `call.failed`    | warn  | The call got no response, after its attempts                | `query`, `operation`, `operationName`, `method`, `url`, `error`, `duration`      |
| `call.rejected`  | warn  | The request isn't one it can send, and wasn't sent          | `query`, `operationName`, `problems`                                             |

**`SoapConnector`** (`@tessere/connector-soap`), a draft of [the SOAP proposal](../../../docs/proposals/soap.md). One for each step that calls, and one for each retry. Each names the `operation`, as the step does. None holds a message, a header block, a password or a fault's detail.

| Event            | Level | When                                                                            | Data                                                                                                   |
| ---------------- | ----- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `call.completed` | debug | The server answered, with the response, a fault or an answer of HTTP (CONN-009) | `operation`, `status`, `fault`, the fault's code, `attempts` when more than one, `ignored`, `duration` |
| `call.retried`   | info  | A call that got no answer is tried again                                        | `operation`, `attempt`, `error`                                                                        |
| `call.failed`    | warn  | The call got no answer, or its request couldn't be made, or its answer read     | `operation`, `code`, `error`, `duration`                                                               |

**`Agent`** (`@tessere/agent`). An agent's own events are named for agents; the workflows it calls as tools emit their own.

| Event               | Level | When                                                                                                                   | Data                                                             |
| ------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `agent.started`     | debug | A run started                                                                                                          | `params`                                                         |
| `agent.completed`   | debug | A run ended with an answer                                                                                             | `result`, `turns`, `duration`                                    |
| `agent.failed`      | error | A run failed                                                                                                           | `error` (code and message), `duration`                           |
| `agent.cancelled`   | info  | A run was cancelled: nobody follows it any more, as when a streaming client went away, or the run that called it ended | `duration`                                                       |
| `turn.completed`    | debug | The model replied                                                                                                      | `turn`, `stop`, `tools` it called, `duration`                    |
| `tool.started`      | debug | The agent runs a tool the model asked for                                                                              | `tool`, `turn`                                                   |
| `tool.completed`    | debug | A tool returned                                                                                                        | `tool`, `turn`, `duration`                                       |
| `tool.failed`       | warn  | A tool failed or rejected its arguments; the model is told                                                             | `tool`, `turn`, `error`, `duration`                              |
| `message.generated` | trace | The model's reply                                                                                                      | `turn`, `text`, `calls`. The only event with what the model said |

**`AnthropicModel`**, **`OpenAIModel`**, **`BedrockModel`** and every model type (MDL-005).

| Event            | Level | When              | Data                                                                |
| ---------------- | ----- | ----------------- | ------------------------------------------------------------------- |
| `call.completed` | debug | The model replied | `model`, `stop`, `tokens` (`input`, `output`, `cached`), `duration` |
| `call.failed`    | warn  | The call failed   | `model`, `error`, `duration`                                        |

**`McpListener`** (`@tessere/listener-mcp`).

| Event                   | Level | When                                                                                | Data                                                               |
| ----------------------- | ----- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `session.unmapped`      | warn  | The session mapping failed                                                          | `error`                                                            |
| `tool.completed`        | info  | A tool was called                                                                   | `tool`, `duration`                                                 |
| `tool.rejected`         | info  | The tool is unknown, or its arguments could not be mapped or are not valid          | `tool`; `reason`: `unknown`, `mapping` or `parameters`; `problems` |
| `tool.failed`           | error | The workflow or agent failed; the client is told without details                    | `tool`, `error`, `duration`                                        |
| `progress.event.failed` | warn  | An expression of a tool's `Progress` `Event` block failed; no notification was sent | `tool`, `form`, `event`, `error`                                   |

**`ScheduleListener`** (`@tessere/listener-schedule`), a draft of [the proposal](../../../docs/proposals/schedule-listener.md). Each time a schedule is due ends in exactly one of `run.completed`, `run.failed` and `run.skipped`, so at `info` it gives at most one record. All of them carry `schedule` and `time`, when it was due. None of their fields is public: no client follows a scheduled run.

| Event              | Level | When                                                                                                                                                            | Further data                                                                                                                                                       |
| ------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session.unmapped` | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)                                                                                      | `error`. Emitted first. No `time`                                                                                                                                  |
| `run.started`      | debug | A schedule was due, and its run starts                                                                                                                          | `workflow` or `agent`, `delay`                                                                                                                                     |
| `run.completed`    | info  | The workflow or agent finished                                                                                                                                  | `workflow` or `agent`, `duration`                                                                                                                                  |
| `run.skipped`      | warn  | The schedule was due while its last run was still going, with `overlap = "skip"`                                                                                |                                                                                                                                                                    |
| `run.failed`       | error | Its parameters could not be mapped, or were rejected: a mistake in the script (LSN-009); or the workflow or agent failed, or something the script did not cause | `workflow` or `agent`; `reason`: `mapping`, with `error`, `parameters`, with `problems`, `workflow`, `agent` or `internal`; `duration`, for `workflow` and `agent` |

**`FilesystemListener`** (`@tessere/listener-filesystem`), a draft of [the proposal](../../../docs/proposals/filesystem.md). Each change a watcher handles ends in exactly one of `run.completed` and `run.failed`, so at `info` it gives at most one record. All of them carry `watcher` and `path`, relative to the listener's root. None of their fields is public: no client follows the run.

| Event              | Level | When                                                                                                                                                            | Further data                                                                                                                                                                |
| ------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped` | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)                                                                                      | `error`. Emitted first                                                                                                                                                      |
| `run.started`      | debug | A change matched a watcher, and its run starts                                                                                                                  | `event`, `workflow` or `agent`                                                                                                                                              |
| `run.completed`    | info  | The workflow or agent finished                                                                                                                                  | `event`, `workflow` or `agent`, `duration`                                                                                                                                  |
| `run.failed`       | error | Its parameters could not be mapped, or were rejected: a mistake in the script (LSN-009); or the workflow or agent failed, or something the script did not cause | `event`, `workflow` or `agent`; `reason`: `mapping`, with `error`, `parameters`, with `problems`, `workflow`, `agent` or `internal`; `duration`, for `workflow` and `agent` |

**`KafkaListener`** (`@tessere/listener-kafka`), a draft of [the Kafka proposal](../../../docs/proposals/kafka.md). Each message ends in exactly one of `message.skipped`, `message.completed`, `message.rejected` and `message.failed`, but for one still waiting to run again when the service stops, so at `info` it gives at most one record, and one at `warn` for each run that runs again. All of them carry `topic`, `partition` and `offset`, and those of a message a route took `route`, and `workflow` or `agent`. None holds a key, a value or a header, and none of their fields is public: no client follows the run.

| Event               | Level | When                                                                                   | Further data                                                                                                                    |
| ------------------- | ----- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)             | `error`. Emitted first                                                                                                          |
| `message.received`  | debug | A route took the message, before its parameters are mapped                             |                                                                                                                                 |
| `message.skipped`   | debug | No route took it, and it is committed                                                  |                                                                                                                                 |
| `message.completed` | info  | Its workflow or agent finished, and it is committed                                    | `attempts`, `duration`                                                                                                          |
| `message.retried`   | warn  | Its workflow or agent failed, or something the script did not cause, and it runs again | `reason`: `workflow`, `agent` or `internal`; `attempt`; `delay`                                                                 |
| `message.rejected`  | error | It can't be handled as it is: a mistake in the script, or a message it can't take      | `reason`: `format`, `condition`, `mapping` or `parameters`; `problems`; `action`: `stop`, `skip` or `dead-letter`; `deadLetter` |
| `message.failed`    | error | Its workflow or agent failed for the last time, under `skip` or `dead-letter`          | `reason`: `workflow` or `agent`; `attempts`; `action`; `deadLetter`; `duration`                                                 |

**`AmqpListener`** (`@tessere/listener-amqp`), a draft of [the AMQP proposal](../../../docs/proposals/amqp.md). Each message ends in exactly one of `message.unmatched`, `message.completed`, `message.requeued`, `message.rejected` and `message.failed`, but for one still waiting to run again when the service stops, which is released, so at `info` it gives at most one record, and one at `warn` for each run that runs again. All of them carry `address`, and `messageId` for a message that has one, and those of a message a route took `route`, and `workflow` or `agent`. None holds a body, a property or an annotation, and none of their fields is public: no client follows the run.

| Event               | Level | When                                                                                   | Further data                                                                                         |
| ------------------- | ----- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)             | `error`. Emitted first                                                                               |
| `message.received`  | debug | A route took the message, before its parameters are mapped                             | `deliveryCount`                                                                                      |
| `message.unmatched` | warn  | No route took it, and it is rejected, for the broker to dead-letter                    |                                                                                                      |
| `message.completed` | info  | Its workflow or agent finished, and it is accepted                                     | `attempts`, `duration`                                                                               |
| `message.retried`   | warn  | Its workflow or agent failed, or something the script did not cause, and it runs again | `reason`: `workflow`, `agent` or `internal`; `attempt`; `delay`                                      |
| `message.requeued`  | warn  | Its workflow or agent failed, under `requeue`, and it went back to the broker          | `reason`: `workflow` or `agent`; `duration`                                                          |
| `message.rejected`  | error | It can't be handled as it is: a mistake in the script, or a message it can't take      | `reason`: `format`, `condition`, `mapping` or `parameters`; `problems`; `action`: `reject` or `skip` |
| `message.failed`    | error | Its workflow or agent failed for the last time, under `reject` or `skip`               | `reason`: `workflow` or `agent`; `attempts`; `action`; `duration`                                    |

**`GrpcListener`** (`@tessere/listener-grpc`), a draft of [the gRPC proposal](../../../docs/proposals/grpc.md). Each call that reaches it ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed` and `request.cancelled`, with its `duration`, and, but for `request.cancelled`, its `code`, the status it was answered with. All of them carry `method`, and those of a call a route serves `route`, and, but for `request.received` and `request.rejected`, `handler`, if it has an id, and `workflow` or `agent`, what that handler called. None holds a message or metadata, and none of their fields is public: no client follows the run. Calls of the health service and of reflection give none.

| Event               | Level | When                                                                       | Further data                                                                                                                                                                   |
| ------------------- | ----- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session.unmapped`  | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004) | `error`. Emitted first                                                                                                                                                         |
| `request.received`  | debug | A route took the call, before its handlers run                             |                                                                                                                                                                                |
| `request.completed` | info  | A handler's responder answered, with any status                            | `responder`                                                                                                                                                                    |
| `request.unmatched` | info  | No route serves the method: answered `UNIMPLEMENTED`                       | `responder`, when the listener's answered                                                                                                                                      |
| `request.rejected`  | info  | The request message can't be read: answered `INVALID_ARGUMENT`             | `reason`: `decoding`; `problems`; `responder`                                                                                                                                  |
| `request.failed`    | error | Answered `INTERNAL`                                                        | `reason`: `mapping` or `parameters`, mistakes in the script (LSN-009), `workflow`, `agent`, `store`, `responder`, `response` or `internal`; `error` or `problems`; `responder` |
| `request.cancelled` | info  | The client went away, or the deadline passed, before it was answered       |                                                                                                                                                                                |

**`GraphqlListener`** (`@tessere/listener-graphql`), a draft of [the GraphQL proposal](../../../docs/proposals/graphql.md). Each request that reaches it ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed` and `request.cancelled`, with its `duration`, and, but for `request.cancelled`, its `status`, the HTTP status it was answered with, or, with `graphiql`, in `graphiql.served`, for a browser that opened its path. Those of a request whose operation is known carry `operation`, `query` or `mutation`, and `operationName`, if it has one. Each field that fails gives a `field.failed` too. None holds the document, a variable, an argument, a header or a field's value, and none of their fields is public: no client follows the run.

| Event                 | Level | When                                                                                | Further data                                                                                                                                                                                                                                                |
| --------------------- | ----- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`    | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)          | `error`. Emitted first                                                                                                                                                                                                                                      |
| `request.received`    | debug | The request's operation is known, before its fields are resolved                    |                                                                                                                                                                                                                                                             |
| `request.completed`   | info  | Answered with its operation's response, `200` or `294`, with or without errors      | `errors`, how many the response has                                                                                                                                                                                                                         |
| `request.unmatched`   | info  | A request to another path: answered `404`                                           | `method`, `path`                                                                                                                                                                                                                                            |
| `request.rejected`    | info  | Refused before its operation ran                                                    | `reason`: `method`, `accept`, `media-type`, `size`, `body`, `parameters`, `syntax`, `validation`, `operation` or `variables`; `problems`, the errors' messages, as the client got them                                                                      |
| `request.failed`      | error | Answered `500`, for a fault the script did not cause                                |                                                                                                                                                                                                                                                             |
| `request.cancelled`   | info  | The client went away before it was answered                                         |                                                                                                                                                                                                                                                             |
| `field.failed`        | error | A field failed, and is `null`, with `Internal error` or the error that replaces it  | `field`, `path`, and, as far as they apply, `handler`, `workflow` or `agent`, `errorId`; `reason`: `mapping` or `parameters`, mistakes in the script (LSN-009), `workflow`, `agent`, `store`, `error`, `value`, `data` or `internal`; `error` or `problems` |
| `field.unimplemented` | warn  | When it starts, for each field of the query or the mutation type without a resolver | `field`                                                                                                                                                                                                                                                     |
| `graphiql.served`     | debug | With `graphiql`, a browser opened its path, and got GraphiQL's page                 |                                                                                                                                                                                                                                                             |

**`SoapListener`** (`@tessere/listener-soap`), a draft of [the SOAP proposal](../../../docs/proposals/soap.md). Each request that reaches it ends in exactly one of `request.completed`, `request.unmatched`, `request.rejected`, `request.failed`, `request.cancelled` and `wsdl.served`, with its `duration`, and, but for `request.cancelled`, its HTTP `status`, and `fault`, the fault's code, for a fault. Those of a call carry `endpoint`, `operation` and `version` once they are known, and those of a call a route serves `route`, and, but for `request.received`, `handler`, `workflow` or `agent`, and `responder`, as far as they apply. None holds a message, a header block, a password or a fault's detail.

| Event                     | Level | When                                                                                                  | Further data                                                                                                                                                                  |
| ------------------------- | ----- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`        | warn  | The session mapping failed, did not give an object, or gave `id` (EXC-004)                            | `error`. Emitted first                                                                                                                                                        |
| `request.received`        | debug | A route took the call, its message read, before its handlers run                                      |                                                                                                                                                                               |
| `request.completed`       | info  | A handler's responder answered, with a message or a fault                                             |                                                                                                                                                                               |
| `request.unmatched`       | info  | No route serves the operation: a `Receiver` fault, `Not implemented`; or another path: answered `404` | `path`, for a path                                                                                                                                                            |
| `request.rejected`        | info  | A `Sender`, `MustUnderstand` or `VersionMismatch` fault of its own, or `405`, `413` or `415`          | `reason`: `method`, `media-type`, `size`, `xml`, `envelope`, `version`, `must-understand`, `operation`, `action`, `message`, `header`, `security` or `addressing`; `problems` |
| `request.failed`          | error | Answered with the `Receiver` fault                                                                    | `reason`: `mapping` or `parameters`, mistakes in the script (LSN-009), `workflow`, `agent`, `store`, `responder`, `response` or `internal`; `error`; `problems`               |
| `request.cancelled`       | info  | The client went away before it was answered                                                           |                                                                                                                                                                               |
| `operation.unimplemented` | warn  | When it starts, for each operation of an endpoint it serves that no route serves                      | `endpoint`, `operation`                                                                                                                                                       |
| `wsdl.served`             | debug | With `publishWsdl`, the WSDL, or a file it imports, was published                                     | `document`                                                                                                                                                                    |

A client that follows a run (RSP-004) sees an event only where the script names it, and only with the fields its manifest marks public: the component SPECs list them. `request.completed` and `request.failed` carry `streamed: true` for a request answered with a stream. The HTTP listener's events name an agent a handler called as `agent`, beside `workflow`, and `request.failed` has the reason `agent` for an agent that failed.

`Service`, `Config`, `Route`, `Handler`, `HttpResponder`, `AgentStep`, `PromptStep`, the other step types and the sinks emit no events of their own.

What stays in the system log, from what components write today: the service and its listeners starting and stopping, a port that cannot be opened, requests closed and scheduled runs still going after the drain timeout, a listener that fails to stop, a sink that fails, and the error behind a `request.failed` with reason `internal`. The Kafka listener adds the partitions the group assigns and revokes, offsets it could not commit, dead letters it could not send, what Kafka's client reports, and the error behind a `message.retried` with reason `internal`. The AMQP listener and connector add their connection, lost and restored, the links the broker detached and attached again, and, for the listener, the error behind a `message.retried` with reason `internal`. The gRPC listener adds the services it serves when it starts, calls cancelled after the drain timeout, and the error behind a `request.failed` with reason `internal`; the gRPC connector, a warning when it sends its metadata unencrypted. The GraphQL listener adds the path it serves when it starts, requests cut off after the drain timeout, and the error behind a `request.failed` or a `field.failed` with reason `internal`.

**`App`** (`@tessere/app`, APP-015). Each command line that runs a command ends in exactly one of `command.completed` and `command.failed`, so at `info` it gives one record; a line the app can't read gives `command.rejected`. All of them carry the `command`, and those of a run the `workflow` or `agent` it calls.

| Event               | Level | When                                                                                                                                                     | Further data                                                                                                                                                                              |
| ------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped`  | warn  | The command's session mapping failed, did not give an object, or gave `id` (EXC-004)                                                                     | `error`. Emitted first                                                                                                                                                                    |
| `command.started`   | debug | The command's call starts                                                                                                                                |                                                                                                                                                                                           |
| `command.completed` | info  | The workflow or agent finished, and the command wrote its output                                                                                         | `output`, the id of the output it wrote, if any; `exitCode`; `duration`                                                                                                                   |
| `command.rejected`  | info  | The command line can't be read, such as one without a required argument, or names no command: the user's mistake, which the command's help answers       | No `workflow` or `agent`, and no `command` for a line that names none                                                                                                                     |
| `command.failed`    | error | Its parameters could not be mapped, or were refused; the workflow or agent failed; an output could not be written; or something the script did not cause | `exitCode`; `reason`: `mapping`, with `error`, `parameters`, with `problems`, `workflow` or `agent`, with `duration`, `output`, with `error`, or `internal`, which the system log reports |

## 7. App log

The app log is for the people who write and use the script. It lets an author follow what the application does, without the VS Code extension, and record outcomes that matter to the application, such as a functional error that needs investigation.

### 7.1 From events to records

The logger subscribes to events (CORE-041). For each event at or above the minimum level that applies (LOG-027, LOG-028, LOG-014), it builds an app record, with the session context of the code that emitted it, and delivers it as it does system records (section 4).

| Record field          | Contents                                                                      |
| --------------------- | ----------------------------------------------------------------------------- |
| `level`               | The event's level                                                             |
| `stream`              | `app`                                                                         |
| `message`             | The event's message                                                           |
| `event`               | `name`, the event's name; `type`, the type that declared it; `data`, its data |
| `component`           | The id of the instance that emitted it                                        |
| `session`, `workflow` | From the session context of the code that emitted it (section 3)              |

```json
{
  "timestamp": "2026-11-11T09:30:12.418Z",
  "level": "INFO",
  "stream": "app",
  "message": "The request was answered",
  "event": {
    "name": "request.completed",
    "type": "HttpListener",
    "data": {
      "route": "greet",
      "responder": "greeting",
      "method": "GET",
      "path": "/greet/Ada",
      "statusCode": 200,
      "duration": 3.2
    }
  },
  "component": "api",
  "session": { "id": "…" }
}
```

A layout reads the record's `session` and `workflow` under those names, and its other fields as `log` (section 8). Without a layout, a sink writes the record as it is.

- **LOG-026** (MUST) The logger MUST write the app stream from events only: each event it accepts becomes one app record, built when the event is emitted (LOG-008), with the event's level and message, its name, type and data in the record's event, and the session context of the code that emitted it (LOG-006). Nothing else writes app records.

### 7.2 One log by default

Someone new to Tessere should have one log to watch and nothing to set up. So until a script configures its app log, events are written together with the system log: to the same sinks, from the same minimum level, which the operator sets with `LOG_LEVEL`. A plain `tessere run` then shows the engine and the application in one place, on the console, in lines they can read when the console is a terminal ([RT-016](../../runtime/SPEC.md#1-service-definition)).

The records are still marked `app`, so they can be told apart, and a record looks the same before and after a script sets up its own app log.

- **LOG-027** (MUST) While a script does not configure its app log (LOG-028), the logger MUST write app records to the sinks of the system log, from the minimum level of the system log (LOG-013). A distribution gets this by naming its logger as a subscriber to events (CORE-041), as the Standard Distribution does.

### 7.3 Configuring the app log in a script

A script that wants its app log apart from the system log, somewhere else or at another level, says so in a `Logger` block: from which level, and in its `Sinks` collection, the sinks the app log is delivered to:

```text
Service
  name = "Orders"

  Config
    logLevel = %env(APP_LOG_LEVEL, "info")%

  Logger
    level = {{ config.logLevel }}

    Sinks
      ConsoleSink
        format = "pretty"
```

`Sinks` accepts every type of kind `sink`, so sinks can come from any component package (LOG-017). They belong to the app log: nothing else in a script uses them.

For the author, `Logger` is a block like any other. What is specified here is where it comes from: the `Logger` type is declared in the manifest of `@tessere/logger`, with kind `logger`, in the same way that `Config` comes from `@tessere/config` and `ConsoleSink` from `@tessere/sink-console`. When the service is built, the service locator creates it with the level, the sinks of its `Sinks` collection and the shared logger, and it hands the level and the sinks to the logger. The service only has a place for it, and needs to know nothing about logging.

- **LOG-028** (MUST) A script MUST be able to configure its app log in a `Logger` block of the service: `level`, the minimum level of the events written, `layout`, how each record is written (LOG-031), and `Sinks`, a collection of the sinks the app log is delivered to. `level` MAY be an expression evaluated at instantiation, so that it can come from the service's config and, through it, from the environment. What the block does not give keeps its default (LOG-027): without `level`, the level of the system log, without `layout`, the distribution's default (LOG-030), and without `Sinks`, the sinks of the system log. The `Logger` type MUST be provided by `@tessere/logger`, as a component of kind `logger`.

### 7.4 Logging more for a workflow or a step

At `info`, an app log shows requests and failures, not every step. An author who wants more for one workflow or one step raises the level there:

```text
Workflow(place-order)
  Steps
    ConnectorStep(stock)
      logLevel = "debug"
      connector = @warehouse
      options
        method = "GET"
        path = "/stock"
```

While `stock` runs, events from `debug` up are written: `step.started` and `step.completed`, with the step's output, and also the connector's `call.completed`. The level applies to everything the step does, not only to the step's own events, because that is what following a step means. The workflow component sets it for the code the workflow or step runs, under `APP_LOG_LEVEL` (EXC-006), and only the logger reads it. Like the `Logger` block's `level`, it can be an expression evaluated when the service starts, such as `{{ config.orderLogLevel }}`, so that it can be changed per environment.

- **LOG-014** (MUST) Authors MUST be able to set the minimum level of the app log for one workflow or one step, with a `logLevel` attribute on the `Workflow` block or the step. It MUST replace the level of the app log for every event emitted while that workflow or step runs, including those of the components it calls, and the innermost one MUST win. The workflow component MUST emit events at defined points of every step: when it starts, when it ends, with its output, and when it fails, with the error (section 6.4). A step type MAY add events of its own.

### 7.5 Logging one thing on purpose

`logLevel` shows everything a step does. To record exactly one thing, whatever the level of anything else, the author writes a log step. Its level, its message and its data are the author's:

```text
// The result of one step, which would otherwise show only at debug.
LogStep(stock_level)
  level = "info"
  message = "Stock level"
  data = {{ state.stock }}

// An outcome that needs attention, with a message that says which order.
LogStep(order_rejected)
  condition = {{ state.check.approved === false }}
  level = "warn"
  message = "Order {{ params.orderId }} was rejected"
  data
    order = {{ params.orderId }}
    reason = {{ state.check.reason }}
```

Its record is written like any other event's, if its level is at or above the level that applies there, so an author chooses a level that shows. A log step at `debug` records something only while that workflow is being followed. Its message, like its data, is evaluated each time it runs, so that what a reader of the app log sees first can say what the record is about; its level is the same for every record. A log step produces no value: it leaves the state and the workflow's result as they were, even as the last step.

- **LOG-015** (MUST) Authors MUST be able to write an app record on purpose, for a value or an outcome of a workflow, with a log step: a step with a `level`, a `message`, optional `data` and an optional `condition`. If its condition holds, or it has none, it emits one event, `outcome.logged`, with that level, message and data. Its `level` MUST be written in the script as a plain value, not an expression, so that it is fixed for the block and known when the script is validated (LOG-022). Its `message` MUST be evaluated each time the step runs, as its `data` is: plain text, a template, or one expression. A message that cannot be evaluated, or that gives anything but text that is not empty, MUST fail the step. It MUST NOT change the workflow's state or result.

### 7.6 Fields

- **LOG-016** (MUST) The fields that app records contain MUST be configurable by the author, with the app log's layout (LOG-031), and an organization MUST be able to set rules for them, such as fields that are required or never logged ([OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails)).

Both streams are bound by NFR-002: secrets never appear in log records. How the logger recognizes a secret value at run time is part of [OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails). The data each event declares (CORE-039) tells the author of a layout what each event makes available, and gives those rules something to check before a script runs.

## 8. Layouts

Tessere builds the same record for every entry, in every distribution (section 2). What a destination needs differs between organizations. Their logging standard, such as the Elastic Common Schema, names and nests fields its own way, and holds what they use to find a record again, such as the id a request came in with. Tessere cannot know these: a script's session mapping takes such values from the event (EXC-004). A **layout** says what a sink writes for each record: its fields, their names and their structure.

A layout is written like a value in a script: an object whose values are data or expressions, at any depth, or one expression that gives the object. Its expressions are evaluated for each record that is written, with the execution's values of the moment the record was written, and `log`, which exists only for a layout. They read:

| Name       | What it is                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log`      | The log record Tessere built (section 2): its `timestamp`, `level`, `stream`, `message`, `event` and `component`, the id of the component that wrote it, and its `session` and `workflow`, with the `id` and `stepId` of the workflow and step it belongs to, and the `index` of the item of a for-each step's run, if it is in one. For an app record, `event` holds the event's `name`, `type` and `data` (section 7.1) |
| `session`  | The session the record belongs to (section 3), of the handling of one incoming event, such as an HTTP request or a message. `id` identifies it, and beside it is what its listener's session mapping took from the event (EXC-004), such as the id the event came in with. Undefined outside an execution                                                                                                                 |
| `workflow` | The result of the workflow its listener ran for the execution, such as an HTTP handler's (LHTTP-012). Undefined until it has run. The workflow and step the record belongs to are `log.workflow`                                                                                                                                                                                                                          |
| `vars`     | What the execution's handlers stored (LHTTP-012), such as the user a request is made for. Empty without                                                                                                                                                                                                                                                                                                                   |
| `config`   | The service's config. Empty until the service is built                                                                                                                                                                                                                                                                                                                                                                    |

A record's trace and span ids are in the record, as `log.trace.id` and `log.trace.spanId`, from [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md#9-logs). The logger reads them from the execution context when it builds the record, as it reads the session (section 3), so they are those of the code that wrote it, though the record is delivered later. They change within a session, from one span to the next, such as from one step to another, which lets a backend show the records of each step beside its span.

Each stream has its own layout:

|             | System log                                  | App log                                                      |
| ----------- | ------------------------------------------- | ------------------------------------------------------------ |
| Set by      | The distribution, in its service definition | The script's `Logger` block, else the distribution's default |
| Without one | The record as Tessere builds it             | The record as Tessere builds it                              |

Without a layout, a sink writes the record as Tessere builds it (section 2), as in the example of section 7.1. It has the names a layout reads: `session` and `workflow`, and the fields of `log` at the top. It holds neither the workflow's `params` nor `config`, which can be large or hold personal data: a layout that wants them reads them. The request itself is not in a layout's scope: what of it the log needs, the script takes from it with the listener's session mapping, so that nothing else of the request reaches a log.

In a script, the layout is the `Logger` block's `layout`:

```text
Logger
  level = "info"
  layout
    "@timestamp" = {{ log.timestamp }}
    severity = {{ log.level.toLowerCase() }}
    message = {{ log.message }}
    event = {{ log.event.name }}
    session = {{ session?.id }}
    step = {{ log.workflow?.stepId }}
    request_id = {{ session?.requestId }}
    data = {{ log.event.data }}
```

In a service definition, the layouts are arguments of the logger, next to the level and the sinks of each stream. Their values are written as in a script, in YAML strings, and can also be read from the distribution's environment, with `%env(NAME)%`:

```yaml
Logger:
  class: '@tessere/logger#Logger'
  args:
    - context: $context
      system:
        level: '%env(LOG_LEVEL)%'
        sinks: ['@SystemConsole']
        layout:
          '@timestamp': '{{ log.timestamp }}'
          log:
            level: '{{ log.level.toLowerCase() }}'
          message: '{{ log.message }}'
          service:
            name: '{{ config.service_name }}'
            environment: '%env(ENVIRONMENT)%'
      app:
        layout:
          '@timestamp': '{{ log.timestamp }}'
          message: '{{ log.message }}'
          event:
            action: '{{ log.event.name }}'
```

[examples/extended](../../../examples/extended) shows both in full: a distribution with a layout for each stream, and a script that replaces the app log's.

- **LOG-029** (MUST) What a sink writes for a record MUST be what its stream's layout gives for it, if the stream has a layout, and the record as it is otherwise. A layout MUST be evaluated once for each record that is written, after its level is checked, with the execution's values of the moment the record was written (LOG-008, EXC-002), and MUST NOT hold up the code that wrote it. A field whose value is undefined, and an object left empty without such fields, MUST be left out.
- **LOG-030** (MUST) A distribution MUST be able to set the system log's layout, and a default layout for the app log, in its service definition, as arguments of its logger, with their values written as in a script. Their expressions MUST read only `log`, `session`, `workflow`, `vars` and `config`, the names the logger's `scope` gives in the service definition (CORE-024), and reading any other name MUST be an error when the service definition is loaded. Not the request: what of it the log needs, the listener's session mapping takes from it. A script MUST NOT be able to change the system log's layout (LOG-020).
- **LOG-031** (MUST) A script MUST be able to set the app log's layout with `layout` in its `Logger` block. It MUST replace the distribution's default as a whole.
- **LOG-032** (MUST) A layout that fails for a record MUST NOT affect the execution, nor the other records: the record MUST be written as it is, with the error under `layoutFailed`. The logger MUST also give sinks the error on its own, as the entry's `layoutFailed` (CORE-034), so that a sink can tell a layout that failed from one that gives a field of that name.
- **LOG-033** (MUST) A sink that writes records as data, such as the console's `json` format or Splunk, MUST write what the layout gives. A sink whose destination has a model of its own, such as OpenTelemetry (LOG-018), or that writes for people, such as the console's `pretty` format, MAY take what it needs from the record itself. `sink-otel` takes OpenTelemetry's own fields from the record, and gives the top-level fields of what the layout gives as attributes beside them (SOTEL-008).

A layout cannot read the request, but it can read what a session, a workflow's result or `vars` holds, so it can still write a secret a script put there. NFR-002 still applies, and the guardrails of [OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails) are meant to apply to what a layout gives. A layout is also what a sink that sends records out of the process sends of them: `sink-otel` exports the fields a layout gives (SOTEL-008), and, whatever the layout, the session's id and values, as the spans of its run carry them, with the script's secrets masked (SOTEL-001, OBS-017). A session's values may be personal data, so a script keeps out of its `Session` what mustn't leave the process.

## 9. Sinks

A sink delivers records to one destination. Sinks are components named `sink-<type>`, such as [`sink-console`](../sink-console/SPEC.md). [`sink-otel`](../sink-otel/SPEC.md) exports records over OTLP, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Proposed sinks are `sink-file` and `sink-splunk`.

- **LOG-017** (MUST) Sinks MUST implement `ILogSink` (CORE-034) and MUST be components of kind `sink` (CORE-019).
- **LOG-018** (MUST) Tessere's logging contracts MUST NOT depend on OpenTelemetry. Tessere MUST support OpenTelemetry logs through a sink, `sink-otel`, which maps records to the OpenTelemetry logs data model: levels to severity numbers, and the session context to trace and span ids.
- **LOG-019** (MUST) A sink MUST report a failed delivery by rejecting the promise `write` returns, and MUST NOT write to the logger it delivers for.

## 10. Debugging

The logger reports no debug points (DBG-011): it records what executions do, and takes part in none of their flow, so a script's `Logger`, of kind `logger`, takes no breakpoint ([core SPEC, section 5](../../system/core/SPEC.md#5-debugging)). While an execution is paused, the logger goes on writing the records of the others, and delivering them to its sinks.

In debug mode, the debug session writes the records that the app log writes to the debug console, from the level the debugger asks for, as well as to the sinks, which get them as before (DBG-017, [OQ-22](../../../SPEC.md#oq-22-logs-in-debug-sessions), resolved). The session is one more subscriber to events (CORE-041), so the logger changes nothing for it.

## Status

`Logger` builds each record when it is called, with the fields and names of LOG-003, and its session and workflow from the session context (LOG-006), and delivers the records in one batch per sink per turn of the event loop (LOG-008, LOG-009). A failing sink does not affect the others (LOG-010). The logger reports sinks that fail, drop records and recover, as system records to the system log's other sinks, or on stderr, at most once a minute (LOG-039, LOG-040). `flush` delivers what is pending, waits for the deliveries in flight, and flushes the sinks of both streams, for 5 seconds at most, or its `flushTimeout`, and gives each sink's `flush` the deadline as a signal (LOG-012). `sink-otel` holds, batches and drops records as section 4.1 says (LOG-011, LOG-036 to LOG-038).

It writes both streams (LOG-001). It is the Standard Distribution's event subscriber (CORE-041) and writes the events at or above the level that applies as app records (LOG-026): to the system log's sinks and from its level by default (LOG-027), or as a script's `Logger` block configures them. That block is the package's `Logger` type, `AppLog`, of kind `logger` (LOG-028). The workflow component sets the app log's level for the code a workflow or step runs (LOG-014, EXC-006), which the logger reads and leaves out of records. The standard components emit the events of section 6.4. Gaps against the specification:

- System records carry no event names (LOG-005), but for the logger's reports of its sinks (LOG-039), nor the component that wrote them.
- No metric counts the records sinks drop (LOG-041): the logger is a shared service, and only components are given a telemetry handle.
- The runtime gives the logger's `flush` no signal yet, so its deadline is its own, until the service has a grace period (RT-007).
- Durable executions don't exist yet, so LOG-042 has nothing to apply to.
- Layouts (LOG-029 to LOG-033) work: the logger takes the system log's layout and the app log's default from its settings in the service definition, compiled by the runtime (CORE-024), and the `Logger` block's `layout` replaces the app log's. Sinks get the record itself as `output` without a layout, and why a layout failed as `layoutFailed` (LOG-032). There are no guardrails for the fields of app records ([OQ-20](../../../SPEC.md#oq-20-app-log-fields-and-guardrails)). Event data is written as it is, such as a step's whole output at `debug`.
- Nothing checks a manifest's event declarations before it is published (CORE-031); the service locator checks them when a distribution is loaded.
- Each record has its `trace`, from the execution context's `trace()`, which the distribution's telemetry provider answers, from [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md). `sink-otel`, the sink of LOG-018, is [`@tessere/sink-otel`](../sink-otel/SPEC.md).
