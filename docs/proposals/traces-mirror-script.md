# Proposal: Traces that mirror the script

Status: accepted and implemented, 2026-12-21, in its one phase ([#560](https://github.com/TessereHQ/tessere/issues/560)). The specification now holds its requirements: OBS-011 in [`SPEC.md`](../../SPEC.md), CORE-054 in the [core SPEC](../../packages/system/core/SPEC.md), and the Telemetry sections of the components' SPECs and of [`packages/components/SPEC.md`](../../packages/components/SPEC.md#telemetry). Where the implementation differs from this text, the specification is authoritative. Building it changed the draft in a few places, each noted where this text makes the statement.

This proposal changes how Tessere's components name and nest their spans: one span for each block of the script that acts, named as the script writes it, nested as the blocks nest. It builds on [the draft proposal for OpenTelemetry](opentelemetry.md), whose span names it replaces, and whose kinds and attributes it keeps. That proposal is still a draft, and is amended to point here, as pull request #360 amended a draft. Span names are part of a component's public interface (OBS-008, which that proposal reserves), so the change is breaking for every component that records spans.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 8 says what would change if the proposal is accepted. Claims about the code name the file and line they were checked against, on 2026-12-21; claims about OpenTelemetry and its backends link to their sources.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [The rule](#3-the-rule)
4. [Who names a span](#4-who-names-a-span)
5. [The spans of each component](#5-the-spans-of-each-component)
6. [Awkward cases](#6-awkward-cases)
7. [What it costs](#7-what-it-costs)
8. [What changes](#8-what-changes)
9. [Phases](#9-phases)
10. [Open questions](#10-open-questions)

## 1. Summary

Tessere is a configuration language that uses indentation for structure. A trace is a tree too, but today the two trees don't match. Spans are named after OpenTelemetry's conventions for their protocol, and only a workflow's steps are named for the blocks that run them. In a trace of [`examples/hello-telemetry`](../../examples/hello-telemetry/index.tess), below `step ask`, there is a span named `GET`, the HTTP connector's call, and beneath it `GET /orders/{id}`, the HTTP listener's request. Neither name says which block of the script made it. Only the attributes do, `tessere.component.type` and `tessere.component.id` (`packages/components/telemetry-otel/src/OpenTelemetry.ts:539-540`).

The aim, in the words of the request: "It would make sense if that same structure is represented in traces with matching spans because the .tess source and the traces are literally mirroring one another. This greatly reduces mental overhead when trying to match trace spans to the actual .tess source."

A run of the example that is answered with 200, today, 11 spans:

```text
schedule clock                  internal
└─ workflow customer
   ├─ step n
   ├─ step id
   ├─ step ask
   │  └─ GET                   client
   │     └─ GET /orders/{id}   server
   │        └─ workflow order
   │           ├─ step order
   │           └─ step result
   └─ step answered
```

The same run under this proposal, 20 spans:

```text
ScheduleListener(jobs)                       internal ◀ a session starts
└─ Schedule(clock)
   └─ Workflow(@customer)
      ├─ DataStep(n)
      ├─ DataStep(id)
      ├─ ConnectorStep(ask)
      │  └─ HttpConnector(@shop)             client   http.request.method = GET
      │     ┆  the network: the traceparent header
      │     └─ HttpListener(api)             server   http.route = /orders/{id}
      │        ┆                                      ◀ the call enters a service, and a session starts
      │        └─ Route(order)
      │           └─ Handler
      │              ├─ Validator                     tessere.validator.passed = true
      │              ├─ Workflow(@order)
      │              │  ├─ DataStep(order)
      │              │  ├─ HaltStep(unknown)          tessere.condition = false
      │              │  ├─ ConnectorStep(stock)       tessere.condition = false
      │              │  └─ DataStep(result)
      │              ├─ Responder(unknown)            tessere.condition = false
      │              └─ Responder(found)
      ├─ LogStep(answered)
      └─ LogStep(refused)                             tessere.condition = false
```

Two places in it are where new work begins, and the trace's data marks both; how a trace view draws them is the view's own, since OpenTelemetry knows no sessions.

- **A listener's span is where a session starts:** here `ScheduleListener(jobs)`, a root span, and `HttpListener(api)`. Each carries its own session's `tessere.session.id` (`packages/system/core/src/Telemetry.ts:276`, LSN-011), as the workflow's span does (`packages/components/workflow/src/index.ts:286`). The two sessions' ids differ; their `tessere.session.requestId` is the same, since the run sends it as the `x-request-id` header. Under this proposal, the name says it too: each `…Listener(…)` span starts a session.
- **A server or consumer span is where a call enters a service.** The client span sends the trace's context in the `traceparent` header, and the server span is its child, in the same trace. Which service a span comes from is its resource, `service.name` and `service.instance.id`, which a trace view shows on each row. The example calls its own API, from the same process, so both sides are "Hello, Telemetry", and only the kinds mark the hop; a call to another service shows that service's name below it.

It reads as the script does (`examples/hello-telemetry/index.tess:79-184`, shortened):

```text
HttpConnector(shop)
HttpListener(api)
  Routes
    Route(order)
      Handlers
        Handler
          Validators
            Validator
          Workflow(@order)
          Responders
            Responder(unknown)
            Responder(found)
ScheduleListener(jobs)
  Schedules
    Schedule(clock)
      Workflow(@customer)
```

- **A span for each block that acts**, nested as the blocks nest. Blocks that only hold others, such as `Routes`, `Handlers` and `Steps`, have none. Nor does `Service`: it is the resource, `service.name`, which a trace view shows in front of every row as "Hello, Telemetry".
- **Named as the script writes the block**, with core's `debugName`, as the debugger's frames already are. A block that the script reaches through a reference keeps its `@`: `HttpConnector(@shop)` for a step's `connector = @shop`.
- **Every block whose condition was tested has a span**, with the result as `tessere.condition`. A tested condition is part of the code's flow: the debugger already stops at such a step, "skipped: its condition is false" (`packages/components/workflow/src/Runner.ts:208`). Blocks after the one that answered were never tried, and have no span.
- **The protocol's spans keep their kinds and their conventions' attributes.** The server span stays the outermost span of the service's work, and the client span the innermost, directly before the wire. What the conventions' names carried, such as the route, stays in attributes that the conventions define.
- **The debugger follows.** Its call stack gains the `@` too, so that it reads as the trace does.
- **What it costs.** Views that list a service's operations from its server spans, such as Jaeger's Monitor tab by default, show one operation for each listener, where today they show one for each route. Traces grow: the example's go from 135 spans a minute to 235, about 75% more (section 7).
- **What users move.** Saved queries, sampling rules and alerts keyed on span names move to attributes that don't change, such as `http.route` (section 7.3).

## 2. Where things stand

- **Spans follow the conventions' names.** The rule is the OpenTelemetry proposal's: "the protocol convention's name where one exists, such as `GET /orders/{orderId}`, and otherwise what is done and the id the script gives, such as `step stock`" ([its section 7](opentelemetry.md#7-spans), `docs/proposals/opentelemetry.md:454`). Ten listeners and fourteen connectors start spans at 21 sites. The OpenAPI listener runs through an inner `HttpListener` (`packages/components/listener-openapi/src/OpenApiListener.ts:306`), and the OpenAPI and GraphQL connectors through an inner `HttpConnector` (`packages/components/connector-openapi/src/OpenApiConnector.ts:74`, `packages/components/connector-graphql/src/GraphqlConnector.ts:174`), each with its owner's id and handle. The only span renamed after it starts is the GraphQL listener's, for the client's operation (`packages/components/listener-graphql/src/GraphqlListener.ts:931`). Beside them, the workflow (`workflow/src/index.ts:283`, `Runner.ts:219`, `:306`), the agent (`packages/components/agent/src/Agent.ts:262`, `:606`), the models (`packages/components/agent/src/AbstractModel.ts:97`) and the app (`packages/components/app/src/App.ts:444`) start their own.
- **The component that made a span is in its attributes.** A handle adds `tessere.component.type` and `tessere.component.id` to every span it starts, and passes its name on unchanged (`OpenTelemetry.ts:529-541`, `:424`; TOTEL-010).
- **The debugger already mirrors the script.** `debugName(type, id)` gives `Route(greet)`, or `Handler` for a block without an id (`packages/system/core/src/Debugger.ts:221`), and names every frame ([core's SPEC](../../packages/system/core/SPEC.md#5-debugging), its `DebugFrame`, `packages/system/core/SPEC.md:136`): `Route(order)` (`packages/components/listener-http/src/HttpListener.ts:870`), `Workflow(order)` (`workflow/src/index.ts:271`), `Command(hello)` (`App.ts:457`), and a connector step's call, `HttpConnector(shop)` (`packages/components/workflow/src/Step/ConnectorStep/index.ts:43`). `debugName` has no `@` form.
- **A skipped step has no span** (`Runner.ts:211-216`, [the workflow SPEC](../../packages/components/workflow/SPEC.md#telemetry), `packages/components/workflow/SPEC.md:95`), though the debugger reports it.
- **Only workflows and steps say where they are written**, as `code.file.path` and `code.line.number` (`Runner.ts:47-52`). The line is one less than the script's: `SourceLocation.line` is zero-based (`packages/system/core/src/ServiceModel.ts:1`, `packages/system/dsl/src/Tokenizer.ts:230`), `sourceAttributes` copies it as it is, and every display adds 1 (`packages/system/dsl/src/Diagnostics.ts:65`, `packages/components/debugger-dap/src/DebugAdapter.ts:1065`). That is issue #556 (section 9).
- **Not every block knows where it is written.** A type gets its `$source` only if its manifest's `construct.args` names it. None of the ten listener types does, nor any connector type, model type, `Query` or `App`. Their inner blocks mostly do: routes, handlers, validators, responders, calls, schedules, watchers and tools.
- **Blocks are shared.** An alias, such as `Handler(@check)`, is the definition's own instance (`packages/runtime/src/Builder.ts:375-377`, DSL-106), and one instance serves every event at once.

## 3. The rule

Proposed for [section 3.1 of the specification](../../SPEC.md#31-what-a-component-is), after OBS-006, beside the OBS-007 to OBS-010 that the OpenTelemetry proposal reserves (OBS-011 is the first ID that nothing cites):

> - **OBS-011** (MUST) **Spans mirror the script.** A component's spans MUST follow the blocks of the script that act while an event is handled. A block acts when it is tried, checks, calls, answers or runs.
>   - Each block that acts MUST have a span. Its parent MUST be the span of the block that holds it, or, for a block the script reaches through a reference, of the block that reaches it; a connector's `Query` is the child of its connector's span. Blocks that don't act MUST NOT have one: the root block, which is the resource; blocks that only hold others, such as `Routes` or `Steps`; and blocks that are only read, or only filter what a run reports, such as `Session`, a command's arguments and options, `Stream`, `Event` and `Progress`.
>   - A call block, a block whose id is a reference (DSL-107), and the definition it runs or calls MUST be one span, named and typed as the definition, with its `@`: a handler's `Workflow(@order)` is the span of the run of `Workflow(order)`, and an agent's `Connector(@github)` the span of the call of `McpConnector(github)`, `McpConnector(@github)`.
>   - A span MUST be named for its block as the script writes it, as core's `debugName` gives it: `Route(order)`; `Handler` for a block without an id; `HttpConnector(@shop)` for a block the script reaches through a reference. A name MUST NOT hold a value of an event, or the index of an item.
>   - A span MUST carry `tessere.block.type`, `tessere.block.id` for a block with an id, and, for a block written in a script, `code.file.path` and `code.line.number`, where the block is defined.
>   - A block whose condition decides whether it runs, and is evaluated, MUST have a span, with the condition's result as `tessere.condition`. A span whose condition is false MUST end at once and MUST NOT fail. A block that is never tried, such as a responder after the one that answered, or a switch's case that doesn't run, MUST NOT have one.
>   - The span of an incoming event MUST be the outermost span of the service's work, the child of the trace the event carries, if it carries one. The span of a call to another system MUST be the innermost of the call, the one whose trace context goes on to that system. Both MUST keep the kind, and the attributes, that their protocol's conventions give them, including those the conventions' span name is made of. Every other span MUST be `internal`.
>   - A component MUST build a span's name only while telemetry is on (OBS-006), and SHOULD build it once for each block.
>   - A component MUST NOT offer a setting that leaves some of these spans out: sampling whole traces is the way to record less.

[Appendix B](../../SPEC.md#appendix-b-opentelemetry)'s table gains a row:

| Where          | What it provides                                                                                                                                                                              | Requirements |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| All components | Spans that mirror the script: one for each block that acts, or whose condition is tested, named as the script writes it and nested as the blocks nest, with the protocol's spans at the edges | OBS-011      |

Its Workflow row (`SPEC.md:1477`) becomes "A span per execution, and per step tried, with the result of its condition; execution counts, durations and outcomes".

**What acts**, block by block:

- **A span:** listeners; routes, and what is a route to its listener: `Schedule`, `Watcher`, GraphQL's `Query`, `Mutation` and `Field`, the app's `Command`; handlers; validators; responders, GraphQL's `Error` and the app's `Output`; workflows and agents, as one span with the call blocks that run them (section 4.2); steps, with the step of a case or of a for-each; the `Case` or `Default` that runs; connectors, a connector's `Query`, and models.
- **No span:** `Service` and `App`, the resource; `Config` and `Logger`, which act when the service starts; `Session`, which the runtime maps before the event's span starts; `Routes`, `Handlers`, `Steps`, `Cases`, GraphQL's `Type` and other blocks that only hold others; a command's arguments and options; `Stream`, `Event` and `Progress`, which filter what a run reports, once for each event it reports, which for a model's text can be thousands; a listener's built-in responses, and a route built in code, such as OpenAPI's for an operation without a `Route` (`OpenApiListener.ts:287`), which have no block.

**Attributes.** Every attribute that spans carry today stays, on the span that carries it today, but for an agent's tools, whose attributes move to the span of the tool (section 5.9): the listener's span keeps `tessere.route.id`, `tessere.handler.id` and the session's attributes, a step's span `tessere.step.id`. New ones:

| Attribute                            | On                                                  | Value                                                                                     |
| ------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `tessere.block.type`                 | Every span                                          | The block's type as the script writes it, such as `Route` or `HttpConnector`              |
| `tessere.block.id`                   | Every span of a block with an id                    | Its id, without `@`, such as `order`, `shop`, or `Order.customer` for a GraphQL field     |
| `code.file.path`, `code.line.number` | Every span of a block written in a script           | Where the block is defined: the file as the script names it, and the line, counted from 1 |
| `tessere.condition`                  | A block with a condition, when tried                | `true` or `false`, its condition's result                                                 |
| `tessere.validator.passed`           | A validator's span                                  | `true` or `false`: whether the request passed it                                          |
| `tessere.field.count`                | A GraphQL field's span                              | How many items of a list it resolved (section 6)                                          |
| `tessere.field.failed`               | A GraphQL field's span, when an item failed         | How many failed                                                                           |
| `tessere.tool.name`                  | The span of an agent's tool, when a prefix makes it | The tool's name as the model used it, with its connector's `prefix` (section 5.9)         |

`tessere.component.type` and `tessere.component.id` keep naming the instance that records the span (TOTEL-010): `Route(order)` carries `HttpListener` and `api`, and `Query(@order-by-id)` the connector that holds it.

**Outcomes.** An error is recorded on the span of the block where it occurred, as its status, `error.type` and message. It fails the spans it passes through as it is thrown, up to the component that handles it, which answers as its protocol says. In the example's 500, the refused call to the warehouse fails `HttpConnector(@warehouse)` and `ConnectorStep(stock)`, and passes through `Workflow(@order)` and `Handler`, which fail too; the HTTP listener handles it by answering 500 (`HttpListener.ts:1233-1241`), so `Route(order)` and `HttpListener(api)` fail by the 5xx rule. The span of a route mirrors its event's: for HTTP, a 5xx fails it and a 4xx doesn't, with the same `error.type`. A span whose condition is false never fails.

A run whose parameters are refused is a call that failed, as a function's whose arguments its signature refuses: its span, `Workflow(@order)`, fails with `WORKFLOW_INVALID_PARAMS`, and has no steps. That reverses "A run whose parameters are refused has no span" (`packages/components/workflow/SPEC.md:94`): today the span starts after the check (`workflow/src/index.ts:258`, `:283`). The caller's span fails or not as its protocol says: the HTTP listener answers 500 and fails, while the MCP listener doesn't, since the fault is its client's (`packages/components/listener-mcp/SPEC.md:51`). An agent whose parameters are refused is the same.

**Conventions.** Span names are a SHOULD in OpenTelemetry: the trace API asks for "the most general string" ([Span](https://opentelemetry.io/docs/specs/otel/trace/api/#span)), and HTTP span names "SHOULD be `{method} {target}`" ([HTTP spans](https://opentelemetry.io/docs/specs/semconv/http/http-spans/#name)). The kinds are a MUST, and so is `http.route` at a server span's creation, when the route is known ([HTTP server span](https://opentelemetry.io/docs/specs/semconv/http/http-spans/#http-server-span)). Both stay. A name of this proposal has one value for each block of the script, never a value of an event, which is the generality the API asks for.

## 4. Who names a span

### 4.1 The components, with Core's helper

Two ways were weighed:

|                                         | (a) Each component names its block spans, with a helper of Core's            | (b) Each block has a handle of its own, bound to its type and id as FW-016, which the OpenTelemetry proposal reserves, binds one to each instance |
| --------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core's contract                         | Unchanged, but for the `@` form of `debugName` and the helper                | `TelemetryComponent` (`packages/system/core/src/Telemetry.ts:141-148`) gains the block's source, and spans a way to start without a name          |
| Manifests                               | `$source` where it is missing: listeners, connectors, models, `Query`, `App` | `$telemetry` and `$source` on every type that acts                                                                                                |
| `tessere.component.*`                   | The instance that records, as TOTEL-010 says                                 | The block, unless a handle carries two identities                                                                                                 |
| Aliases and references                  | The component knows (section 4.2)                                            | An alias's instance is the definition's, so its handle can't tell                                                                                 |
| When a block is tried, and what it gave | The loop that tries it, which starts the span: the listener, the runner      | The same loop, so the block's handle doesn't decide it either                                                                                     |
| A route built in code                   | No block, so no span                                                         | No handle                                                                                                                                         |

**Recommended: (a).** The name depends on what only the component knows: which blocks it tries, in which order, whether it reached one through an alias, that an inner `HttpConnector` works for a `GraphqlConnector`. Handles per block would multiply what the runtime builds without taking any of that away. Frames are already named this way. The engine itself can't name spans: one handle records many blocks, as the workflow's handle records every step.

Core gains:

```ts
// packages/system/core/src/Debugger.ts (sketch)
/** `Route(greet)`; `Handler` without an id; `HttpConnector(@shop)` for a block reached through a reference. */
export function debugName(type: string, id?: string, options?: { reference?: boolean }): string;

// packages/system/core/src/Telemetry.ts (sketch)
/**
 * A block's span: its name, as `debugName` gives it, and `tessere.block.type`,
 * `tessere.block.id` and, for a block written in a script, `code.file.path`
 * and `code.line.number`, counted from 1. Built once for each block (4.3).
 */
export function blockSpan(
  type: string,
  id: string | undefined,
  options?: { reference?: boolean; source?: SourceLocation },
): { readonly name: string; readonly attributes: TelemetryAttributes };

/** The key under which an agent gives the span of a tool it calls the tool call's attributes (EXC-006). */
export const TOOL_CALL: ScopeKey<TelemetryAttributes>;
```

The workflow's exported `sourceAttributes` is built on `blockSpan`, so that steps and every other block give their place alike.

### 4.2 The `@` form, and call blocks

A span's name keeps the `@` of a block that the script reaches through a reference, so that `HttpConnector(@shop)` reads as the step's `connector = @shop` does. A block knows it from where its definition is written, never from the event:

- **Root definitions of kind `connector`, `workflow`, `agent` or `model`, and a connector's `Query`,** are reached only through references: `connector = @shop`, `Workflow(@order)`, `model = @claude`, `query = @order-by-id` (`packages/components/connector-mysql/manifest.yaml:113`, `:124-126`). That is an inference from DSL-062, by which a reference resolves to a root definition, or with `within` to a block of one: nothing else runs these definitions. Their components always name them with the `@`: `HttpConnector(@shop)`, `Workflow(@order)`, `AnthropicModel(@claude)`, `Query(@order-by-id)`.
- **An alias** (DSL-106), such as `Handler(@lookup)`, is the definition's own instance, so the instance can't tell where it was reached from. Its listener can, if it holds its own listener-level definitions, which today it doesn't. The HTTP listener's manifest passes it only its `Responders` and `Routes` (`packages/components/listener-http/manifest.yaml:279-285`), and `setResponders` keeps only those that replace a response of its own (`HttpListener.ts:453-461`). The OpenAPI, gRPC, SOAP and GraphQL listeners have listener-level `Handlers` that aren't passed either (`listener-openapi/manifest.yaml:90`, `:380-382`; `listener-grpc/manifest.yaml:111`, `:295-297`; `listener-soap/manifest.yaml:135`, `:420-422`; `listener-graphql/manifest.yaml:169`, `:397-403`), as the gRPC and SOAP SPECs say (`packages/components/listener-grpc/SPEC.md:20`, `packages/components/listener-soap/SPEC.md:20`). Each of these listeners is given all its listener-level handlers, validators, and responders or errors, and a block of a route that is one of them is an alias, named with the `@`. A replacement of a response of the listener's own is named without it when it acts as one (section 6). An alias of a block in the same list, which DSL-108 allows, is named as that block, whose line it points to anyway. The spans of one alias in two routes have one name and one line, and differ in their parents.
- **A call block**, a block whose id is a reference (DSL-107), such as a handler's `Workflow(@order)`, a schedule's `Workflow(@customer)`, an MCP tool or an agent's tool, is one span with what it calls: the run's, or the connector's call, which the definition's component starts. It takes the definition's type: `Workflow(@order)`, `Agent(@triage)`, and `McpConnector(@github)` for an agent's `Connector(@github)`.

`code.*` of a block reached through a reference give its definition, the instance's own `$source`: `HttpConnector(@shop)` points at `HttpConnector(shop)` on line 79 of the example, and `Handler(@lookup)` at the listener's handler.

**The debugger's frames follow**: `HttpConnector(@shop)` for a connector step's call (`ConnectorStep/index.ts:43`), `Workflow(@order)` for a run (`workflow/src/index.ts:271`), `Agent(@support)` (`Agent.ts:221`), an agent's tools (`Agent.ts:336`, `packages/components/agent/src/ConnectorTools.ts:62`), a prompt step's model (`packages/components/agent/src/PromptStep.ts:81`), and an MCP tool (`packages/components/listener-mcp/src/McpListener.ts:661`). Section 5.11 sets frames against spans.

### 4.3 Names once, spans with the call

A block's span name is the same for every event, so a component builds its name and attributes the first time it records a span for the block while telemetry is on, and keeps them, as `ConnectorStep` keeps its frame (`this.frame ??=`, `ConnectorStep/index.ts:43`). A span is different for every event, and instances serve concurrent events, so a span is never kept in a block. The code that tries the block holds it, and the blocks inside reach it as the current span, through `span.run`. Concurrent steps' spans are siblings, as today.

## 5. The spans of each component

Kinds are given where they aren't `internal`.

### 5.1 HTTP, OpenAPI, gRPC and SOAP

```text
HttpListener(api)                     server   http.request.method, http.route, tessere.route.id, tessere.handler.id
└─ Route(order)
   ├─ Handler(cached)                          tried first: none of its responders held
   │  ├─ Workflow(@from-cache) > …
   │  └─ Responder(hit)                        tessere.condition = false
   └─ Handler(@lookup)                         the listener's own, through an alias
      ├─ Validator                             tessere.validator.passed = true
      ├─ Workflow(@order) > …
      └─ Responder(found)
```

A request that a validator refuses, and one that no route takes:

```text
HttpListener(api)                     server, 400
└─ Route(order)
   └─ Handler
      └─ Validator                             tessere.validator.passed = false
         └─ Responder                          the validator's refusal

HttpListener(api)                     server, 404
└─ Responder(not-found)                        the listener's replacement for its 404
```

The loops that try handlers (`HttpListener.ts:966`), validators (`:1058`) and responders (`:1092-1100`) start the spans of what they try; the call (`:1065-1068`) is the workflow's span. A streamed response's `Responder` span ends with the stream. `OpenApiListener(api)` has the same tree, without validators; its inner `HttpListener` names the listener's span for its owner. `GrpcListener(api)` and `SoapListener(shop)` have the same shape too, without validators, with status and fault ids that replace their built-in answers.

### 5.2 GraphQL

```text
GraphqlListener(api)                  server   graphql.operation.type = query, graphql.operation.name = Orders
└─ Query(orders)
   ├─ Workflow(@list-orders) > …
   ├─ Error(empty)                             tessere.condition = false
   └─ Field(Order.customer)                    tessere.field.count = 20
      └─ Workflow(@find-customer) > …          one for each of the 20 orders
```

The listener's span keeps its name from its start: it is no longer renamed for the client's operation (`GraphqlListener.ts:931`), which a client chooses. The operation stays in `graphql.operation.*`. Section 6 says how fields are named and merged.

### 5.3 MCP

```text
McpListener(assistant)                server   mcp.method.name = tools/call, gen_ai.tool.name = find-order
└─ Workflow(@find-order) > …
```

A `tools/call` is one-to-one with its tool (`McpListener.ts:606-607`). A `tools/list` has the listener's span alone: it reads every tool's description and parameters (`:549-557`), and runs none.

### 5.4 Schedules and files

```text
ScheduleListener(jobs)                         starts a trace   tessere.schedule.id = clock
└─ Schedule(clock)
   └─ Workflow(@customer) > …

FilesystemListener(inbox)                      starts a trace   tessere.watcher.id = orders, tessere.file.event = created
└─ Watcher(orders)
   └─ Workflow(@import) > …
```

A watcher takes a change by its paths and kinds, not by a condition, so the watchers that don't take it have no span, as HTTP routes that don't match a path have none. A run skipped for overlap has no span, as today (`packages/components/listener-schedule/src/ScheduleListener.ts:373-382`): `overlap` is the listener's policy, not a condition, and `tessere.schedule.runs.skipped` counts it.

### 5.5 Kafka and AMQP

```text
KafkaListener(orders)                 consumer   messaging.destination.name = orders, tessere.route.id = placed
├─ Route(audit)                                  tessere.condition = false
└─ Route(placed)                                 tessere.condition = true
   ├─ Workflow(@place) > …                       failed
   └─ Workflow(@place) > …                       run again, after the route's delay
```

- **Routes are tried inside the consumer span.** The routes of a message's topic are tried in order by their conditions (`packages/components/listener-kafka/src/KafkaListener.ts:661-677`), before the consumer span starts today (`:575`, `:586`). That moves inside it. A condition or a mapping of the route's `params` that throws records the error on the route's own span, which fails with it, while the message's span keeps the reason of its rejection, `condition` or `mapping`.
- **A message that no route takes** now has a span, with `tessere.outcome = skipped` (AMQP keeps its own value for it, `unmatched`) and a false `Route` for each route of its topic, where today it has none (`:577`). `messaging.process.duration` leaves it out, as today (`:641`): metrics don't change.
- **A message that can't be read** is rejected by the first route of its topic, whose condition isn't evaluated (`:570-572`): that route's span has no `tessere.condition`.
- **Running again.** A route that runs its workflow again, after a failure, gives a `Workflow(@place)` span for each run, siblings told apart by their order and status, since the runs have no attribute for their attempt. A message handled again after a fault the script didn't cause, or by whoever reads the partition next, is in a new consumer span.

`AmqpListener` is the same, by address.

### 5.6 Apps

A command that completes tries its outputs in order, and never an `Output(failed)` (APP-010):

```text
Command(hello)                                 starts a trace   tessere.command.id = hello
├─ Workflow(@greet) > …
├─ Output(json)                                tessere.condition = false
└─ Output(done)
```

A command that fails tries only the outputs that replace the default, the command's `Output(failed)`, then the app's (APP-012):

```text
Command(hello)                                 starts a trace   failed
├─ Workflow(@greet) > …                        failed
├─ Output(failed)                              tessere.condition = false
└─ Output(failed)                              the app's
```

(As drafted, this section had one tree with `Output(failed)` false, then `Output(done)`, a shape no run has.)

### 5.7 Connectors

```text
ConnectorStep(ask)
└─ HttpConnector(@shop)               client, for each attempt

ConnectorStep(find)                            query = @order-by-id
└─ PostgresConnector(@db)                      the call, with its retries
   ├─ Query(@order-by-id)             client   an attempt   db.operation.name = SELECT, tessere.query.id = order-by-id
   └─ Query(@order-by-id)             client   the retry

ConnectorStep(raw)                             sql of the step's own
└─ PostgresConnector(@db)             client, for each attempt

ConnectorStep(publish)
└─ KafkaConnector(@bus)               producer
```

- **A connector with declared queries** (`MysqlConnector`, `PostgresConnector`, `Neo4jConnector`, `MongodbConnector`, `GraphqlConnector`) has an `internal` span for a call of one, which covers its retries, and a `client` span for the `Query` on each attempt, with the `db.*` or `http.*` attributes. The script writes the `Query` inside its connector, so its span is the connector's child.
- **An attempt's client span starts when the attempt does**, before it has a connection, so that the wait for one from the pool is inside it, and a connection that fails fails that attempt's span. Today the span starts once the attempt has a connection, and a failed connection has none (`packages/components/connector-postgres/src/PostgresConnector.ts:637-662`); the wait keeps its own metric, `db.client.connection.wait_time`. The duration metric, `db.client.operation.duration`, still starts once a connection is had: only the span moves, and metrics don't change. The same holds for SQL of a step's own, whose connector's span is the attempt's.
- **The conventions differ.** They describe one span for "the logical operation with all retries" ([Database spans](https://opentelemetry.io/docs/specs/semconv/database/database-spans/#database-client-span-duration)), a SHOULD. Here the attempt is the `client` span, as it is today, and the logical call is the connector's own, `internal`.
- **Every other connector**, and a call without a query, is itself the `client` or `producer` span, for each attempt where it retries: `HttpConnector`, `OpenApiConnector`, `McpConnector`, `RedisConnector`, `GrpcConnector`, `SoapConnector`, `KafkaConnector`, `AmqpConnector`; the last two don't retry (CONN-003), so a send has one span, with the client's own retries inside it. `FilesystemConnector` stays `internal`.
- **Nothing sits between a client span and the other system.** It writes its own trace context into the call, so the other service's span is its direct child, which service graphs pair it with ([the Collector's servicegraph connector](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/connector/servicegraphconnector/connector.go), [Tempo's service graphs](https://grafana.com/docs/tempo/latest/metrics-from-traces/service_graphs/)).
- **The connectors built on `HttpConnector`** give it their own name: `OpenApiConnector(@stock)`, and `GraphqlConnector(@api)` or `Query(@orders)`.

### 5.8 Workflows and steps

```text
Workflow(@order)
├─ DataStep(order)
├─ WorkflowStep(price)
│  └─ Workflow(@pricing) > …
├─ BundleStep(rates)
│  ├─ ConnectorStep(eur) > HttpConnector(@bank)
│  └─ ConnectorStep(usd) > HttpConnector(@bank)
├─ SwitchStep(shipping)                        tessere.step.case = eu
│  └─ Case(eu)                                 the case that runs
│     └─ BundleStep > …                        the case's step, without an id
├─ ForEachStep(users)
│  ├─ ConnectorStep > HttpConnector(@api)      tessere.step.index = 0
│  └─ ConnectorStep > HttpConnector(@api)      tessere.step.index = 1
└─ HaltStep(done)                              tessere.condition = false
```

- **A step's span starts before its condition is evaluated.** Today the condition is evaluated at `Runner.ts:199`, and the span starts after it, at `:219`. A false condition ends the span at once. A switch's choice of its case (`SwitchStep.start`, `packages/components/workflow/src/Step/SwitchStep/index.ts:155`) is then inside the switch's span too.
- **Only the case that runs, or `Default`, has a span.** A case has no condition: the switch compares its value with each case's `equals` or `oneOf`, with `===` (WF-049), so the cases it passes over aren't evaluated. The switch keeps `tessere.step.case`. The case's step has a span of its own, inside the case's.
- **What changes in the runner for it.** `IStepRunner` (`packages/components/workflow/src/Context.ts:109`) gains a method that runs a function in a block's span, which only `StepRunner` (`Runner.ts:163`) implements. `SwitchStep.run` opens the case's span with it, around the case's step; `start` gets no runner. `runPart`, whose step runs "without events or a span of its own" (`Context.ts:134-144`), gives it a span, named for its type, still without events.
- **A for-each's items.** Each run is in the span that `runPart` now gives the step inside, `ConnectorStep`, with `tessere.step.index`. It replaces `step users item` (`Runner.ts:306`).

### 5.9 Agents and models

```text
Agent(@support)                                gen_ai.operation.name = invoke_agent
├─ AnthropicModel(@claude)            client   gen_ai.operation.name = chat, gen_ai.request.model = claude-opus-5-5
├─ Workflow(@find-order) > …                   gen_ai.operation.name = execute_tool, gen_ai.tool.name = find-order
├─ McpConnector(@github)              client   gen_ai.operation.name = execute_tool, gen_ai.tool.call.id
└─ AnthropicModel(@claude)            client
```

- **A tool's span is its call block's** (section 4.2): `Workflow(@find-order)`, `Agent(@triage)`, or `McpConnector(@github)` for `Connector(@github)`, the connector's client span. The agent's own `execute_tool` span (`Agent.ts:604-612`) goes.
- **What it carried moves to the tool's span:** `gen_ai.tool.name`, `gen_ai.tool.call.id`, and `gen_ai.operation.name`, which the conventions require ([execute tool](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md)): `execute_tool` on a workflow's or a connector's span, while a sub-agent's span keeps its own, `invoke_agent` (`Agent.ts:264`). The MCP connector gives `gen_ai.tool.name` as its server names the tool (`packages/components/connector-mcp/src/McpConnector.ts:556`); with a `prefix`, the name the model used is `tessere.tool.name`.
- **How they get there.** The agent gives them under Core's `TOOL_CALL`, as a listener gives a run its progress channel under `PROGRESS` (`packages/system/core/src/Progress.ts:61`). The run or the call that the tool starts puts them on its span, and runs what it calls without them.
- **A tool the model names that the agent doesn't have** (`Agent.ts:620-621`, `:646-647`) has no block, and no span: its `tool.failed` event, in the agent's span, names it.
- **A prompt step holds its model's span:** `PromptStep(summary) > AnthropicModel(@claude)`.

### 5.10 Names, kinds and attributes

What each component's spans are called, today and under this proposal, and the attributes, kept on the protocol's span from its start, that carry what today's name said:

| Component                             | Today                                | After                                                                          | Kind                           | What carries today's name                                    |
| ------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------ |
| `HttpListener`, `OpenApiListener`     | `GET /orders/{id}`                   | `HttpListener(api)`, `OpenApiListener(api)`                                    | server                         | `http.request.method`, `http.route`                          |
| `GraphqlListener`                     | `POST /graphql`, then `query Orders` | `GraphqlListener(api)`                                                         | server                         | `graphql.operation.type`, `graphql.operation.name`           |
| `GrpcListener`                        | `shop.v1.Orders/PlaceOrder`          | `GrpcListener(api)`                                                            | server                         | `rpc.service`, `rpc.method`                                  |
| `SoapListener`                        | `OrderService/PlaceOrder`            | `SoapListener(shop)`                                                           | server                         | `rpc.service`, `rpc.method`                                  |
| `McpListener`                         | `tools/call find-order`              | `McpListener(assistant)`                                                       | server                         | `mcp.method.name`, `gen_ai.tool.name`                        |
| `KafkaListener`, `AmqpListener`       | `process orders`                     | `KafkaListener(orders)`                                                        | consumer                       | `messaging.operation.name`, `messaging.destination.name`     |
| `ScheduleListener`                    | `schedule clock`                     | `ScheduleListener(jobs)`                                                       | internal                       | `tessere.schedule.id`                                        |
| `FilesystemListener`                  | `watch orders`                       | `FilesystemListener(inbox)`                                                    | internal                       | `tessere.watcher.id`                                         |
| The app's commands                    | `command hello`                      | `Command(hello)`                                                               | internal                       | `tessere.command.id`                                         |
| `Workflow`                            | `workflow order`                     | `Workflow(@order)`                                                             | internal                       | `tessere.workflow.id`                                        |
| Every step                            | `step ask`                           | `ConnectorStep(ask)`                                                           | internal                       | `tessere.step.id`, `tessere.step.type`                       |
| A for-each's run                      | `step users item`                    | `ConnectorStep`                                                                | internal                       | `tessere.step.id`, `tessere.step.index`                      |
| `Agent`                               | `invoke_agent support`               | `Agent(@support)`                                                              | internal                       | `gen_ai.operation.name`, `gen_ai.agent.name`                 |
| An agent's tool                       | `execute_tool find-order`            | The tool's: `Workflow(@find-order)`, `Agent(@triage)`, `McpConnector(@github)` | internal, or client            | `gen_ai.operation.name`, `gen_ai.tool.name`                  |
| Every model                           | `chat claude-opus-5-5`               | `AnthropicModel(@claude)`                                                      | client                         | `gen_ai.operation.name`, `gen_ai.request.model`              |
| `HttpConnector`, `OpenApiConnector`   | `GET`, `GET /stock/{item}`           | `HttpConnector(@shop)`, `OpenApiConnector(@stock)`                             | client                         | `http.request.method`, `url.template`                        |
| `GraphqlConnector`                    | `POST /graphql`                      | `GraphqlConnector(@api)`, with `Query(@orders)`                                | client, or internal and client | `http.request.method`, `url.template`, `graphql.operation.*` |
| `McpConnector`                        | `tools/call find-order`              | `McpConnector(@github)`                                                        | client                         | `mcp.method.name`, `gen_ai.tool.name`                        |
| `PostgresConnector`, `MysqlConnector` | `SELECT order-by-id`                 | `PostgresConnector(@db)`, with `Query(@order-by-id)`                           | client, or internal and client | `db.operation.name`, `tessere.query.id`, `db.namespace`      |
| `Neo4jConnector`                      | `MATCH customer`                     | `Neo4jConnector(@graph)`, with `Query(@customer)`                              | client, or internal and client | `db.operation.name`, `tessere.query.id`                      |
| `MongodbConnector`                    | `find orders`                        | `MongodbConnector(@db)`, with `Query(@by-id)`                                  | client, or internal and client | `db.operation.name`, `db.collection.name`                    |
| `RedisConnector`                      | `HGETALL`                            | `RedisConnector(@cache)`                                                       | client                         | `db.operation.name`                                          |
| `GrpcConnector`                       | `stock.v1.Inventory/GetStock`        | `GrpcConnector(@stock)`                                                        | client                         | `rpc.service`, `rpc.method`                                  |
| `SoapConnector`                       | `CustomerService/GetCustomer`        | `SoapConnector(@crm)`                                                          | client                         | `rpc.service`, `rpc.method`                                  |
| `KafkaConnector`, `AmqpConnector`     | `send orders`                        | `KafkaConnector(@bus)`                                                         | producer                       | `messaging.operation.name`, `messaging.destination.name`     |
| `FilesystemConnector`                 | `fs read`                            | `FilesystemConnector(@files)`                                                  | internal                       | `tessere.file.operation`                                     |

The new spans of the blocks inside, `Route(order)`, `Handler`, `Validator`, `Responder(found)`, `Case(eu)`, `Field(Order.customer)` and the like, are all `internal`, and carry no attributes of a protocol's conventions, which stay on the protocol's span.

### 5.11 Debug frames against spans

The frame tables of [core's SPEC](../../packages/system/core/SPEC.md#5-debugging) and the trees above, side by side (DBG-011, DBG-013):

| What runs                               | Frame                                                                   | Spans                                                            | Why they differ                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| An event a route takes                  | `Route(order)`, on the thread `GET /orders/1`                           | `HttpListener(api)` > `Route(order)`                             | The thread stands for the event. The listener's span is the event's on the wire, which no frame is                                                   |
| A run                                   | `Workflow(@order)`, `Agent(@support)`                                   | The same                                                         |                                                                                                                                                      |
| A run whose parameters are refused      | None                                                                    | `Workflow(@order)`, failed                                       | The run reaches no point to pause at; the span records the call that failed                                                                          |
| A connector step's call                 | `HttpConnector(@shop)`, at the step                                     | `ConnectorStep(ask)` > `HttpConnector(@shop)`                    | A step has no frame: its points are its workflow's, so stepping goes from step to step. It does work that takes time, so it has a span               |
| A call with a declared query            | `PostgresConnector(@db)`                                                | `PostgresConnector(@db)` > `Query(@order-by-id)` per attempt     | The frame holds the call's two points; the spans tell the call from each attempt on the wire                                                         |
| A prompt step's model                   | `AnthropicModel(@claude)`                                               | `PromptStep(summary)` > `AnthropicModel(@claude)`                | As a connector step's call                                                                                                                           |
| A switch's case                         | `SwitchStep(price) › Case(premium)`, `› Case 1` or `› Default`          | `SwitchStep(price)` > `Case(premium)` > its step                 | A frame's name joins two blocks, which spans keep apart. A case without an id is `Case`, without its position                                        |
| A for-each's item                       | `ForEachStep(users) › Item 3`                                           | `ForEachStep(users)` > `ConnectorStep`, `tessere.step.index = 3` | An index in a name would give every item a name of its own                                                                                           |
| An MCP tool                             | `Workflow(@find-order)` for the event, then for the run                 | `McpListener(assistant)` > `Workflow(@find-order)`               | The tool's frame is the event's, which holds its points; a call and its run are one span. The thread keeps its event's name, `tools/call find-order` |
| An agent's tool                         | `Workflow(@find-order)`; `Connector(@github)` > `McpConnector(@github)` | `Workflow(@find-order)`; `McpConnector(@github)`                 | The same                                                                                                                                             |
| GraphQL fields                          | `Query(orders)`, `Field(Order.customer)`                                | The same                                                         | A field's span covers every item of a list; its frame, each                                                                                          |
| Handlers, validators, responders, steps | None: they have no points of their own, or theirs are their frame's     | A span each                                                      | They have no points to pause at, but they do work                                                                                                    |

## 6. Awkward cases

**First-match lists.** Responders, a Kafka or AMQP topic's routes, GraphQL's errors, the app's outputs and replacements are tried in order, and steps until one halts. → Every block tried has a span, with `tessere.condition`; the one that answered is the last, and those after it have none. A block without a condition is always taken, and carries no `tessere.condition`. Handlers are tried until one answers, but have no condition: a handler whose responders all failed to hold shows it in its children. A switch's cases aren't tried, but looked up (section 5.8).

**Validators.** A validator's `condition` is a check the request must pass, not whether the validator runs (`packages/components/listener-http/src/Validator.ts:175`), and a validator need not have one: the example's has only a `Path`. → `tessere.validator.passed`, not `tessere.condition`. A validator that refuses holds its responder's span, and fails nothing, since a refusal is a 4xx.

**Replacements and built-in responses.** A listener-level responder whose id replaces a response of the listener's own, such as `Responder(not-found)` (LHTTP-015), acts where the listener builds that response (`HttpListener.ts:1255-1297`), which is often inside a route's and a handler's work: a responder that failed (`:976`), a call that failed (`:1235`, `:1241`), a validator that failed (`:1136`). → Its span is a child of the block span that is current there, where the failure was handled, named without `@`, with `tessere.condition` when it has one. One for a request that no route takes (`:684`) is a child of the listener's span. The replacements of gRPC, SOAP and GraphQL do the same. A response that the listener builds itself, with no block, has no span: its outcome is on the listener's span, as today.

**Work before the event's span.** The runtime maps the session before a listener can start its span (`packages/runtime/src/ExecutionContextStore.ts:172`), and some listeners route or decode first (Fastify's routing, `KafkaListener.ts:562`, `packages/components/listener-grpc/src/GrpcListener.ts:438-444`). → The event's span keeps starting at the event's arrival, as today, so that its time covers that work. `Session` has no span of its own, and a mapping that fails is reported in the listener's span. Work of a block of the script, such as a Kafka route's condition, moves inside the span, since its span must be a child.

**Retries.** → Each attempt is a span of its own, a sibling of the others, with the attribute its component gives one today: `http.request.resend_count` for HTTP, as the conventions ask ([retries](https://opentelemetry.io/docs/specs/semconv/http/http-spans/#http-request-retries-and-redirects)), `tessere.attempt` for gRPC and SOAP. The wait between them is the gap. Section 5.5 says how Kafka and AMQP run a workflow again.

**GraphQL fields: names.** A `Field(customer)` is written in a `Type(Order)`, which only holds fields. Field ids are unique only within their type, and the debugger names the frame `Field(Order.customer)` (`GraphqlListener.ts:1088`). → `Field(Order.customer)`, with `tessere.block.id = Order.customer`: one name for each field resolver of the script; `Field(customer)` alone would be the same name for the `customer` of every type. Root fields are `Query(orders)` and `Mutation(placeOrder)`, as written. Only fields with a resolver in the script have spans; the default resolver has none.

**GraphQL fields: lists.** graphql-js calls a field's resolver once for each item of a list, outside the context of its parent's resolver, and nothing tells it which item is the last (`GraphqlListener.ts:1020-1058`). → One span for each field of a request by its response path with every list index replaced by `*`, so that `orders.*.items.*.product` is one span, however many orders and items:

- **Its key holds the parent's type** too, `Query.orders.*.Order.customer`, so that the fields of two types at one path, as a list of an interface or a union has, are two spans. **It nests under the span of its parent's path.** The listener keeps a request's spans by that key, and starts a field's span with `parentSpan.run(() => startSpan(…))`, since `SpanOptions.parent` takes only a trace from `extract` (`packages/system/core/src/Telemetry.ts:36`).
- **It ends when the request's execution settles, with the last item's end time.** (As drafted, it ended when its last item resolved; a key's pending count can drop to 0 and rise again as items of a list resolve at different times, so the listener ends the spans once `execute` settles, giving each the end time of its last item.) The listener counts the items still pending for each key. The upstream instrumentation's `mergeItems` merges by the same key, "users.\*.name", but ends the span when the resolver that started it is done ([instrumentation-graphql](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/main/packages/instrumentation-graphql/README.md)). A field's span may start after its parent's has ended, since a parent's resolver returns before its value's fields resolve.
- **It counts.** `tessere.field.count` gives the items it resolved. It fails if any failed, with `tessere.field.failed`, how many.
- **What it holds.** Handlers and errors tried for its items are merged the same way, by its path and their block. What it calls for each item, such as a workflow, has a span each.

## 7. What it costs

### 7.1 Views by operation

Views that list a service's operations group spans by name, and read some kinds of span by default:

| Backend                                                                                                                                                       | Reads by default                         | Internal spans                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Jaeger's Monitor tab](https://www.jaegertracing.io/docs/latest/spm/)                                                                                         | Server spans                             | A choice of its span-kind selector (jaeger-ui, `spanKindOptions` in `Monitor/ServicesView/index.tsx`) |
| [Grafana Cloud's span metrics](https://grafana.com/docs/grafana-cloud/knowledge-graph/configure/traces-metrics-generation/)                                   | Server, consumer, client, producer       | Left out                                                                                              |
| [The Collector's spanmetrics connector](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/connector/spanmetricsconnector/README.md) | Every kind, with `span.kind` a dimension | Included                                                                                              |
| [Tempo's metrics-generator](https://grafana.com/docs/tempo/latest/metrics-generator/span_metrics/)                                                            | Every kind, with `span_kind` a label     | Included                                                                                              |

Under this proposal, a view of server spans shows one operation for each listener, `HttpListener(api)`, where today it shows one for each route, `GET /orders/{id}`. The routes are `Route(order)` spans, which are internal. Grafana Cloud's [Application Observability](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/application-observability/setup/metrics-labels/), which breaks a service down by `span_name`, loses its per-route operations. This is the main cost, and the proposal accepts it: the alternative, a name for the protocol's span that doesn't mirror the script, is what this proposal removes. The remedies:

- **Choose Internal in Jaeger's Monitor tab**, which lists `Route(order)` and the other blocks.
- **Tessere's own metrics**, whose names and attributes don't change: `http.server.request.duration` by `http.route` gives each route's rate, errors and latency, as the example's dashboard does already. Backends that build their views from these, such as [New Relic](https://docs.newrelic.com/docs/opentelemetry/get-started/apm-monitoring/opentelemetry-apm-ui/), are unaffected.
- **Search by attribute:** `http.route`, `tessere.route.id`, `rpc.method` or `messaging.destination.name`, in Jaeger's tags or TraceQL, `{ span.http.route = "/orders/{id}" }`.
- **A dimension of span metrics:** `http.route` among the `dimensions` of the spanmetrics connector, which is in the Collector's contrib distribution, or of Tempo's metrics-generator.
- **The conventions' names, restored in the Collector.** The transform processor's `set_semconv_span_name` names server, consumer, client and producer spans of HTTP, RPC, messaging and databases as the conventions of a version from 1.37.0 to 1.45.0 would, by their attributes, keeps the original name in an attribute if asked, and leaves other spans as they are ([transform processor](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/transformprocessor/README.md#set_semconv_span_name)). An HTTP client span gets `{method} {url.template}` ([its code](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/transformprocessor/internal/traces/func_set_semconv_span_name.go)), so `HttpConnector(@shop)` comes back as `GET` and `OpenApiConnector(@stock)` as `GET /stock/{item}`, today's names. The block spans carry none of those attributes, so they keep their names. Nothing pins a version of the conventions in Tessere: `@opentelemetry/semantic-conventions` comes with the SDK, at 1.45.0 (`package-lock.json:3627-3628`). Tessere's RPC spans carry `rpc.system`, `rpc.service` and the method alone, which the function's rule before 1.39.0 reads, and its messaging spans `messaging.system`, which it reads below 1.45.0. Hence "1.37.0" below, to be checked in the implementation against the transform processor the example runs. The Collector of the example, `otel/opentelemetry-collector`, has the processor. Its `otel-collector.yaml` shows it, commented out:

```yaml
# examples/hello-telemetry/otel-collector.yaml (sketch)
# processors:
#   # Names the server, client and database spans as OpenTelemetry's
#   # conventions do, such as GET /orders/{id}, and keeps Tessere's name,
#   # HttpListener(api), in original_span_name.
#   transform/semconv:
#     trace_statements:
#       - set_semconv_span_name("1.37.0", "original_span_name")
# service:
#   pipelines:
#     traces:
#       receivers: [otlp]
#       processors: [transform/semconv]
#       exporters: [otlp_http/jaeger]
```

### 7.2 Lists of traces and names that repeat

- **A trace list that titles each trace by its root span**, as Jaeger's search does, shows `HttpListener(api)` for every request, and `ScheduleListener(jobs)` for every run. Search by `http.route` or `tessere.schedule.id`, or restore the names in the Collector. `set_semconv_span_name` leaves a schedule's span alone, since it is internal; a statement of its own names it, such as `set(span.name, Concat(["schedule", span.attributes["tessere.schedule.id"]], " ")) where span.attributes["tessere.schedule.id"] != nil`.
- **Blocks without ids share a name:** every `Handler` and `Validator` of a service is one entry of an operation list. `tessere.component.id` and `code.line.number` tell them apart, and `tessere.workflow.id` tells apart steps of the same id in two workflows.

### 7.3 What users move

Anything keyed on a span's name: sampling rules and tail-sampling policies, TraceQL queries, saved searches and alerts on span metrics by name. Each moves to an attribute that doesn't change: `http.route`, `tessere.route.id`, `tessere.workflow.id`, `tessere.step.id`. The changelogs say so (section 8). The example's dashboard reads only metrics, and doesn't change.

### 7.4 Volume

Counted on the example, each run, by its answer:

| Run                               | Spans today | After | Of those, conditions that were false |
| --------------------------------- | ----------- | ----- | ------------------------------------ |
| 200, orders 1 and 2 (10 a minute) | 11          | 20    | 4                                    |
| 404, order 99                     | 12          | 17    | 0                                    |
| 500, order 3                      | 13          | 18    | 1                                    |

A minute goes from 135 spans to 235. The API's part of a 200, from its server span down, goes from 4 spans to 11. Elsewhere:

- **Span metrics:** where they count internal spans, their series grow from one for each route to one for each block, which the script bounds.
- **Kafka and AMQP:** a message gains a span for each route tried, and a message that no route takes gains its listener's span and a span for each route of its topic, where it has none today.
- **GraphQL:** a span for each field resolver, for each path rather than each item, and for each error tried. A large response gives a large trace whatever the sampling rate, since sampling keeps or drops whole traces. The SDK's batch processor holds 2048 spans by default ([`OTEL_BSP_MAX_QUEUE_SIZE`](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#batch-span-processor)), and drops what doesn't fit.
- **Agents:** a tool loses a span, since the tool and its run or call are one.

There is no setting to leave block spans out. Sampling whole traces, at the head or in the Collector, is the control, which answers half of [the OpenTelemetry proposal's question "Spans and metrics of steps"](opentelemetry.md#15-open-questions).

### 7.5 Logs

A log record takes the span that is current when it is built (`ExecutionContextStore.ts:101-109`, TOTEL-014), so records now point at deeper spans: a step's records at the step's span, as today, and a responder's at the responder's. A listener's own events, such as `request.completed`, are emitted in the listener's span. Grafana's trace-to-logs filters by the trace's id ([trace to logs](https://grafana.com/docs/grafana/latest/datasources/tempo/configure-tempo-data-source/configure-trace-to-logs/)), and is unaffected.

## 8. What changes

**The specification:**

- [`SPEC.md`](../../SPEC.md): OBS-011 in section 3.1, and Appendix B's new row and Workflow row (section 3).
- [`packages/system/core/SPEC.md`](../../packages/system/core/SPEC.md): `DebugFrame` (`:136`) says that `debugName` names spans too, and gives its `@` form; section 5's connectors (`:116`) `HttpConnector(@hello)`; section 6 gains `blockSpan` and `TOOL_CALL`.
- [`packages/components/SPEC.md`](../../packages/components/SPEC.md#telemetry): its Telemetry section says how a component names, nests and builds its spans once, and its example (`:42`) becomes `blockSpan(step.getType(), step.getId(), …)`.
- [`packages/components/workflow/SPEC.md`](../../packages/components/workflow/SPEC.md): `Workflow(id)` in its points (`:78`, `:81`) and frames (`:85`) gains the `@`; its Telemetry section (`:94-95`) gives the spans of section 5.8, a refused run's failed span, and those of steps whose condition is false.
- The `SPEC.md` of each listener, connector, model, `agent` and `app`: its Telemetry section; and its Debugging section where a frame gains the `@`: every connector's (`packages/components/connector-http/SPEC.md:13`, `packages/components/connector-postgres/SPEC.md:34`, and the like), the models' (`packages/components/model-anthropic/SPEC.md:23`, `packages/components/model-bedrock/SPEC.md:24`, `packages/components/model-openai/SPEC.md:23`), `agent`'s and `listener-mcp`'s. The gRPC and SOAP SPECs (`:20`) say that the listener gets its listener-level handlers.
- [The OpenTelemetry proposal](opentelemetry.md): its status line, its naming rule and its rule on skipped work (section 7), its span tables, where a database attempt's span now starts before its connection (`:490`), its `tessere.outcome` values, and the `StepRunner.runStep` and database connector lines of its section 12 (`:703`, `:721`) point here. It is amended in the same pull request.

**The manifests:**

- `$source` in `construct.args` for the ten listener types, the fourteen connector types, the three model types, and the `Query` types of the MySQL, Postgres, Neo4j, MongoDB and GraphQL connectors. The draft listed `App` too; it has no span, so it has no `$source`, and its commands, outputs and replacements have theirs.
- `calls` that give the HTTP, OpenAPI, gRPC, SOAP and GraphQL listeners all their listener-level handlers, validators, and responders or errors (section 4.2).

**The docs and the example:**

- [`docs/user-guide.md`](../user-guide.md), "What is recorded" (`:3686-3702`): the names, the rule, the spans of conditions that were false, and the components it leaves out (Kafka, AMQP, gRPC, GraphQL, SOAP, the filesystem connector, the app); and its call stack (`:3846`), whose frames gain the `@`.
- [`docs/reference.md`](../reference.md), "Spans" (`:7110-7137`): the table of section 5.10, and the new attributes.
- [`docs/internals.md`](../internals.md), "Telemetry" (`:549-575`): how a component names its spans, and its `telemetry.named('GET')` example.
- [`docs/proposals/embeddings.md`](embeddings.md) (`:385`): its span, `embeddings <model>`, follows the old rule.
- [`examples/hello-telemetry/README.md`](../../examples/hello-telemetry/README.md): the spans that the 500 fails (`:68`), which now include `Handler` and `Route(order)`; its tour (`:87`) and tree (`:96-108`); a note that "Hello, Telemetry" in front of each row is the service; and the Collector's remedy. Its `index.tess` (`:123`, the "schedule clock" span) and its `otel-collector.yaml` (section 7.1).

**The tests:**

- The unit tests of each component that assert span names, with `RecordingTelemetry`, and Core's tests of `debugName` and `blockSpan`.
- Span names: `packages/qa/src/Telemetry.test.ts` (`:313`, `:325-326`), `Grpc.test.ts` (`:380-385`, `:399`) and `Soap.test.ts` (`:599-604`, `:620`), which also keep checking that a server span is its client span's direct child; and `packages/qa/systems/Collector.test.ts` (`:326`, `:352-354`), which only `npm run test:systems` runs, with Docker.
- Parents: a workflow's parent becomes its `Handler`, in `packages/qa/src/Telemetry.test.ts:328` and `packages/qa/systems/Collector.test.ts:357`.
- Frame names: `packages/qa/src/Debugging.test.ts` (`:566-567`, `:623-699`, `:755-781`), `packages/runtime/src/ScriptTests.test.ts:774`, the workflow's `index.test.ts` (`:2423`, `:2588-2592`, `:2618`, `:2638`), `Agent.test.ts`, `McpListener.test.ts`, and the debug adapter's `DebugAdapter.test.ts` and `Threads.test.ts`.

**Changesets**, each `minor`, with a line that starts with `**Breaking:**`: every listener and connector, `@tessere/workflow`, `@tessere/agent`, `@tessere/app` and the model packages. The models' spans are named in `@tessere/agent` (`AbstractModel.ts:97`, `PromptStep.ts:81`), and their own change is their manifest's `$source`; they carry the breaking line too, since their users see their spans change. `@tessere/core` is a `minor` without `**Breaking:**`, for the `@` form, `blockSpan` and `TOOL_CALL`. `@tessere/telemetry-otel` doesn't change: it passes names on as it is given them.

## 9. Phases

One phase: the rule for every component at once, in one pull request, so that no release has traces of two kinds. Its work fans out by family: Core's helpers and the components SPEC first; then, in parallel, the workflow and its steps; the HTTP, OpenAPI, gRPC, SOAP and GraphQL listeners; the MCP, schedule, filesystem, Kafka and AMQP listeners and the app; the connectors; the agent and the models; and last, the docs, the example and the tests of `packages/qa`. The names are part of each component's public interface (OBS-008), so the change belongs before 1.0, where it is a `minor`, and in milestone v1.0; after 1.0 it would be a major release of every component.

**Before it, issue #556:** `code.line.number` is one less than the script's line (section 2). It is fixed first, in `sourceAttributes`, with its tests (`packages/components/workflow/src/index.test.ts:2163`, `:2181`, `:3309`) and a `patch` changeset for `@tessere/workflow`, so that `blockSpan` starts right.

Related, and not designed here: a metric of each step's duration, `tessere.step.duration`, the other half of the OpenTelemetry proposal's question; and `error.type`, which is the class name `Error` for a failure without a code.

## 10. Open questions

- **Agents and models under the GenAI conventions.** The conventions, now in [a repository of their own](https://github.com/open-telemetry/semantic-conventions-genai) and still in development, name these spans for their operation, such as `{gen_ai.operation.name} {gen_ai.tool.name}` for a tool ([execute tool](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md)), which is what Tessere does today: `invoke_agent support`, `execute_tool find-order`, `chat claude-opus-5-5`. Tools made for GenAI may group by those names. Their names are a SHOULD too. Recommended: the names of this proposal, with every `gen_ai.*` attribute kept, so that a tool that reads `gen_ai.operation.name` still finds the spans; and the conventions' names back, as an option of the engine, if a backend that matters needs them.
- **OpenTelemetry's span type.** The trace API is gaining a span type, "an optional string that identifies the class of spans a span belongs to", of lower cardinality than the name, still in development ([Span type](https://opentelemetry.io/docs/specs/otel/trace/api/#span-type)). Once it is stable, should each span carry its block's type there, such as `Route`, or the conventions' class, such as an HTTP server's, and could backends then group by it instead of the name? Recommended: wait for it to be stable, then decide with what backends do with it.
