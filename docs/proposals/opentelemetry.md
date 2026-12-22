# Proposal: OpenTelemetry

Status: draft, 2026-11-29. Phases 1 to 3 are implemented, pending acceptance: Core's contract, the runtime's and the framework's part, the engine, [`@tessere/telemetry-otel`](../../packages/components/telemetry-otel/SPEC.md), on version 3 of OpenTelemetry's SDK for JavaScript, trace ids in log records, the spans and metrics of every component, the sink, [`@tessere/sink-otel`](../../packages/components/sink-otel/SPEC.md), the Standard Distribution's wiring, and the end-to-end test in `packages/qa`. Not yet: phase 4. The span names of sections 1 and 7 are to be replaced by those of [the draft proposal for traces that mirror the script](traces-mirror-script.md), of 2026-12-21, which keeps their kinds and attributes, adds a span for each block of the script that acts, among them an internal one around a call of a connector's declared query, and moves an agent's `execute_tool` span onto the span of the tool it calls.

This proposal designs how Tessere supports OpenTelemetry: the traces, metrics and logs a service exports, and how its components produce them. It answers the telemetry part of [OQ-13, shared abstractions and base classes in Core](../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core), including where the current span is kept, and the point that [section 8 of the logger SPEC](../../packages/components/logger/SPEC.md#8-layouts) leaves to tracing: where a log record's trace and span ids come from. It designs what OBS-003 to OBS-006, LOG-018 and [Appendix B](../../SPEC.md#appendix-b-opentelemetry) ask for.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted. Claims about the code name the file and line they were checked against, on 2026-11-29; claims about OpenTelemetry link to their sources.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [What stands in the way](#3-what-stands-in-the-way)
4. [Core's telemetry contract](#4-cores-telemetry-contract)
5. [What the runtime does](#5-what-the-runtime-does)
6. [The engine](#6-the-engine)
7. [Spans](#7-spans)
8. [Metrics](#8-metrics)
9. [Logs](#9-logs)
10. [Operating a service with telemetry](#10-operating-a-service-with-telemetry)
11. [Safety, privacy and testing](#11-safety-privacy-and-testing)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

OpenTelemetry is the open standard for traces, metrics and logs. A service sends them over OpenTelemetry's protocol, OTLP, to a collector, and from there to the backend an organization uses, such as Grafana, Datadog, Honeycomb or Elastic. A **trace** follows one request through every service it reaches. It is made of **spans**, one for each piece of work, such as handling the request, running a step or calling a database, each with its start, its end, its outcome and attributes that describe it. The specification promises that for an end user, OpenTelemetry is a switch (Appendix B).

The proposal builds it in three layers, so that every component can take part without depending on OpenTelemetry:

```text
        components                      Core                         a component
 ┌──────────────────────┐      ┌──────────────────────┐      ┌───────────────────────────┐
 │ listeners, workflows │      │ ITelemetry:          │      │ @tessere/telemetry-otel:  │
 │ and steps, agents,   │ ───► │ spans, trace context │ ◄─── │ the OpenTelemetry SDK     │ ──► OTLP ──► collector
 │ models, connectors   │      │ and metrics          │      │ resource, sampler,        │
 └──────────────────────┘      └──────────────────────┘      │ exporters, propagator     │
            ▲                                                └───────────────────────────┘
            │ $telemetry: a handle for each instance                       ▲
            └──────────── the runtime: ServiceLocator and Runtime ─────────┘ start, flush
```

- **Core defines a contract**, `ITelemetry`: run some work in a span, read the trace context of an incoming event, write it into an outgoing call, and record a metric. Components use only this. It has an implementation that records nothing.
- **A component is the engine.** `@tessere/telemetry-otel` implements the contract on the OpenTelemetry SDK. A distribution wires it in as a shared service, as it wires in the logger, and names it under a new key of its service definition, `telemetry`. A distribution that leaves it out doesn't install the SDK, and its components record nothing.
- **The runtime is the plumbing.** It gives each component instance a handle of its own, `$telemetry`, as it gives each one its emitter, `$events` (FW-012). The handle knows the instance's type, id and package, so every span names what made it. The runtime starts the engine when a service starts, and flushes it last when the service stops.

What each component records follows OpenTelemetry's semantic conventions where they exist, such as those for HTTP and databases: the names OpenTelemetry gives to common operations and their attributes. Tessere's own attributes, named `tessere.*`, cover what only Tessere has: sessions, workflows, steps, and the ids a script gives. A request whose workflow calls two systems gives one trace:

```text
GET /orders/{orderId}         server    HttpListener(api)         tessere.session.id = 7f3c…
└─ workflow get-order         internal  Workflow(get-order)
   ├─ step stock              internal  ConnectorStep(stock)      code.file.path = index.tess, code.line.number = 41
   │  └─ GET                  client    HttpConnector(warehouse)  http.response.status_code = 200
   └─ step price              internal  ConnectorStep(price)
      └─ SELECT prices        client    PostgresConnector(shop)   db.system.name = postgresql
```

And an agent, which runs a workflow as its tool:

```text
POST /chat                    server    HttpListener(api)
└─ invoke_agent support       internal  Agent(support)
   ├─ chat claude-opus-5-5    client    AnthropicModel(claude)    gen_ai.usage.input_tokens = 812
   ├─ execute_tool find-order internal  Agent(support)
   │  └─ workflow find-order  internal  Workflow(find-order)
   │     └─ step find         internal  ConnectorStep(find)
   │        └─ find orders    client    MongodbConnector(db)
   └─ chat claude-opus-5-5    client    AnthropicModel(claude)
```

Every log record written while a span is current carries the ids of its trace and span, so that a request's logs and its trace lead to each other, whether the logs go to stdout, as today, or over OTLP through a new sink, `sink-otel`.

For an operator, it is a switch and the standard settings of OpenTelemetry. `TESSERE_TELEMETRY=true` turns it on, and the `OTEL_*` variables say where to send what:

```sh
TESSERE_TELEMETRY=true
OTEL_SERVICE_NAME=orders
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

No script changes. Telemetry is off by default (OBS-005), and while it is off, the SDK is never loaded.

## 2. Where things stand

**The specification** asks for OpenTelemetry in several places, and leaves the design open:

| Where                          | What it says                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| §1.5, §2.1, CORE-012, CORE-013 | Core may, and for a capability like telemetry should, offer a shared abstraction, so that components don't depend on a third-party package directly; where it does, they must use it |
| OBS-002                        | Every log entry of an execution names its workflow, its execution id and its step                                                                                                    |
| OBS-003                        | A span per workflow execution and per step, and spans for connector calls; listeners extract trace context, and connectors inject it (SHOULD)                                        |
| OBS-004                        | Execution counts, durations and outcomes per workflow, and calls, latency and errors per connector (SHOULD)                                                                          |
| OBS-005                        | One setting turns it on or off, off by default (SHOULD), and the `OTEL_*` variables configure it (MUST)                                                                              |
| OBS-006                        | No significant overhead when it is off (MUST)                                                                                                                                        |
| LOG-018                        | The logging contracts don't depend on OpenTelemetry; a sink, `sink-otel`, exports records with trace and span ids                                                                    |
| OQ-13                          | Open: an abstraction in Core, base classes in Core, or the OpenTelemetry API directly; and where the current span is kept                                                            |
| Logger SPEC §8                 | Trace and span ids are not in a record yet: "where they belong is decided with tracing"                                                                                              |
| Roadmap                        | OpenTelemetry is part of phase P4                                                                                                                                                    |

**The code** has none of it yet. No Tessere package depends on OpenTelemetry. The one exception is indirect: the Anthropic SDK, which `@tessere/model-anthropic` uses, depends on `@opentelemetry/api` 1.10.0 and traces itself (section 3.6). The [User Guide](../user-guide.md) lists OpenTelemetry traces and metrics as planned.

**What telemetry builds on.** Tessere already has most of what a trace needs:

- **Executions.** Every incoming event is handled in an execution of its own, which the runtime starts, with a session id (EXC-001, EXC-003). The workflow component scopes the code each workflow and step runs (EXC-005). A span for each event, workflow and step follows the same lines.
- **One place for each kind of work.** Every step of every type runs through `StepRunner.runStep` (`packages/components/workflow/src/Runner.ts:146`), the steps of bundles and sub-workflows included. Every model call, whichever the provider, runs through `AbstractModel.generate` (`packages/components/agent/src/AbstractModel.ts:44`). Each listener starts its executions in one or two places, and each connector makes its calls in one.
- **Source locations.** Every definition in the service model carries its file and line (DSL-014, CORE-027), so a step's span can point at the line of the script that defines it. The service locator already gives an instance where its block is written, as `$source` (`ServiceLocator.ts:552`), though no step type asks for it yet.
- **Rules for what is safe to show.** The events of every component already leave out secrets, the values of SQL parameters and rows, MongoDB documents, query strings and what files hold ([logger SPEC, section 6.4](../../packages/components/logger/SPEC.md#64-events-of-the-standard-components)). Spans and metrics follow the same rules.
- **What the runtime gives each instance.** The service locator already gives every instance what is its own, `$id` and `$events` among it (`packages/runtime/src/ServiceLocator.ts:541-574`), and flushes the shared services when the service stops (`:588`).

## 3. What stands in the way

These are what an integration of OpenTelemetry has to deal with in Tessere, each with the decision it leads to. Sections 4 to 11 build on them.

### 3.1 Patching modules doesn't suit Tessere

Most of OpenTelemetry's instrumentation for Node.js patches libraries as they are loaded, which `@opentelemetry/auto-instrumentations-node` does for HTTP, PostgreSQL, MongoDB and many more. Tessere's packages are ES modules, and the service locator loads components with a dynamic `import()` (`ServiceLocator.ts:185`). Patching ES modules needs a loader hook that is registered before the modules it patches are imported, which [OpenTelemetry itself calls experimental](https://github.com/open-telemetry/opentelemetry-js/issues/4586). Libraries are moving to `diagnostics_channel` instead, which needs no patching: Fastify, which the HTTP listener runs on, and mysql2 already publish tracing channels (`node_modules/fastify/lib/handle-request.js:22`, `node_modules/mysql2/lib/tracing.js`).

A patched library also knows only its own calls. It can say that a `SELECT` took 4 ms, but not which step of which workflow ran it, which is what the author and the operator of a Tessere service want to know.

→ **Each component instruments itself**, through Core's contract, at the points it already knows. Tessere loads no instrumentation that patches modules. An operator who adds it through `NODE_OPTIONS` gets a second span for each HTTP call, which the docs will say.

### 3.2 Two stores of async context

Tessere keeps executions in an `AsyncLocalStorage` of its own (EXC-002). OpenTelemetry keeps the current span in another one, through its context manager, and the libraries that trace themselves read it there (section 3.6). The two treat a new execution differently. `ExecutionContextStore.execute` starts every execution in a fresh frame, without the values set for the code around it (`packages/runtime/src/ExecutionContextStore.ts:147`), as EXC-003 requires. A span kept under a `ScopeKey` (EXC-006) would be lost at that boundary, while OpenTelemetry's context passes it on.

→ **The current span lives in OpenTelemetry's context**, which the engine registers. Tessere's execution context reaches it through a new method, `trace()`, which gives the trace and span ids of the code running now. The logger reads them there, as it reads the session (LOG-006), so it needs no new wiring (section 9). Since Node.js 24, `AsyncLocalStorage` is built on async context frames by default (`node --help` lists `--no-async-context-frame` to turn them off), which makes a second store cheap to keep.

### 3.3 Shared services are made for every command

The runtime creates a distribution's shared services for every command, `validate`, `test` and `bundle` included (`Runtime.create`, `packages/runtime/src/Runtime.ts:237`), and `tessere distro` creates them too, to check a definition (`load`, `packages/distro/src/Distro.ts`). Nothing tells a shared service that a service is starting: `ServiceLocator.close()` only flushes them (`ServiceLocator.ts:588-597`). An engine that exported from the moment it was created would export during `tessere validate`.

Two more facts constrain when the engine starts:

- **Metrics have no proxy.** Before an SDK is registered, OpenTelemetry's tracing API gives out proxies, which start recording once it is. Its metrics API does not: it gives a meter provider that records nothing (`node_modules/@opentelemetry/api/dist/api/metrics.mjs:30`), and an instrument taken from it records nothing, ever.
- **Components do work while the script is built.** The PostgreSQL, MySQL and MongoDB connectors check their queries, and the OpenAPI connector and listener their documents, in the calls of their manifests' `construct` (`ServiceLocator.ts:577-583`), before any listener starts.

→ **The engine does nothing when it is created. The runtime starts it**, through a `start` of the provider's contract, when it starts a service: after the script is validated, and before it is built, so that the checks of the build are traced too. It never starts for `validate`, `test`, `bundle` or `tessere distro`. A handle is live: an instrument that a component takes in its constructor records once the engine has started, and `enabled` is true or false at the moment it is read.

### 3.4 Milliseconds and seconds

Every duration Tessere exposes is in milliseconds (NFR-014). OpenTelemetry's conventions measure durations in seconds, as in `http.server.request.duration`. NFR-014 already says what to do where an external system uses another unit: convert at the boundary.

→ The contract takes milliseconds, and the engine converts them to seconds as it records them, into the buckets the conventions advise, which the metrics API lets an instrument declare (`advice.explicitBucketBoundaries`).

### 3.5 Log records are delivered later

The logger builds a record when it is called, and delivers it in a later turn of the event loop (LOG-008). Whatever span is current when a sink writes the record is not the span of the code that wrote it.

→ A record's trace and span ids are read when it is built, as its session is (LOG-006), and kept in the record, as `trace` (section 9).

OpenTelemetry's own pipeline for logs clashes with LOG-019 as well, under which a sink's `write` rejects when a delivery fails. The SDK's batch processor accepts records and exports them later, and reports an export that failed only to its diagnostics. → `sink-otel` exports each batch the logger gives it with the OTLP exporter for logs directly, and settles `write` with the outcome of the export.

The SDK's diagnostics can't go to the system log either. With a collector that is down, every export fails. If each failure were a system record, `sink-otel` would export it, fail, and report another. → The engine reports its own failures on stderr, as the logger reports a sink that fails (`packages/components/logger/src/index.ts:339`), and no more than one for each kind of failure within an interval.

### 3.6 Libraries that trace themselves

The Anthropic SDK traces its own calls, through `@opentelemetry/api`. Unless a client is given `openTelemetry: false`, or `ANTHROPIC_OPEN_TELEMETRY=false` is set, it starts a span for every call with the tracer provider registered globally, and writes trace headers into its requests (`node_modules/@anthropic-ai/sdk/internal/tracing.mjs:59-101`). Today nothing registers one, so it records nothing. Once the engine registers its provider, every call to Claude would have two client spans: the SDK's and the model component's.

Other libraries will follow, and a span from one of them is welcome where Tessere has none of its own.

→ The engine registers its providers globally, so that such spans join the trace, beneath the span of the component that made the call. Where a component already makes a span for the same call, it turns the library's off. `AnthropicModel` gives its client `openTelemetry: false`, so that a model call has one span whichever provider serves it (AGT-041). Keeping the SDK's span instead, which knows more about the HTTP exchange, is an open question (section 15).

### 3.7 MCP carries trace context in its messages

The MCP connector keeps one transport for all its calls, whose headers are fixed when it connects (`packages/components/connector-mcp/src/McpConnector.ts:398`). Headers for each call would need a `fetch` of its own, which the transport accepts. MCP has a place for trace context in each message instead: the `_meta` of a request may hold `traceparent` and `tracestate`, as SEP-414 defines (`node_modules/@modelcontextprotocol/core/dist/schemas-DscsoNZN.mjs:71-87`). It works whatever the transport, stdio included.

→ The MCP connector writes the trace context into the `_meta` of each request. The MCP listener reads it from there (`packages/components/listener-mcp/src/McpListener.ts:369`), and otherwise from the headers of the HTTP request.

### 3.8 Workers

With `TESSERE_WORKERS`, a service runs in several processes, each of them the whole service ([the workers proposal](workers.md)), and each worker starts the runtime itself (`packages/distro/src/Cluster.ts:257`). Each one runs an engine of its own, which matters in three ways:

- **Metrics.** A backend tells the counters of one process from another's by their resource, the attributes that describe what sends them. Workers that shared one would overwrite each other's series. → Each process has a `service.instance.id` of its own.
- **Pull exporters.** A Prometheus exporter listens on a port for scrapes. Every worker would listen on the same port, which `cluster` shares among them, so each scrape would reach one worker, chosen at random. → Exporters push, with OTLP. A pull exporter is not supported on more than one worker.
- **The primary.** The process that starts and watches the workers builds nothing, but it writes records that matter, such as a worker that crashed (`Cluster.ts:184`, `:191`). → It starts the engine too, for its own records only, under an instance id of its own.

### 3.9 Span events are being deprecated

OpenTelemetry is [deprecating the API that adds events to spans](https://opentelemetry.io/blog/2026/deprecating-span-events/), `Span.addEvent` and `Span.recordException` among it, in favor of events written as log records, which carry the ids of their span. Tessere's events (CORE-040) would otherwise have been natural span events.

→ Component events reach OpenTelemetry as log records, through `sink-otel`, each under its event's name. No span has events, and a span records an error as its status and `error.type`, not as an exception. This suits Tessere: an event's data already follows the app log's rules (LOG-025), and the app log's level decides which events are written (LOG-014).

### 3.10 Conventions that are still moving

The conventions for HTTP, and since 2025 [those for databases](https://opentelemetry.io/docs/specs/semconv/db/database-metrics/), are stable. Those for generative AI, which agents and models need, [are still in development](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-spans/), as are [those for MCP](https://opentelemetry.io/docs/specs/semconv/registry/attributes/mcp/), and they moved to a repository of their own in 2026. Their names may still change.

→ The names of spans, attributes and metrics become part of a component's public interface, as the names of its events are (LOG-023): changing one is a breaking change of the component. Telemetry that follows conventions still in development is marked experimental in the component's SPEC. It follows `OTEL_SEMCONV_STABILITY_OPT_IN`, through which OpenTelemetry lets an operator choose the version of a convention.

### 3.11 Telemetry leaves the service

A trace goes to a collector and a backend that others may run, is often kept for weeks, and is read by more people than the service's logs. NFR-002 rules out secrets there, and personal data needs the same care. Three things are particular to traces:

- **Attributes.** The conventions suggest recording headers, query strings, statements and bodies in places. → Tessere records none of them, except where a component's SPEC says so (section 11). Amended by [the draft proposal for detail in traces](trace-detail.md#5-what-the-operator-captures): the operator may capture them by kind, off by default and on failed spans by default, with headers only by name.
- **An incoming trace context is the caller's claim.** A `traceparent` from outside chooses the trace a request joins, and, with the default sampler, whether it is sampled, so a caller can make a service record every request it sends. → Listeners continue an incoming trace, as OpenTelemetry does by default. Letting a listener on a public port start a trace of its own instead, linked to the caller's, is an open question (section 15).
- **Baggage** is a set of names and values that a caller sends with the trace context, and that propagates to every call made on the request's behalf. A service that calls third parties would forward whatever a caller sent it. → Tessere's default propagator is W3C Trace Context alone, and `OTEL_PROPAGATORS` adds baggage. This differs from OpenTelemetry's default, which includes it (section 15).

One requirement reads against this. LSN-007 says that a listener gives a session nothing of its own, such as a correlation id read from the event, and that the script's session mapping carries "an incoming correlation or trace id, if it wants one". Reading W3C Trace Context into a span is not a value of the session, so it doesn't break LSN-007, but the requirement should say so (section 16).

### 3.12 Work that outlives its span

Some work goes on after the code that waits for it has given up:

- When an agent's run times out or is cancelled, the workflow of a tool it was calling finishes on its own (`packages/components/agent/src/Agent.ts:523`).
- When a step of a bundle that runs its steps at once fails, the bundle fails at once, while the others go on (`packages/components/workflow/src/Step/BundleStep/index.ts:27`).

Their spans then end after the span of the code that called them. → That is what happened, and OpenTelemetry allows it: the caller's span records the timeout or the cancellation, and the child's span its own outcome. Metrics count the work too, since it was done.

### 3.13 Shutting down

When a service stops, the runtime stops its listeners, closes its connectors, and flushes the shared services (`Runtime.close`, `Runtime.ts:467`). Two things stand in the way of a complete trace:

- **Order.** `ServiceLocator.close()` flushes every shared service at once (`ServiceLocator.ts:588-597`). The logger's last batch may go to `sink-otel`, which needs the engine's exporter, so the engine has to stop after it. → The runtime flushes the service named under `telemetry` last.
- **Executions in flight.** The `Processor` doesn't track the executions in flight yet (FW-005), and there is no grace period yet (RT-007). An execution still running when the process exits loses its spans, as it loses its response. That is FW-005's to fix; until it is, telemetry has the same gap.

### 3.14 Metrics can't come from events

Events already carry durations and outcomes, so a subscriber could turn them into metrics without changing any component. But an event's data is built only when a subscriber reads it (LOG-025, `packages/runtime/src/Events.ts:170-191`), and the duration of a `step.completed` is built by the same function as the step's output (`Runner.ts:171-180`). A subscriber that read every duration would build the output of every step, on every request, which the app log at `info` never does.

→ Components record their metrics themselves.

### 3.15 Durable workflows, later

A durable workflow resumes after a crash, in another process (DUR-002), long after the span of the request that started it has ended. → When durability is built, a snapshot keeps the trace context of its execution, and the resumed run starts a trace of its own with a link to the first. Steps that are replayed (DUR-004) make no spans again. The contract has links from the start, so that durability needs no change to it.

## 4. Core's telemetry contract

Core defines what components record through, in a new module, `packages/system/core/src/Telemetry.ts`. It is shaped after OpenTelemetry's own model, so that the engine maps it one to one, but it is smaller, and it names nothing of OpenTelemetry:

```ts
// packages/system/core/src/Telemetry.ts (sketch)

/**
 * What a component records spans and metrics through (CORE-046). Each
 * instance has its own, as `$telemetry`, which names the instance in what it
 * records.
 */
export interface ITelemetry {
  /** Whether anything is recorded now. False before the service starts, and while telemetry is off. */
  readonly enabled: boolean;
  /**
   * Runs `fn` in a new span, a child of the current one, or of
   * `options.parent`, and ends the span when `fn` settles. If `fn` throws, the
   * span is marked failed, and the error is thrown on.
   */
  span<T>(name: string, options: SpanOptions, fn: (span: ISpan) => T | Promise<T>): Promise<T>;
  /** Starts a span that no single function encloses, such as one that ends in a callback. The caller ends it. */
  startSpan(name: string, options: SpanOptions): ISpan;
  /** The trace an incoming event belongs to, from the headers its caller sent. */
  extract(carrier: TraceCarrier): TraceParent | undefined;
  /** Writes the trace context of the code running now into the headers of an outgoing call. */
  inject(carrier: Record<string, string>): void;
  histogram(name: string, options: InstrumentOptions): IHistogram;
  counter(name: string, options: InstrumentOptions): ICounter;
  upDownCounter(name: string, options: InstrumentOptions): IUpDownCounter;
  /** An up-down counter whose values are read when metrics are collected, such as a pool's connections. */
  observableUpDownCounter(
    name: string,
    options: InstrumentOptions,
    observe: (record: MeasurementRecorder) => void,
  ): void;
}

/** One span. */
export interface ISpan {
  setAttributes(attributes: TelemetryAttributes): void;
  /** Renames the span, once what names it is known, such as the route of a request. */
  setName(name: string): void;
  /** Marks the span failed, with `error.type`: `errorType(error)`. */
  fail(error: unknown): void;
  /** Ends the span, now or at `time`, in milliseconds since the epoch (NFR-014). */
  end(time?: number): void;
  /** Runs `fn` with this span current, so that the spans it starts are its children. */
  run<T>(fn: () => T): T;
  /** Whether the span is recorded, so that attributes that are costly to build can be left out. */
  isRecording(): boolean;
}

export type SpanOptions = {
  /** `internal` unless given. */
  kind?: 'internal' | 'server' | 'client' | 'producer' | 'consumer';
  attributes?: TelemetryAttributes;
  /** The trace of an incoming event, from `extract`. */
  parent?: TraceParent;
  /** Starts a new trace, even inside one, with a link to `parent` if it is given. */
  root?: boolean;
  links?: readonly TraceParent[];
  /** When the work began, in milliseconds since the epoch, if before the span is started. */
  startTime?: number;
};

export type InstrumentOptions = {
  description: string;
  /** A duration, recorded in milliseconds, which the engine exports in seconds (NFR-014). */
  duration?: boolean;
  /** The unit of anything else, as UCUM writes it, such as `{token}` or `By`. */
  unit?: string;
  /** The bounds of a histogram's buckets, in the unit it records. Undefined for the defaults. */
  buckets?: readonly number[];
};

/** The trace that the code running now is in, the span that is current, and whether it is sampled. */
export type TraceIds = { readonly traceId: string; readonly spanId: string; readonly sampled: boolean };

/** What the shared service a distribution names under `telemetry` implements (CORE-047). */
export interface ITelemetryProvider {
  /** The handle of one instance: its type, its id, and the package and version that provide it. */
  forComponent(component: TelemetryComponent): ITelemetry;
  /** The trace and span of the code running now, if a span is current. */
  current(): TraceIds | undefined;
  /** Starts recording and exporting, when the runtime starts a service (FW-017). */
  start(service: TelemetryService, log: ILogger): Promise<void>;
  /** Exports what it still holds, and stops, when the service stops. */
  flush(): Promise<void>;
}

/** Records nothing: `span` only runs its function. */
export const NOOP_TELEMETRY: ITelemetry;
```

Beside these, the module defines `TelemetryAttributes` (values that are strings, numbers, booleans or lists of them), `TraceCarrier` (headers as a listener reads them), `TraceParent` (what `extract` gives, which only the engine reads), the instruments' `record` and `add`, `TelemetryComponent`, and `TelemetryService`: the name and version of the service, those of its distribution (DIST-004), and which process it is, the primary or a worker, by its number and the count. `errorType(error)` gives every component the same `error.type`: a string as it is, such as a status code; the code of an error that has one (CORE-004); the name of another error, such as `TypeError`; and `_OTHER` for anything else. `RecordingTelemetry`, which keeps all it records in memory, is the stand-in that components' tests share.

`IExecutionContext` gains one method, `trace()`, which gives the `TraceIds` of the code running now, or nothing, from the provider's `current()`.

What the contract leaves out, on purpose:

- **Span events and exceptions**, which OpenTelemetry is deprecating (section 3.9).
- **Baggage**, which no component reads.
- **A way to make a span current without a function**, so that a span never stays current for code it has nothing to do with. `run` is the only way.

Every span a handle starts carries `tessere.component.type` and, for an instance with an id, `tessere.component.id`. Its instrumentation scope, OpenTelemetry's name for what produced it, is the component's package and version. `span` is how most code uses it, as the HTTP connector would for each attempt of a call:

```ts
// packages/components/connector-http (sketch): a client span for each attempt
const fetched = await this.telemetry.span(
  request.method,
  {
    kind: 'client',
    attributes: { 'http.request.method': request.method, 'server.address': host, 'url.full': reported },
  },
  async (span) => {
    const headers = getFetchHeaders(merged);
    this.telemetry.inject(headers); // traceparent, and tracestate if there is one
    const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeout) });
    span.setAttributes({ 'http.response.status_code': response.status });
    return response;
  },
);
```

## 5. What the runtime does

**The handle.** A component type names `$telemetry` among its `construct.args`, as it names `$events` (CORE-020):

```yaml
# packages/components/connector-http/manifest.yaml (excerpt)
types:
  HttpConnector:
    kind: connector
    construct:
      args: [$id, description, Config, $events, $telemetry]
```

The service locator gives the instance its handle, from the provider's `forComponent`, with its type, its id, and the name and version of its package (FW-016). In a distribution without a provider, the handle is `NOOP_TELEMETRY`, so a type that names `$telemetry` works in every distribution. Its constructor defaults the parameter to the no-op, so that code that creates the component with `new` doesn't have to give one (FW-009).

**The provider.** A service definition names its provider under a new key, as it names `process` (CORE-045):

```yaml
# packages/tessere/services.yaml (excerpt)
services:
  # Records the spans and metrics of the components, and exports them with
  # OpenTelemetry while TESSERE_TELEMETRY is true. Off by default (OBS-005).
  Telemetry:
    class: '@tessere/telemetry-otel#OpenTelemetry'
    args: ['%env(TESSERE_TELEMETRY)%']

# The shared service the components record their telemetry through (CORE-047).
telemetry: '@Telemetry'
```

A definition whose `telemetry` names a service that doesn't exist, or one that doesn't implement `ITelemetryProvider`, is an error when it is loaded. A package that provides a provider says so in its manifest, with `telemetry: true` among its `services` (CORE-044), and `tessere distro update` names it under `telemetry`, unless another service is named there already, as it does for `process`:

```yaml
# packages/components/telemetry-otel/manifest.yaml
types: {}
services:
  Telemetry:
    export: OpenTelemetry
    args: ['%env(TESSERE_TELEMETRY)%']
    telemetry: true
```

**Trace ids for everyone.** `ExecutionContextStore` answers `trace()` from the provider. The logger reads it when it builds a record (section 9), and any component that is given `$context` can read it too.

**When the engine runs** (FW-017):

1. `Runtime.start` validates the script. A script with errors starts nothing, telemetry included.
2. It starts the provider, with the service's name and version, from the `name` and `version` of the script's root block if it has them, its distribution's name and version, and its worker. The provider receives the system log, to which it writes one record when it starts: which signals it exports, and where.
3. It builds the script, then starts the listeners.
4. `Runtime.close` stops the listeners, closes the connectors, and flushes the other shared services, the logger among them, then flushes the provider, last (section 3.13). A start that fails flushes it too.

`validate`, `test` and `bundle` never start it, nor does `tessere distro`. The primary of a service on several workers starts it for its own records, without building anything (section 3.8).

**Services in TypeScript.** `Tessere` of `@tessere/framework` takes a provider, `Tessere.create({ components, telemetry })`, gives each component its handle with `telemetryOf(type, id)`, as it gives its emitter with `events(type, id)`, and starts and flushes the provider as `tessere run` does (FW-013 to FW-015). With the engine in library mode (section 6), the spans go to whatever SDK the application has set up itself.

## 6. The engine

`@tessere/telemetry-otel` exports `OpenTelemetry`, which implements `ITelemetryProvider` on the OpenTelemetry SDK. It is named after the components that integrate a kind of system, as `sink-otel` is: `telemetry-<type>`.

**The switch.** Its first argument is the switch: `true` or `false`, in any case, as `LOG_LEVEL` is read, from `TESSERE_TELEMETRY` in the Standard Distribution. Unset, it is off. Any other value fails the start with an error that names the variable. `OTEL_SDK_DISABLED=true` turns it off whatever the switch says, as OpenTelemetry asks of an SDK. While it is off, `start` does nothing, every handle records nothing, and the SDK's packages are never imported: the engine imports them in `start`, and only when it is on. A distribution can wire the switch as it likes, such as always on, with `args: ['true']`.

**Configuration** is OpenTelemetry's own, through the standard variables (OBS-005). It honors these:

| Variable                                                                                                             | What it sets                                                                                                             | By default                                          |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `OTEL_SERVICE_NAME`                                                                                                  | `service.name`                                                                                                           | The `name` of the script's root block               |
| `OTEL_RESOURCE_ATTRIBUTES`                                                                                           | More attributes of the resource, such as `deployment.environment.name=production`                                        | None                                                |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, and for one signal `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `…_METRICS_…` and `…_LOGS_…` | Where to send                                                                                                            | `http://localhost:4318`                             |
| `OTEL_EXPORTER_OTLP_PROTOCOL`                                                                                        | `http/protobuf` or `http/json`                                                                                           | `http/protobuf`                                     |
| `OTEL_EXPORTER_OTLP_HEADERS`                                                                                         | Headers for each export, such as a backend's key                                                                         | None                                                |
| `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`                                                | `otlp`, `console` or `none`, for each signal                                                                             | `otlp`                                              |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG`                                                                     | Which traces are recorded, such as `parentbased_traceidratio` with `0.1` for one in ten                                  | `parentbased_always_on`                             |
| `OTEL_PROPAGATORS`                                                                                                   | `tracecontext`, `baggage`                                                                                                | `tracecontext`, unlike OpenTelemetry (section 3.11) |
| `OTEL_METRIC_EXPORT_INTERVAL`                                                                                        | Milliseconds between exports of metrics                                                                                  | `60000`                                             |
| `OTEL_BSP_*`, `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT`, `OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT`                                 | Batching and limits                                                                                                      | The SDK's                                           |
| `OTEL_SEMCONV_STABILITY_OPT_IN`                                                                                      | A newer version of a convention still in development (section 3.10), which the components read, once one of them has two | None                                                |
| `OTEL_SDK_DISABLED`                                                                                                  | Off, whatever the switch says                                                                                            | `false`                                             |

gRPC is left out at first: its exporter would bring `@grpc/grpc-js` into every image (section 15). OpenTelemetry's variables measure time in milliseconds already, as NFR-014 does.

**The resource**, which every span, metric and record it exports carries:

| Attribute                                           | Value                                                                                                       |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `service.name`                                      | `OTEL_SERVICE_NAME`, else the `name` of the script's root block                                             |
| `service.version`                                   | The `version` of the script's root block, if it gives one                                                   |
| `service.instance.id`                               | A UUID made when the process starts: each worker, and the primary, has its own (section 3.8)                |
| `telemetry.distro.name`, `telemetry.distro.version` | The distribution's name and version (DIST-004), such as `@tessere/tessere`                                  |
| `tessere.worker`                                    | The worker's number, on a service with several workers                                                      |
| Host, process and container                         | From the SDK's detectors. The container's needs another of OpenTelemetry's packages, and isn't detected yet |

**Globals.** In a distribution, it registers its tracer, meter and logger providers, its context manager and its propagator globally, so that libraries that trace themselves join its traces (section 3.6). In library mode, with `register: false` among its options, it registers nothing and starts no SDK of its own: it records through whatever the application has registered, as a library should.

**Failures.** The engine reports a failed export on stderr, no more than once for each kind within an interval, never to the system log (section 3.5). A failure of telemetry never fails, slows or changes an execution, as a failing sink doesn't (LOG-010).

**Flushing.** `flush` exports what it still holds and shuts the SDK down, within the time the runtime gives it, which RT-007's grace period will bound. Until it does, the exporters' own timeout bounds it: with a collector that can't be reached, they try again for up to `OTEL_EXPORTER_OTLP_TIMEOUT`, 10 seconds by default, and the process waits for them before it exits.

## 7. Spans

**Rules for every span:**

- **Names** have few distinct values: the protocol convention's name where one exists, such as `GET /orders/{orderId}`, and otherwise what is done and the id the script gives, such as `step stock`. Never a value from a request. [The proposal for traces that mirror the script](traces-mirror-script.md#3-the-rule) replaces this rule: a span is named for its block as the script writes it, such as `Route(order)`.
- **Status.** A span whose work failed is failed, with `error.type`, the code of the error (CORE-004), or `_OTHER` for an error without one, and the error's message as the component's events give it. As the HTTP conventions say, a server span is failed for a 5xx response and not for a 4xx, which is the caller's fault, while a client span is failed for both.
- **Listeners** start the span of an event inside the event's execution, so that it can name the session, with the time the event arrived as its start.
- **Skipped work makes no span**: a step whose condition doesn't hold, or a scheduled run that is skipped because the last one is still going. Under [the proposal for traces that mirror the script](traces-mirror-script.md#3-the-rule), a step whose condition doesn't hold has a span, which ends at once; a skipped scheduled run still has none.

The names in the tables of listeners, workflows and agents, and connectors below are replaced by those of [the proposal for traces that mirror the script](traces-mirror-script.md#510-names-kinds-and-attributes). Their kinds and attributes stay, but an agent's `execute_tool` span becomes the span of the tool it calls, and a database attempt's span starts with the attempt, before it has a connection.

**Listeners:**

| Type                                             | Span                                                                                                                                                                       | Kind     | Parent                                                      | Attributes, beside `tessere.component.*`                                                                                                                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HttpListener`, and `OpenApiListener` through it | One for each request, from its arrival (`HttpListener.ts:427`) until its response ends, a stream's included (`:489`), named `{method} {route}`, or `{method}` for no route | server   | The request's `traceparent` and `tracestate` headers        | `http.request.method`, `http.route`, `url.path`, `url.scheme`, `http.response.status_code`, `server.port`, `tessere.session.id`, `tessere.route.id`, `tessere.handler.id`, and for OpenAPI `tessere.operation.id` |
| `McpListener`                                    | One for each MCP request, named `{method} {tool}`, such as `tools/call find-order`                                                                                         | server   | `traceparent` in the request's `_meta`, else in its headers | `mcp.method.name`, `gen_ai.tool.name`, `tessere.session.id`                                                                                                                                                       |
| `ScheduleListener`                               | One for each run, named `schedule {id}`                                                                                                                                    | internal | None: each run starts a trace                               | `tessere.schedule.id`, `tessere.session.id`, `tessere.outcome`                                                                                                                                                    |
| `FilesystemListener`                             | One for each change it handles, named `watch {id}`                                                                                                                         | internal | None: each run starts a trace                               | `tessere.watcher.id`, the kind of change, `tessere.session.id`, `tessere.outcome`                                                                                                                                 |

**Workflows and agents:**

| Type                                               | Span                                                   | Kind     | Attributes, beside `tessere.component.*`                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Workflow`                                         | One for each run, named `workflow {id}`                | internal | `tessere.workflow.id`, `tessere.session.id`, `tessere.outcome`, `code.file.path`, `code.line.number`                                                           |
| Every step type, through `StepRunner.runStep`      | One for each step that runs, named `step {id}`         | internal | `tessere.step.id`, `tessere.step.type`, `code.file.path`, `code.line.number`; `tessere.step.halted` for one that ends the workflow                             |
| `Agent`                                            | One for each run, named `invoke_agent {id}`            | internal | `gen_ai.operation.name` (`invoke_agent`), `gen_ai.agent.name`, the number of turns, `tessere.outcome`, cancelled or timed out included                         |
| `Agent`, for each tool call                        | One for each tool it runs, named `execute_tool {tool}` | internal | `gen_ai.operation.name` (`execute_tool`), `gen_ai.tool.name`, `gen_ai.tool.call.id`                                                                            |
| Every model type, through `AbstractModel.generate` | One for each call, named `chat {model}`                | client   | `gen_ai.operation.name` (`chat`), `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, the tokens read and written, the reasons it stopped |

A workflow that a step runs, a tool's workflow and a prompt step's model call all nest beneath the span of the step or tool that runs them, so that an agent's whole tree is one trace, as [the agents proposal](ai-agents.md) intends. The telemetry of agents and models follows conventions still in development, so it is experimental (section 3.10). It never holds what was said: prompts, answers, tool arguments and tool results stay out, and the `message.generated` event, at `trace`, remains the only place that has what a model said.

A step's span names where the step is written once the step types and `Workflow` ask for `$source` (section 12).

**Connectors:**

| Type                                               | Span                                                                                                                                                  | Kind     | Attributes, beside `tessere.component.*`                                                                                                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HttpConnector`, and `OpenApiConnector` through it | One for each attempt, as the HTTP conventions ask, named `{method}`, or `{method} {path}` for an operation of a document, such as `GET /stock/{item}` | client   | `http.request.method`, `url.full` without its query string, `server.address`, `server.port`, `http.response.status_code`, `http.request.resend_count` for a retry, `tessere.operation.id` |
| `McpConnector`                                     | One for each call or listing, named `tools/call {tool}` or `tools/list`                                                                               | client   | `mcp.method.name`, `gen_ai.tool.name`, `server.address`                                                                                                                                   |
| `PostgresConnector`, `MysqlConnector`              | One for each operation, from when it has a connection, named as the database conventions say, such as `SELECT orders`                                 | client   | `db.system.name`, `db.namespace`, `db.operation.name`, `db.query.text`, `db.response.status_code` (the SQLSTATE or error number), `server.address`, `server.port`, `tessere.query.id`     |
| `MongodbConnector`                                 | One for each operation, named `{operation} {collection}`, such as `find orders`                                                                       | client   | `db.system.name` (`mongodb`), `db.namespace`, `db.collection.name`, `db.operation.name`, `db.response.status_code` (the server's code), `tessere.query.id`                                |
| `FilesystemConnector`                              | One for each operation, named `fs {operation}`                                                                                                        | internal | The operation; never what a file holds                                                                                                                                                    |

`db.query.text` is safe here because a SQL connector's statements are fixed when the script is written, and their values are always sent apart from them ([the PostgreSQL proposal](postgres.md)). A MongoDB connector records the operation and the collection, never a filter or a document.

**Tessere's attributes.** Every name is in the `tessere.` namespace, as OpenTelemetry asks of names that aren't its own. Core's SPEC keeps the list:

| Attribute                                   | On                                                      | Value                                                                                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessere.component.type`                    | Every span                                              | The type, such as `HttpConnector`                                                                                                                                                                                                           |
| `tessere.component.id`                      | Every span of an instance with an id                    | Its id, such as `warehouse`                                                                                                                                                                                                                 |
| `tessere.session.id`                        | The span of a listener's event, and of a workflow's run | The session's id, the execution id of OBS-002                                                                                                                                                                                               |
| `tessere.session.<name>`                    | The span of a listener's event, and of an app's command | A session's value that the listener's or the command's `traced` names (LSN-011) Amended: every span of an execution, and every session value (OBS-017), see [trace-detail](trace-detail.md#124-the-session-on-every-span-and-every-record). |
| `tessere.workflow.id`                       | A workflow's span                                       | The workflow's id                                                                                                                                                                                                                           |
| `tessere.step.id`, `tessere.step.type`      | A step's span                                           | The step's id and type                                                                                                                                                                                                                      |
| `tessere.step.halted`                       | A step's span                                           | `true` for a step that ended the workflow                                                                                                                                                                                                   |
| `tessere.route.id`, `tessere.handler.id`    | An HTTP listener's span                                 | The ids of the route and the handler that answered, for those that have one                                                                                                                                                                 |
| `tessere.operation.id`                      | The spans of the OpenAPI listener and connector         | The operation's operationId                                                                                                                                                                                                                 |
| `tessere.query.id`                          | A database connector's span                             | The id of a query the connector declares, for one that is named                                                                                                                                                                             |
| `tessere.schedule.id`, `tessere.watcher.id` | The span of a scheduled run, or of a change of a file   | The schedule's or the watcher's id                                                                                                                                                                                                          |
| `tessere.outcome`                           | The span of a run                                       | How it ended, as its events say: `completed`, `failed`, `rejected`, `cancelled`                                                                                                                                                             |
| `tessere.agent.turns`                       | An agent's span                                         | How many turns its run took                                                                                                                                                                                                                 |
| `tessere.file.event`                        | The span of a change of a file                          | `created`, `changed` or `deleted`                                                                                                                                                                                                           |
| `tessere.file.operation`                    | A filesystem connector's span                           | Its operation, such as `read`                                                                                                                                                                                                               |
| `tessere.reason`                            | `tessere.schedule.runs.skipped`                         | `overlap` or `missed`                                                                                                                                                                                                                       |
| `tessere.worker`                            | The resource                                            | The worker's number                                                                                                                                                                                                                         |

[The proposal for traces that mirror the script](traces-mirror-script.md#55-kafka-and-amqp) adds a `tessere.outcome`, `skipped`, for a Kafka or AMQP message that no route takes, which it gives a span.

`code.file.path` and `code.line.number`, OpenTelemetry's own, give the file and line of the definition in the script, from the service model (DSL-014), the file as the script names it: the path the command was given, and those of its imports.

**Propagation**, in and out:

| Protocol                                           | A listener reads                                                               | A connector writes                                                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP, OpenAPI                                      | `traceparent` and `tracestate`, and `baggage` when `OTEL_PROPAGATORS` names it | The same headers, for each attempt                                                                                                                              |
| MCP                                                | `_meta.traceparent` and `_meta.tracestate` (SEP-414), else the HTTP headers    | The `_meta` of each request (section 3.7)                                                                                                                       |
| Schedules, files                                   | Nothing: each run starts a trace                                               |                                                                                                                                                                 |
| PostgreSQL, MySQL, MongoDB                         |                                                                                | Nothing. A comment with the trace context in each statement, as sqlcommenter writes one, would change the statement's text and with it what the database caches |
| Models                                             |                                                                                | Nothing: a provider's API doesn't join a caller's trace, and the Anthropic SDK propagates only while its own tracing is on                                      |
| Kafka, AMQP, gRPC and GraphQL, once they are built | The message's headers, or the call's metadata                                  | The same                                                                                                                                                        |

## 8. Metrics

Each component records its metrics itself (section 3.14), with the conventions' names where they exist. Durations are given in milliseconds, and exported in seconds (section 3.4). A count of executions, calls or requests is the count of the duration's histogram, which every backend shows, so there is no counter beside it. An error is a value of `error.type`, as the conventions have it, not a metric of its own.

| Metric                                                                | Instrument, unit                             | Recorded by                                  | Attributes                                                                                                                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http.server.request.duration`                                        | Histogram, s                                 | `HttpListener`                               | `http.request.method`, `http.route`, `http.response.status_code`, `url.scheme`, `error.type`, `tessere.component.id`                                                                                    |
| `http.server.active_requests`                                         | Up-down counter, `{request}`, in development | `HttpListener`                               | `http.request.method`, `url.scheme`                                                                                                                                                                     |
| `http.client.request.duration`                                        | Histogram, s                                 | `HttpConnector`                              | `http.request.method`, `server.address`, `server.port`, `http.response.status_code`, `error.type`, `tessere.component.id`                                                                               |
| `db.client.operation.duration`                                        | Histogram, s                                 | The PostgreSQL, MySQL and MongoDB connectors | `db.system.name`, `db.namespace`, `db.operation.name`, `db.collection.name`, `error.type`, `tessere.query.id`, `tessere.component.id`                                                                   |
| `db.client.connection.count`, `db.client.connection.pending_requests` | Observed up-down counters, in development    | The PostgreSQL connector's pool              | `db.client.connection.pool.name`, the connector's id; for the count, `db.client.connection.state`, `idle` or `used`                                                                                     |
| `db.client.connection.wait_time`                                      | Histogram, s, in development                 | The PostgreSQL and MySQL connectors' pools   | `db.client.connection.pool.name`                                                                                                                                                                        |
| `gen_ai.client.operation.duration`, `gen_ai.client.token.usage`       | Histograms, s and `{token}`, in development  | Every model type                             | `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `error.type`; `gen_ai.token.type` for tokens                                                          |
| `mcp.server.operation.duration`, `mcp.client.operation.duration`      | Histograms, s, in development                | `McpListener`, `McpConnector`                | `mcp.method.name`, `gen_ai.tool.name`, `error.type`                                                                                                                                                     |
| `tessere.workflow.duration`                                           | Histogram, s                                 | `Workflow`                                   | `tessere.workflow.id`, `tessere.outcome`, `error.type`                                                                                                                                                  |
| `tessere.agent.duration`                                              | Histogram, s                                 | `Agent`                                      | `gen_ai.agent.name`, `tessere.outcome`                                                                                                                                                                  |
| `tessere.listener.run.duration`                                       | Histogram, s                                 | `ScheduleListener`, `FilesystemListener`     | `tessere.component.id`, `tessere.schedule.id` or `tessere.watcher.id`, `tessere.outcome`                                                                                                                |
| `tessere.schedule.runs.skipped`                                       | Counter, `{run}`                             | `ScheduleListener`                           | `tessere.schedule.id`; the reason: `overlap`, for a run skipped while the last is still going, or `missed`, for a time that passed while the process couldn't run, such as while its host was suspended |

A database operation is measured from when it has a connection. The time it waited for one is `db.client.connection.wait_time`, so that a pool that is too small shows as waiting, and not as a slow database. Today the wait is counted inside each attempt (`packages/components/connector-postgres/src/PostgresConnector.ts:567-576`).

**Cardinality.** A backend keeps one series for each combination of a metric's attribute values, so the values must be few. A metric's attributes hold only values from the script, such as the ids of workflows, connectors, routes and queries, and values of a protocol that has few, such as methods and status codes. They never hold a session's id or attributes, a path with its values, a model's input, or an error's message. Steps have no metrics of their own: their spans give their durations, and a metric for every step of every workflow is an open question (section 15).

## 9. Logs

**Trace ids in every record.** A record gains a field, `trace`, which the logger fills when it builds the record, from the execution context's `trace()`, as it fills `session` and `workflow` (LOG-006, in `contextFields`, `packages/components/logger/src/index.ts:97`). A record written while no span is current, such as one written at start-up, or while telemetry is off, has no `trace`.

```json
{
  "timestamp": "2026-11-29T09:30:12.418Z",
  "level": "INFO",
  "stream": "app",
  "message": "The request was answered",
  "event": {
    "name": "request.completed",
    "type": "HttpListener",
    "data": { "route": "get-order", "method": "GET", "statusCode": 200, "duration": 3.2 }
  },
  "component": "api",
  "session": { "id": "7f3c…" },
  "trace": { "id": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "00f067aa0ba902b7", "sampled": true }
}
```

A layout reads it as `log.trace`, which answers the point that [section 8 of the logger SPEC](../../packages/components/logger/SPEC.md#8-layouts) left open. In the style of the Elastic Common Schema, as [examples/extended](../../examples/extended/services.yaml) writes its layouts:

```yaml
layout:
  '@timestamp': '{{ log.timestamp }}'
  message: '{{ log.message }}'
  trace:
    id: '{{ log.trace?.id }}'
  span:
    id: '{{ log.trace?.spanId }}'
```

The ids change within a session, from one span to the next, which is what lets a backend show the records of each step beside its span. Adding the field changes the record that LOG-004 fixes, which is a breaking change of Core. Before 1.0 the minor version stands for the major one (VER-008), so the field costs a minor release now, and would cost a major one after 1.0.

**`sink-otel`** delivers records as OpenTelemetry log records (LOG-018), with its type `OpenTelemetrySink`. It is a sink like any other, of kind `sink`: a distribution names it among the system log's sinks, and a script among its `Logger` block's `Sinks`. It depends on `@tessere/telemetry-otel`, and takes its service, `@Telemetry`, for the resource and the exporter's settings, so a distribution that offers the sink wires the engine too. A record is mapped like this:

| OpenTelemetry's field          | From the record                                                                                                                                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timestamp                      | `timestamp`                                                                                                                                                                                                                                                                             |
| Severity                       | `level`: `TRACE` is 1, `DEBUG` 5, `INFO` 9, `WARN` 13, `ERROR` 17 and `FATAL` 21, with the level's name as its text                                                                                                                                                                     |
| Body                           | `message`                                                                                                                                                                                                                                                                               |
| Trace id, span id, trace flags | `trace`, so that the record is tied to the span of the code that wrote it, not of the code that delivers it (section 3.5)                                                                                                                                                               |
| Event name                     | The event's name, for an app record, and a system record's, once those have names (LOG-005)                                                                                                                                                                                             |
| Attributes                     | `tessere.log.stream`, `tessere.component.id`, `tessere.event.type`, `tessere.session.id`, `tessere.workflow.id`, `tessere.step.id`, `tessere.step.index`, and the event's data as `tessere.event.data`; beside them, the top-level fields of what the stream's layout gives (SOTEL-008) |

The sink takes OpenTelemetry's own fields from the record, not from its stream's layout, as LOG-033 allows a sink whose destination has a model of its own. Since [#539](https://github.com/TessereHQ/tessere/issues/539), it gives the fields of what the layout gives as attributes beside its own, so that a script, and for the system log the distribution, chooses what of a session leaves the process ([the sink's SPEC](../../packages/components/sink-otel/SPEC.md), SOTEL-008). Without a layout, a session's values other than its id are never exported. Amended by [the draft proposal for detail in traces](trace-detail.md#124-the-session-on-every-span-and-every-record): every exported record carries the session's id and values, as the spans of its run do, and a layout's field under one of their names is left out (SOTEL-001, SOTEL-008). It exports batches of its own, as OpenTelemetry's batch processor does and with its `OTEL_BLRP_*` variables, one export at a time, and settles `write` with the outcome of its next export (LOG-019). It keeps what an export failed to send, to send again after a wait that doubles with each failure, within a limit beyond which it drops the newest record of the lowest level, as LOG-011 and LOG-036 to LOG-038 ask of a sink that delivers over a network. `OTEL_LOGS_EXPORTER=none` turns it off.

## 10. Operating a service with telemetry

**Turning it on.** On the Standard Distribution, in the environment of `tessere run` or of the image:

```sh
TESSERE_TELEMETRY=true
OTEL_SERVICE_NAME=orders
OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
# One trace in ten, unless a caller's trace is sampled already.
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
```

The variables can be set in a `.env` file too, which the `tessere` command reads into the environment before anything else (`packages/distro/src/TessereCli.ts:456`). The Standard Distribution's `docker/tessere` passes `TESSERE_TELEMETRY` and every `OTEL_*` variable on to the container, as it does `LOG_LEVEL`.

**Trying it locally.** The User Guide will show one backend that runs on a laptop, such as Grafana's `grafana/otel-lgtm` image, which receives OTLP on port 4318 and shows traces, metrics and logs on port 3000. With `OTEL_TRACES_EXPORTER=console`, spans are written to stdout instead, among the log's lines.

**Sampling.** The head sampler decides when a trace starts whether it is recorded, which keeps the cost of a busy service down. To keep every trace that failed, whatever the rate, sample in the collector instead, after the traces end (tail sampling).

**Workers.** Each worker exports for itself, under its own instance id, and so does the primary, for its own records (section 3.8). Use OTLP: a pull exporter such as Prometheus's doesn't work on more than one worker.

**Shutting down.** The engine exports what it holds when the service stops, after the logger (section 3.13). Spans of executions still running when the process exits are lost, until the `Processor` tracks the executions in flight (FW-005).

**Overhead** (OBS-006):

| How the distribution has it         | What it costs                                                                                                   |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| No provider                         | A read of `enabled` where a component would record: components build nothing for telemetry that is off          |
| A provider, with the switch off     | The same: the SDK is never imported                                                                             |
| On, with a trace that isn't sampled | Spans that record nothing, whose ids still propagate. Components check `isRecording` before building attributes |
| On, with a trace that is sampled    | What OpenTelemetry costs: spans and their attributes, batched and exported in the background                    |

The first two rows are what OBS-006 is about. It is a rule rather than a number: components build nothing for telemetry that isn't `enabled`, which their tests check (section 15).

**Logs twice.** A platform that collects stdout, as most container platforms do, gets every record twice when `sink-otel` exports them too. Choose one: turn `sink-otel` off with `OTEL_LOGS_EXPORTER=none`, or have the platform leave the service's stdout alone.

## 11. Safety, privacy and testing

**Never in a span, a metric or the resource** (NFR-002):

- Secrets, and values marked secret in the service model (CORE-026).
- Bodies of requests and responses, headers, cookies, query strings and the values of a URL's query.
- The values of SQL parameters, rows, MongoDB filters and documents, and what a file holds.
- Workflow parameters and results, a step's output, and the values of `vars`.
- Prompts, answers, and the arguments and results of tools.
- A client's IP address.

Amended by [the draft proposal for detail in traces](trace-detail.md#3-the-rule): by default this list holds, but a span may also hold the values its block's `traced` names and the kinds of values the operator captures, masked and bounded, while `vars`, a client's address and credential headers stay off every span.

**What spans may hold** is what describes the work, never the data it handles: the ids of the script's definitions, the method, the route and the path, a status code, a URL without its query string, a SQL statement whose values are sent apart from it, a MongoDB operation and collection, a model's id and its token counts, and an error's code and message. That is the kind of field a component's events carry about the same work, without the data some of them carry at `debug`, such as a step's output. Each component's SPEC lists them, as it lists its events (OBS-010).

**Session attributes.** A script's session mapping gives the session what it takes from an event, such as a correlation id (EXC-004). They are for searching, as their id is, but they may be personal data, and their values are many. They never go on a metric. Answered by [#539](https://github.com/TessereHQ/tessere/issues/539): those that a listener's `traced` names, and only those, go on the span of its event, as `tessere.session.<name>` (LSN-011), and on a log record exported over OTLP only what the stream's layout gives (SOTEL-008). The spans of workflows and agents carry only the session's id. Amended by [the draft proposal for detail in traces](trace-detail.md#124-the-session-on-every-span-and-every-record): the session's values now go on every span of an execution, without the script naming them, and on every record the OTLP sink exports (OBS-017, SOTEL-001).

**Errors** are recorded as a span's status and `error.type`, with the message the component's events give. A stack trace goes to the system log, as it does today, and not into a trace.

**Incoming trace context and baggage** are a caller's claims: see section 3.11.

**Testing.** Tests follow NFR-017 to NFR-019:

- **The engine** is tested against a receiver of the test's own that speaks OTLP over HTTP, on a free port, so that the real SDK and exporters run: what each signal exports, the resource with its instance id, the switch and `OTEL_SDK_DISABLED`, the conversion to seconds, a flush at the end, and an export that fails.
- **The runtime** is tested with a provider of the test's own: the handle for each instance, the `telemetry` key and its errors, `start` called only by `Runtime.start` and after validation, and the flush last.
- **Components** check their telemetry with a recording `ITelemetry` that their tests share, which keeps the spans, their parents, attributes and outcomes, and the values recorded. Each test of a span is beside the test of the component's events for the same work.
- **End to end,** `packages/qa` runs a script whose HTTP listener runs a workflow that calls another service of the test's own, with an OTLP receiver in the test. It checks one trace from the request down, an incoming `traceparent` continued, an outgoing one written, and log records that carry the trace's ids.
- **Against a real collector,** `packages/qa/systems` sends a script's telemetry through an OpenTelemetry Collector, with `npm run test:systems collector` (NFR-024). It checks that the engine sends each encoding, and what only a collector shows: that it decodes what the engine and the sink export, as traces, metrics and log records, in each encoding.
- **`tessere test`** never starts the engine, as it never starts listeners: a script's tests check what a workflow does, not its telemetry.

## 12. Changes to existing packages

**`@tessere/core`**

- A new module, `Telemetry.ts`: the contract of section 4, and `NOOP_TELEMETRY`, with tests of the no-op.
- `IExecutionContext` gains `trace()`. Test stand-ins that implement it gain it too.
- `LogRecord` gains `trace`.

**`@tessere/manifest`**

- `construct.args` and the arguments of calls accept `$telemetry` (CORE-020), and a manifest's `services` accept `telemetry: true` (CORE-044).

**`@tessere/runtime`**

- `ServiceLocator` reads `telemetry` from a service definition and checks it, gives `$telemetry` to each instance that names it, with the name and version of its package, and flushes the provider after every other shared service.
- `ExecutionContextStore` answers `trace()` from the provider.
- `Runtime.start` starts the provider after validation and before the build, with the service's name and version from its root block, the distribution and the worker. `Runtime.close` flushes it last, and so does a start that fails. A method lets the primary start it for its own records.

**`@tessere/framework`**

- `Tessere.create` takes a provider, `telemetry(type, id)` gives a component its handle, and `start` and `stop` start and flush the provider.

**`@tessere/distro`**

- `tessere distro update` names a service that a package declares with `telemetry: true` under `telemetry`, unless another is named there.
- `tessere run`'s primary starts the provider for its own records.

**`@tessere/logger`**

- `contextFields` fills `trace` from the execution context, and layouts read it as `log.trace`.

**`@tessere/workflow`**

- `Workflow` names `$telemetry`, runs each run in a span, and records `tessere.workflow.duration`.
- `StepRunner.runStep` runs each step that runs in a span, once its condition holds, with its source location ([the proposal for traces that mirror the script](traces-mirror-script.md#58-workflows-and-steps) starts the span before the condition). For that, the step types and `Workflow` name `$source` in their manifests, and `IStep` gains a method that gives it.

**`@tessere/agent`, and the model packages**

- `Agent` runs each run and each tool call in a span, and records `tessere.agent.duration`.
- `AbstractModel.generate` runs each call in a span, and records the GenAI metrics. The model types name `$telemetry`.
- `AnthropicModel` gives its client `openTelemetry: false` (section 3.6). The OpenAI and Bedrock SDKs don't trace themselves, so their types need nothing more.

**The listeners**

- `HttpListener`: the server span of each request, from its arrival to the end of its response, renamed to its route once it is known; extracting the trace context; `http.server.request.duration` and `http.server.active_requests`. `OpenApiListener` adds `tessere.operation.id` through it.
- `McpListener`: a span for each MCP request, with the trace context from `_meta` or the headers; `mcp.server.operation.duration`.
- `ScheduleListener` and `FilesystemListener`: a span for each run that isn't skipped; `tessere.listener.run.duration`; and for schedules, `tessere.schedule.runs.skipped`, which counts the times missed, such as while the host was suspended, as well as the runs skipped. Today a missed time goes unreported (`packages/components/listener-schedule/src/ScheduleListener.ts:227-231`).

**The connectors**

- `HttpConnector`: a client span for each attempt, the trace context in its headers, `http.client.request.duration`. `OpenApiConnector` names the operation's path and operationId through it.
- `McpConnector`: a client span for each call and listing, the trace context in `_meta`, `mcp.client.operation.duration`.
- `PostgresConnector` and `MysqlConnector`: a client span for each operation, from when it has a connection ([the proposal for traces that mirror the script](traces-mirror-script.md#57-connectors) starts it with the attempt); the database metrics, with the pool's.
- `MongodbConnector`: a client span for each operation, and `db.client.operation.duration`.
- `FilesystemConnector`: a span for each operation.

**New packages**

- `@tessere/telemetry-otel`: the engine of section 6, with its manifest, `SPEC.md`, `README.md` and tests.
- `@tessere/sink-otel` (phase 3): the sink of section 9.

**`@tessere/tessere`, `@tessere/qa` and the examples**

- The Standard Distribution depends on `@tessere/telemetry-otel`, which `tessere distro update` wires, and `docker/tessere` passes `TESSERE_TELEMETRY` and the `OTEL_*` variables on.
- `packages/qa` gains the end-to-end test of section 11, with the engine among its dependencies (`./tessere distro update --dir packages/qa`).
- [examples/extended/services.yaml](../../examples/extended/services.yaml) wires the engine, and its layouts write `trace.id` and `span.id`.

**The SPECs and the docs**

- Each component that records telemetry gets a "Telemetry" section in its `SPEC.md`, with its spans, their attributes and its metrics, as it lists its events (OBS-010), and a table of them for operators in its `README.md`.
- The User Guide's section on running in production gains "Traces, metrics and logs with OpenTelemetry", and loses OpenTelemetry from what is planned. The Reference's table of the environment gains `TESSERE_TELEMETRY` and the `OTEL_*` variables. [Building a distribution](../distro.md) says how to wire the engine, and [Internals](../internals.md) how a component records its telemetry.

## 13. Alternatives considered

- **The OpenTelemetry API in every component**, OQ-13's third option. Libraries usually do this: they depend on `@opentelemetry/api`, which does nothing until an application registers an SDK.
  - For: no API of Tessere's own to keep, and all of OpenTelemetry's to use.
  - Against: it is what CORE-012 and CORE-013 rule out. Every component would repeat what the contract does once: the instance's identity on every span, Tessere's attributes, the conversion to seconds, the mapping of errors, and the rules of section 11. Its tests would need an SDK.
  - The contract is a thin layer over the same model, and the engine implements it with that API.
- **Base classes in Core**, OQ-13's second option, which would put a span around `do()` for every connector, for example.
  - Against: it ties every component to a hierarchy of classes. The spans that matter have the shape of a protocol, such as the route of a request or one attempt of a call, which only the component knows. And a listener owns how it handles an event, which a base class would have to know (CORE-019).
- **Telemetry built from events**: a subscriber that makes spans of the `started` and `completed` events, and metrics of their durations.
  - For: no component changes.
  - Against: a subscriber can't make a span current for the code that follows, so nothing would nest beneath it, and no connector could write its trace context. Not every operation has an event when it starts. And reading the durations would build the data of every event (section 3.14).
- **Instrumentation that patches modules**, from `@opentelemetry/auto-instrumentations-node` (section 3.1). It stays available to an operator who wants it, with the second spans it brings.
- **The SDK in the runtime**, where §1.5 and §4.1 of the specification put "telemetry exporters" today.
  - For: nothing to wire.
  - Against: every distribution, and every developer who uses the runtime as a library (FW-009), would carry the SDK. A distribution couldn't choose another engine, such as a vendor's. Logging moved out of the runtime for the same reasons (OBS-001).
- **The current span in Tessere's execution context**, under a `ScopeKey`, or a context manager for OpenTelemetry built on `ExecutionContextStore`.
  - For: one store of async context.
  - Against: an execution starts without the values set around it (EXC-003), and the libraries that trace themselves read OpenTelemetry's context anyway (section 3.2).
- **The session's id as the trace id.**
  - For: one id to search for.
  - Against: the runtime makes the session's id (EXC-001), and it exists while telemetry is off. A trace may come from a caller, and one trace can hold the sessions of several services. Both ids are kept instead: the session's on the spans, and the trace's in the records.
- **Component events as span events**, which OpenTelemetry is deprecating (section 3.9).

## 14. Phases

| Phase                          | Contents                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The path of a request       | Core's contract and its no-op; `$telemetry`, the `telemetry` key and when the engine runs, in the runtime; `trace()`, and `trace` in records and layouts; `@tessere/telemetry-otel`, with traces and metrics over OTLP; the spans and metrics of the HTTP listener, the workflow and its steps, and the HTTP connector, which the OpenAPI listener and connector inherit; the Standard Distribution; the end-to-end test; the docs |
| 2. Every component that exists | The MCP listener and connector; the schedule and filesystem listeners; the PostgreSQL, MySQL, MongoDB and filesystem connectors, with their pools' metrics; agents and models, experimental; the primary's records; `@tessere/framework`                                                                                                                                                                                           |
| 3. Logs over OTLP              | `@tessere/sink-otel`, among the Standard Distribution's sinks for the system log if section 15 says so, and for a script's `Logger`                                                                                                                                                                                                                                                                                                |
| Later                          | The questions of section 15; Node.js's own metrics, such as the delay of the event loop; links for durable workflows, with durability; the listeners and connectors that are still scaffolds, such as Kafka's, as they are built                                                                                                                                                                                                   |

Phase 1 is useful on its own: with trace ids in the records, the logs that a platform already collects from stdout lead to the traces.

## 15. Open questions

- **The switch.** `TESSERE_TELEMETRY`, `true` or `false`, off by default, as OBS-005 asks. The alternatives are telemetry that is on whenever an OTLP endpoint is set, or on as soon as a distribution wires the engine, with `OTEL_SDK_DISABLED` to turn it off, which is how OpenTelemetry's SDKs behave.
- **Baggage.** Tessere's default leaves baggage out of the propagators, unlike OpenTelemetry's (section 3.11). Is the safer default worth surprising an operator who expects OpenTelemetry's?
- **Trust in an incoming trace.** Should a listener on a public port be able to start a trace of its own, linked to the caller's, and should that be the script's choice for each listener, an EA's, or the operator's for the service?
- **Session attributes on spans.** Should they go on the span of a listener's event (section 11), and if so, all of them, or those a script names? Answered by [#539](https://github.com/TessereHQ/tessere/issues/539): those a script names, in the listener's `traced`, go on the span of its event (LSN-011), and a log record exported over OTLP carries what its stream's layout gives (SOTEL-008). Amended by [the draft proposal for detail in traces](trace-detail.md#124-the-session-on-every-span-and-every-record): the session's values now go on every span of an execution, without the script naming them, and on every record the OTLP sink exports (OBS-017, SOTEL-001).
- **Spans and metrics of steps.** Every step that runs has a span (OBS-003), so a workflow of many small steps makes many spans. Should a workflow or a step be able to turn its spans off, as `logLevel` turns its logging up (LOG-014)? Should steps have a metric of their duration?
- **Spans of providers' SDKs.** Should the Anthropic SDK's own span be kept, beneath the model component's, which would then not be a client span, rather than turned off (section 3.6)? It knows more about the HTTP exchange, such as retries, but no other provider's SDK has one yet.
- **Logs over OTLP by default.** Should the Standard Distribution give the system log to `sink-otel` while telemetry is on? A platform that collects stdout would then get every record twice (section 10).
- **The trace id for a client.** Should a listener's expressions be able to read the trace id, so that an error response can tell a user which trace to quote, or should the HTTP listener send it in a header, such as the `traceresponse` that W3C Trace Context's next level drafts? A workflow never reads it (WF-009).
- **Propagation while off.** With telemetry off, should listeners still pass an incoming trace context on, so that the records carry the caller's trace id and the calls the service makes stay in the caller's trace?
- **Which packages of the SDK.** OpenTelemetry's `NodeSDK` reads every `OTEL_*` variable itself, but brings every exporter with it, gRPC's included. The separate packages keep the image small, but leave the engine to read some variables itself. Which, and is gRPC worth its weight? The engine is built on the separate packages, of version 3, which no longer read the sampler's, the batching's or the limits' variables, so the engine reads those itself ([its SPEC, section 4](../../packages/components/telemetry-otel/SPEC.md#4-configuration)), without gRPC.
- **Pull exporters.** Is scraping by Prometheus needed? On more than one worker, it needs the primary to serve the metrics of every worker.
- **What "no significant overhead" means** (OBS-006). Answered: a rule rather than a number. While a component's handle isn't `enabled`, it starts no span, records nothing and builds nothing for them, which its tests check with a `RecordingTelemetry` that is off ([the components SPEC](../../packages/components/SPEC.md#telemetry)). A benchmark that CI runs was considered and left out: a service's speed depends on what its script does, and a shared runner's noise is larger than the overhead it would measure.

## 16. Accepting the proposal

If the proposal is accepted:

- **Section 1.5 of the specification**, Observability: the three layers of section 1. The engine is a component that a distribution wires in, rather than part of the runtime; for an end user, it is still a switch.
- **Sections 2.1 and 2.2** name the telemetry contract among Core's shared abstractions, and gain **CORE-046** (MUST): Core defines the telemetry contracts of section 4, which MUST NOT depend on OpenTelemetry or on any component.
- **Section 3.1**: OBS-003 and OBS-004 name what each kind of component records, after sections 7 and 8. New requirements: **OBS-007** (MUST), what never goes into a span, a metric or the resource (section 11), amended by [the draft proposal for detail in traces](trace-detail.md#9-what-changes-in-the-specification) to what a span holds by default, beside the values a script names and an operator captures (its OBS-012 to OBS-016); **OBS-008** (MUST), the names of spans, attributes and metrics are part of a component's public interface, as the names of its events are (LOG-023), and telemetry that follows conventions still in development is marked experimental; **OBS-009** (MUST), a metric's attributes hold only values from the script and values of a protocol that has few, never a session's; **OBS-010** (MUST), each component's SPEC lists its spans, their attributes and its metrics.
- **Section 3.4**: LSN-007 says that the trace context a listener reads into a span is not a value of the session (section 3.11).
- **Sections 4.1 and 4.7**: the runtime gives components their handles and starts and flushes the engine, but holds no SDK. OBS-005 names `TESSERE_TELEMETRY`, `OTEL_SDK_DISABLED` and the variables of section 6, with W3C Trace Context alone as the default propagator.
- **Section 4.3** gains **FW-016** (MUST): the runtime gives each instance that names `$telemetry` a handle bound to its type, its id and its package, and the no-op in a distribution without a provider.
- **Section 4.4** gains **FW-017** (MUST): the provider starts only when a service starts, after its script is validated and before it is built, and is flushed after every other shared service.
- **Section 5.5** gains **RT-019** (MUST): each process of a service exports under a `service.instance.id` of its own, and the primary of a service on several workers exports its own records.
- **Appendix B**'s table gains the engine and the runtime's part, and the record's `trace`, and its "Open" line is resolved.
- **OQ-13** is resolved for telemetry: an abstraction in Core; the current span in OpenTelemetry's context; a record's trace and span ids from the execution context.
- **The roadmap**: P4's OpenTelemetry becomes the phases of section 14.
- **The glossary** gains **Trace**, **Span** and **Telemetry provider**.
- **[The Core SPEC](../../packages/system/core/SPEC.md)**: section 6 specifies the contract (CORE-046), CORE-042 gains `trace()`, and section 8 gains **CORE-047** (MUST): a service definition MAY name its telemetry provider under `telemetry`, which MUST implement `ITelemetryProvider`, and a definition that names one that doesn't exist, or doesn't implement it, MUST be an error when it is loaded.
- **[The manifest SPEC](../../packages/system/manifest/SPEC.md)**: CORE-020 gains `$telemetry`, and CORE-044 gains `telemetry: true`.
- **[The components SPEC](../../packages/components/SPEC.md#naming)**: the table of names gains `telemetry-<type>`.
- **[The logger SPEC](../../packages/components/logger/SPEC.md)**: LOG-003 and the record of section 2 gain `trace`, and **LOG-034** (MUST) says that the logger takes it from the execution context when it builds the record. Section 8 lists `log.trace`. LOG-018 says how `sink-otel` maps a record, and that it exports the batches it is given (LOG-019).
- **[The distro SPEC](../../packages/distro/SPEC.md)**: `update` names a service with `telemetry: true` under `telemetry`, and `tessere run`'s primary starts the provider for its records.
- **[The framework SPEC](../../packages/framework/SPEC.md)**: FW-013 gains the telemetry handle, and FW-015 starting and flushing the provider.
- **New SPECs** for `@tessere/telemetry-otel` and `@tessere/sink-otel`.
- **Open questions:** the questions of section 15 become open questions of the specification.
