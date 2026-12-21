# Proposal: Detail in traces

Status: proposed, 2026-12-21. Not implemented. The values the script names (section 4) and what the operator captures (section 5) don't exist yet, so the scripts here are written in `text` fences, which nothing validates.

This proposal lets a trace hold the specifics of what happened, so that it can be used to troubleshoot an incident, while it stays as lean as it is today unless someone asks for more. Two people decide what goes in: the script's author names values for each block, and the operator captures payloads by kind, for the whole service, off by default and, unless the operator says otherwise, only on spans that failed or were refused. It builds on [the draft proposal for OpenTelemetry](opentelemetry.md), whose rule on what never goes on a span (its sections 3.11 and 11, and OBS-007, which it reserves) it amends, and which is amended to point here. It fills in the spans that OBS-011 gives each block of the script ([`SPEC.md`](../../SPEC.md), and the Telemetry section of [`packages/components/SPEC.md`](../../packages/components/SPEC.md#telemetry)).

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side, and for those who run Tessere services and are on call for them. Nothing here is a requirement yet. Section 9 says what would change if the proposal is accepted. Claims about the code name the file and line they were checked against, on 2026-12-21; claims about OpenTelemetry and its backends link to their sources.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [The rule](#3-the-rule)
4. [Values the script names](#4-values-the-script-names)
5. [What the operator captures](#5-what-the-operator-captures)
6. [Mechanics in Core and the engine](#6-mechanics-in-core-and-the-engine)
7. [What it costs](#7-what-it-costs)
8. [Alternatives considered](#8-alternatives-considered)
9. [What changes in the specification](#9-what-changes-in-the-specification)
10. [Phases](#10-phases)
11. [Open questions](#11-open-questions)

## 1. Summary

Traces exist to troubleshoot. When an incident is on, an operator opens the trace of a request that failed and wants to know which customer, which order, what the other system was sent, what it answered, and why the workflow took the branch it did. Today a Tessere trace answers none of that. It shows which blocks ran, in the order the script writes them (OBS-011), with their outcomes, and nothing of the data they handled, by design: the OpenTelemetry proposal keeps payloads off spans, since a trace leaves the service and is read by more people than its logs ([its section 3.11](opentelemetry.md#311-telemetry-leaves-the-service)).

Those who run services in operations, such as a bank's, miss four things:

- **Business identifiers**: the order, the customer, the account a request was about, to find its trace and to tell a caller what happened.
- **Why a branch was taken**: the values a condition read, so that a skipped step or a 404 explains itself.
- **Payloads**: what a workflow was given and gave back, and what a step produced.
- **The detail of a failed call**: what a connector sent and what it got back, and the cause behind an error that another error wraps.

The middle ground has three parts:

- **The script names values for a block's span**, in a `traced` map, such as `order = {{ params.id }}`, as a listener's `traced` names session values today (LSN-011). They go on the span whenever telemetry is on. The author knows what identifies the work, and which values are safe to record.
- **The operator captures payloads by kind**, in a setting off by default for the whole service: `TESSERE_TELEMETRY_CAPTURE=params,outputs,calls`, or `all`. A second setting says when: `failed`, by default, records them only on spans that failed or that their protocol refused, so that a production service records the detail of what went wrong and nothing of what went right; `always` records them on every span.
- **Everything is masked at the source.** Values that a schema marks `sensitive` (WF-024) are `‹sensitive›`, the script's secrets are `‹secret›` wherever they appear on a span, credential headers and `vars` are never recorded, and values are cut to a size. The Collector's `redaction` processor stays as a second line of defence.

This is what OpenTelemetry's instrumentations and the vendors do: detail is opt-in, by name, off by default. HTTP headers are captured only when "an explicit configuration of which headers are to be captured" names them ([HTTP spans](https://opentelemetry.io/docs/specs/semconv/http/http-spans/)), as Java's agent ([HTTP instrumentation](https://opentelemetry.io/docs/zero-code/java/agent/instrumentation/http/)) and Datadog's `DD_TRACE_HEADER_TAGS` ([Node.js configuration](https://docs.datadoghq.com/tracing/trace_collection/library_config/nodejs/)) do; request and response bodies, SQL parameters and a model's messages are opt-in attributes that instrumentations "MUST NOT capture by default" or "SHOULD NOT" (section 5.1).

A run of [`examples/hello-telemetry`](../../examples/hello-telemetry/index.tess) that asks for order 3, which waits for stock, ends in a 500: the call to the warehouse is refused. Its trace today, 18 spans, with the spans that fail marked ✗:

```text
ScheduleListener(jobs)                                tessere.session.requestId = clock-…
└─ Schedule(clock)
   └─ Workflow(@customer)
      ├─ DataStep(n)
      ├─ DataStep(id)
      ├─ ConnectorStep(ask)                           ①
      │  └─ HttpConnector(@shop)            client  ✗ ② error.type = 500, url.full = http://127.0.0.1:8080/orders/3
      │     └─ HttpListener(api)            server  ✗ ③ url.path = /orders/3, http.response.status_code = 500
      │        └─ Route(order)                      ✗ ④
      │           └─ Handler                        ✗   Failed to execute HTTP request
      │              ├─ Validator                       tessere.validator.passed = true
      │              └─ Workflow(@order)            ✗ ⑤ Failed to execute HTTP request
      │                 ├─ DataStep(order)
      │                 ├─ HaltStep(unknown)            tessere.condition = false
      │                 └─ ConnectorStep(stock)     ✗ ⑥ Failed to execute HTTP request
      │                    └─ HttpConnector(@warehouse)  client  ✗ ⑦ error.type = TypeError, fetch failed
      ├─ LogStep(answered)
      └─ LogStep(refused)                               tessere.condition = true
```

The trace says that the warehouse refused the call, and nothing else: not which item, not why the workflow asked the warehouse at all, not what the API answered. "fetch failed" is Node's message for any failed fetch; its cause, the refused connection, is on the error but not on the span.

Under this proposal, with the `traced` values of section 4.1 in the script, the same spans would carry what follows. These are the values the design gives, not the output of an implementation; ⑦'s is the shape of the `cause` that Node's `fetch` gives a refused connection.

| Span                          | Always, while telemetry is on (`traced`)                            | With `TESSERE_TELEMETRY_CAPTURE=all` and `TESSERE_TELEMETRY_CAPTURE_WHEN=failed` |
| ----------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| ① `ConnectorStep(ask)`        | `tessere.traced.status = 500`                                       | Nothing: the step didn't fail, since a status is an answer                       |
| ② `HttpConnector(@shop)`      |                                                                     | `http.response.body.content = {"message":"Internal Server Error"}`               |
| ③ `HttpListener(api)`         |                                                                     | `http.response.body.content = {"message":"Internal Server Error"}`               |
| ④ `Route(order)`              | `tessere.traced.order = 3`                                          |                                                                                  |
| ⑤ `Workflow(@order)`          | `tessere.traced.order = 3`, `tessere.traced.stage = awaiting stock` | `tessere.params = {"id":3}`                                                      |
| ⑥ `ConnectorStep(stock)`      | `tessere.traced.item = Kettle`                                      | `tessere.condition.reads = {"state.order.status":"awaiting stock"}`              |
| ⑦ `HttpConnector(@warehouse)` |                                                                     | `tessere.error.causes = ["connect ECONNREFUSED 127.0.0.1:59999"]` (expected)     |

Now the trace says that order 3, a kettle, awaits stock, that this is why the workflow asked the warehouse, that nothing listens at the warehouse's address, and what the API answered. The spans that didn't fail carry no payload. Of the twelve runs of a minute, the 500 gains five captured attributes, and the 404 of the run at :45 two: a 4xx is a refusal, which is captured as a failure is (section 5.2), so its `HttpListener(api)` and `HttpConnector(@shop)` carry `{"message":"No such order"}`. The other ten gain none. Every run carries its `traced` values, such as `tessere.traced.order = 99` on the 404's `Route(order)` and `Workflow(@order)`.

The operator turns it on with two variables beside the switch:

```console
TESSERE_TELEMETRY=true TESSERE_TELEMETRY_CAPTURE=all TESSERE_TELEMETRY_CAPTURE_WHEN=failed tessere run --script examples/hello-telemetry/index.tess
```

## 2. Where things stand

### 2.1 The rules that keep values off spans

- **The OpenTelemetry proposal**, still a draft, records none of the headers, query strings and bodies that the conventions suggest (`docs/proposals/opentelemetry.md:196`). Its section 11 lists what is "never in a span, a metric or the resource": bodies, headers, cookies, query strings, SQL parameters, documents and files, a workflow's parameters and result, a step's output, `vars`, prompts and answers, tools' arguments and results, and a client's IP address (`:643-650`). "What spans may hold is what describes the work, never the data it handles", which includes "an error's code and message" (`:654`), and errors are recorded "with the message the component's events give" (`:658`). It reserves the rule as **OBS-007** (`:798`), beside OBS-009, which keeps sessions' values off metrics, and OBS-010, by which each component's SPEC lists its spans' attributes.
- **LSN-011** (`SPEC.md:499`) lets a listener's `traced` list name the session values that go on its event's span, as `tessere.session.<name>`, and says that "a component MUST NOT put any other value of a session on a span". Its reason: "a session's values may be personal data, so a script names only what a trace is found by".
- **OBS-011** (`SPEC.md:392`): "A name MUST NOT hold a value of an event, or the index of an item" (`:395`). It stays: values go in attributes, never in names.
- **NFR-002** (`SPEC.md:1500`) says that secrets "MUST NOT appear in logs or error responses", and doesn't name traces. [Appendix B](../../SPEC.md#appendix-b-opentelemetry) (`SPEC.md:1480`) lists what each layer records, with no row for values.
- **The components SPEC's Telemetry section** (`packages/components/SPEC.md:36`) says that a component "builds the name and attributes once (OBS-006)" (`:42`), since they are the same for every event, and that attributes set after a span starts are built only while it is recording (`:61`). Values that change with each event are neither.
- **The user guide** says that a trace carries only the session's `id` and the values `traced` names (`docs/user-guide.md:3531`), that a session's values "may be personal data, and a trace leaves the service, so name only what a trace is found by" (`:3542`), and lists "what a trace never holds" (`:3719`).
- **Components say it too.** The HTTP listener's span never has "the client's address and the request's headers and body" (`packages/components/listener-http/SPEC.md:163`); the filesystem connector's has "neither a path nor what a file holds" (`packages/components/connector-filesystem/SPEC.md:42`), and the filesystem listener's no file's path, "since a name can be personal data" (`packages/components/listener-filesystem/SPEC.md:69`). Every listener's manifest describes `traced` with "Name only what a trace is found by, never personal data" (such as `packages/components/listener-http/manifest.yaml:32`, and the same line in the other nine listeners' and in the app's, `packages/components/app/manifest.yaml:239`).

### 2.2 Values already on spans

The rule isn't absolute today. What describes the work holds values of the event:

- `url.path` on the HTTP listener's span, with the values of its path parameters, such as `/orders/3` (`packages/components/listener-http/src/HttpListener.ts:895`).
- `url.full` on the HTTP connector's, without its query string, with the same values (`packages/components/connector-http/src/index.ts:377`, built at `:294-295`).
- `db.query.text`, the SQL as the script writes it, whose values are sent apart (`packages/components/connector-mysql/src/MysqlConnector.ts:785`).
- `messaging.message.id` (`packages/components/listener-amqp/src/AmqpListener.ts:592`), an agent's `gen_ai.tool.call.id`, and a for-each item's `tessere.step.index` (`packages/components/workflow/src/Runner.ts:311`).
- The session values a listener's `traced` names (`HttpListener.ts:898`).

### 2.3 Values that already leak through errors

A span's status message is its error's message, whatever it holds: `fail` takes the error's `message` as it is (`packages/components/telemetry-otel/src/OpenTelemetry.ts:358-366`, `messageOf` at `:126-132`). Most messages describe the work, but some carry a value of the event:

- **The workflow's own.** A condition that gives neither `true` nor `false` fails with the value it gave, a string quoted (`packages/components/workflow/src/Runner.ts:89`, `describeValue` at `:111-119`); a `LogStep` whose message is empty does the same (`packages/components/workflow/src/Step/LogStep/index.ts:18`).
- **Other systems' errors** that a connector passes on, such as a remote service's error text, and errors of Node itself, such as a URL that can't be parsed, which holds the URL.

Nothing masks secrets in them, nor in any other attribute: a secret that reaches an error's message, or a URL, reaches the trace. The database connectors keep most values out of their own messages. MySQL's masks the values that its server quotes (`packages/components/connector-mysql/src/MysqlConnector.ts:199-201`). Postgres's masks the quoted values of an invalid value, class 22, as `"…"` and `'…'` (`packages/components/connector-postgres/src/PostgresConnector.ts:215-219`), and gives a constraint's error, class 23, with its server's message unmasked (`:221-222`): that message names the constraint, while the values that broke it are in the error's `detail`, which the connector doesn't use.

### 2.4 What there is to build on

- **A step's fields.** `StepStart.fields` (`packages/components/workflow/src/Context.ts:75-86`) are public fields that the runner puts on the step's `step.started` and on its span as `tessere.step.<name>`, such as the `case` a switch takes.
- **A connector built on another adds attributes.** `HttpCallOptions.spanAttributes` (`packages/components/connector-http/src/index.ts:97`) puts more attributes on each attempt's span, as the GraphQL and OpenAPI connectors do.
- **A tool call's attributes** reach the span of the run or call the tool starts under Core's `TOOL_CALL` (`packages/system/core/src/Telemetry.ts:351`).
- **Outcomes as attributes:** `tessere.condition` and `tessere.validator.passed` (`HttpListener.ts:999`, `:1351`).
- **The debug points already expose the values, masked.** Each component's SPEC has a Debugging section that says what its points expose (DBG-011); the `specs` step of `npm run lint` checks that the section is there (`packages/components/SPEC.md:63-73`). The HTTP listener's expose a route's `request`, a call's `params` and a responder's `response` (`packages/components/listener-http/SPEC.md:134-141`), and a connector call's points its `request` and `response` (`packages/system/core/SPEC.md:113-114`). The workflow masks what a schema marks `sensitive` in them as `‹sensitive›` (`packages/components/workflow/src/Debug.ts:34-60`), with `redact` (`packages/system/schema/src/Model.ts:195`) and `SENSITIVE_MASK` (`packages/system/core/src/Debugger.ts:209`), and the debug session masks each secret as `‹secret›` (DBG-014) with `Secrets` (`packages/components/debugger-dap/src/Secrets.ts:9-48`), which masks a value's strings, at any depth (`:33-47`), not its JSON text.
- **The events mask too.** `step.completed`, at `debug`, gives a step's output without what a schema marks `sensitive` (`packages/components/workflow/src/Runner.ts:249-261`).

## 3. The rule

Proposed for [section 3.1 of the specification](../../SPEC.md#31-what-a-component-is), after OBS-011. OBS-001 to OBS-011 are cited; OBS-012 is the first ID that nothing cites.

> - **OBS-012** (MUST) **What a span holds.** By default, a span MUST hold only what describes the work, as the OpenTelemetry proposal's OBS-007 says, and the session values a listener's `traced` list names (LSN-011). Beside them, a span MUST hold the values its block's `traced` map names (OBS-013), and, while the operator captures them, the values of the kinds the operator names (OBS-014). A span's status message MAY be an error's message that holds values the component doesn't control, such as another system's error text, with the script's secrets masked (OBS-015); a component's own messages MUST NOT hold a value of the event. Whatever the settings, a span MUST NOT hold: a value of `vars`, which no kind captures and no `traced` expression can read; a client's network address; the values of the headers `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `forwarded`, `x-forwarded-for`, `x-real-ip`, `x-api-key`, `api-key`, `x-auth-token`, `x-goog-api-key` and `ocp-apim-subscription-key`; the values of the query parameters `AWSAccessKeyId`, `Signature`, `sig`, `X-Goog-Signature`, `X-Amz-Signature`, `X-Amz-Credential`, `X-Amz-Security-Token`, `access_token`, `id_token`, `refresh_token`, `api_key`, `apikey`, `key`, `token`, `client_secret`, `code` and `password`, which are recorded as `REDACTED`, their keys kept; or a URL's user and password, which are recorded as `REDACTED:REDACTED`. Names of headers and query parameters MUST be matched in any case. A copy of one of these values that the script puts elsewhere, such as in a result or a response's body, isn't caught. A metric MUST NOT hold a value of an event (OBS-009 of the OpenTelemetry proposal), and an attribute's name MUST NOT hold one: the names of attributes come from the script and from the operator's settings.
> - **OBS-013** (MUST) **Values the script names.** Workflows, steps, agents, listeners, what is a route to a listener and an app's commands MUST take a `traced` map, whose entries are expressions, and MUST put each value it gives on the block's span, as `tessere.traced.<name>`, whenever telemetry is on and the span is recording, but MUST NOT evaluate it otherwise (OBS-006). A map is evaluated once the block's work is done, also when it failed, but not for a block whose condition is false, nor for a run whose parameters are refused. A value whose expression reads a value that a schema marks `sensitive` (WF-024), or may, MUST be recorded as `‹sensitive›`, whole. An expression that fails MUST add nothing, MUST NOT fail the block, and MUST be reported as a `warn` event of the component once for each block and name, and counted. `tessere validate` MUST refuse a `traced` expression that reads `vars` or a header of OBS-012, and MUST warn of one that reads a `sensitive` value.
> - **OBS-014** (MUST) **What the operator captures.** A distribution MUST let the operator name, for the whole service, the kinds of values its spans capture, and when: by default, on spans that failed or that their protocol refused, as each listener's SPEC names its refusals; or on every span. Nothing is captured unless the operator names a kind, and a kind that the distribution doesn't implement MUST fail the start. A component MUST capture only the values it already holds, MUST NOT read or copy a stream to capture it, and MUST build nothing for a capture that isn't on, or that the span doesn't qualify for.
> - **OBS-015** (MUST) **Masked at the source.** In a value that a span holds by `traced` or by capture, a component MUST mask what a schema marks `sensitive` as `‹sensitive›`. The engine MUST mask the value of each of the script's secrets as `‹secret›` wherever it appears in a string it records on a span: in every attribute, set when the span starts or after, in its status message, and in the causes of its error, as DBG-014 masks them for the debugger. What it doesn't catch MUST be said where it applies, in the user guide too: a value derived from a secret, such as a header of Basic authentication, a token signed with a secret, or one fetched at run time; a secret that another system's error text holds escaped, such as inside JSON; and the secrets of a service written in TypeScript, which has none from a script unless it gives them to the engine.
> - **OBS-016** (MUST) **Bounded.** A value that a span holds by `traced` or by capture MUST be cut to a size: a structured value by its structure, so that what remains is valid JSON that marks what was cut; a string at a character, with `…`; a number or a boolean is recorded as it is. A binary value MUST be recorded by its type and size. What a span captures MUST stay within a budget of attributes, which leaves room within the engine's attribute count limit, and of size, which keeps a batch of spans within what a Collector takes; what doesn't fit MUST be counted on the span.

**NFR-002 and OBS-007 change**, in words that can be met: no component puts a secret on a span, and the engine masks the script's secrets in every string it records, as text. OBS-015 names the gaps.

## 4. Values the script names

### 4.1 A `traced` map

A `traced` map gives a block's span values that the script names, each from an expression, as `tessere.traced.<name>`. The author decides what identifies the work and what is safe to record. On a workflow and on a step of `examples/hello-telemetry`:

```text
Workflow(order)
  Params
    id: integer
  Result
    outcome: "found" | "unknown"
    order?: any
  // On the span of each run: which order, and what stage it was at.
  traced
    order = {{ params.id }}
    stage = {{ state.order?.status }}
  Steps
    DataStep(order)
      resolver = {{ config.orders.find((order) => order.id === params.id) ?? null }}
    HaltStep(unknown)
      condition = {{ state.order === null }}
      resolver
        outcome = "unknown"
    ConnectorStep(stock)
      condition = {{ state.order.status === "awaiting stock" }}
      connector = @warehouse
      options
        method = "GET"
        path = "/stock/{{ state.order.id }}"
      // Which item the warehouse was asked for.
      traced
        item = {{ state.order.item }}
```

A step reads its own value under its id, as the steps after it do:

```text
ConnectorStep(ask)
  connector = @shop
  options
    method = "GET"
    path = "/orders/{{ state.id }}"
  traced
    status = {{ state.ask.status }}
```

And on a listener's block, a route:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
  traced = ["requestId"]
  Routes
    Route(order)
      method = "GET"
      path = "/orders/{id}"
      // A number, as the workflow's order is, also for a path the validator refuses.
      traced
        order = {{ Number(request.params.id) }}
      Handlers
        // ...
```

- **Where.** `Workflow`, every step type, `Agent`, every listener, what is a route to its listener, `Route`, `Schedule`, `Watcher`, GraphQL's `Query`, `Mutation` and `Field`, a Kafka or AMQP `Route`, an MCP tool, and the app's `Command`. Handlers, validators and responders don't take one: what they could name, the route's span can, and fewer places to look is better in an incident.
- **Names.** A name is a key of the map, without a dot, so that `tessere.traced.<name>` has one segment for it; `tessere validate` refuses a name with a dot. Names come from the script, so they are bounded.
- **One type for each name.** A trace view searches `tessere.traced.order = 3` as a number: a route that gave `"3"`, a string, wouldn't be found by it. So a name keeps one type across the blocks that give it, as `Number(request.params.id)` does above, and `tessere validate` warns where it can tell that two expressions of one name give different types, such as a path that a schema types as an integer and a literal string.
- **Values** are converted as LSN-011's session values are, by Core's `sessionAttributes` (`packages/system/core/src/Telemetry.ts:282-300`, with `telemetryValueOf` at `:239-271`): a string, a number or a boolean as it is, a list of one of them as a list, and anything else as its JSON text; undefined, null and `NaN` add nothing. A value whose expression reads a `sensitive` path is `‹sensitive›`, whole (section 6.3). Then its secrets are masked, and it is cut (sections 5.4 and 6.2).
- **The manifest.** Workflow's and the steps' `traced` is a shared definition in `$defs`, as `condition` is (`packages/components/workflow/manifest.yaml:12-17`), referred to by each step type: an object whose entries are run-time expressions.

### 4.2 The listener's list stays

The list, `traced = ["requestId"]`, keeps giving `tessere.session.<name>`, so nothing that reads those attributes breaks (OBS-008). On a listener, `traced` is a list or a map, by how it is written: a list of names of session values, as today, or a map of expressions. Its type is `[array, object]`, which CORE-029's profile allows and Redis's `fields` already has (`packages/components/connector-redis/manifest.yaml:195`), written as a block in `examples/hello-redis/index.test.tess:173`. Its `items` are names, which aren't expressions, and its `additionalProperties` are run-time expressions: the builder turns a property marked `expression: runtime` into a resolver (`packages/runtime/src/Builder.ts:462-464`), and gives each entry of an object the schema of its key, `additionalProperties` included (`:482-485`, `propertyOf` at `packages/system/manifest/src/Manifest.ts:488-496`). So the list stays literal names, and each entry of the map is a resolver. Phase 4 checks that `tessere validate` and completions handle both forms on one property, as they do for `fields`, before it relies on it. A map on a listener names its values itself: a session value it wants is `requestId = {{ session.requestId }}`, which gives `tessere.traced.requestId`.

### 4.3 When it is evaluated

- **Only while the span is recording,** so that neither telemetry that is off nor a trace that isn't sampled builds anything, as OBS-006 and the components SPEC ask of attributes set after a span starts (`packages/components/SPEC.md:50-61`).
- **Once the block's work is done,** before its span ends, in its block's scope: a workflow's reads `params` and `state`, as its `Result` does; a step's reads `params` and `state`, with its own value under its id, as the steps after it will read it, so that `state.ask.status` is the answer of `ConnectorStep(ask)`; a route's reads what its responders read, without `vars`, such as an HTTP route's `request`, `session` and `workflow` (`packages/components/listener-http/manifest.yaml:70-94`); a listener's reads its event's values, such as an HTTP listener's `request` or a schedule's `schedule`, and `session`. No scope of `traced` has `vars`. A step without an id, such as the step of a switch's case, has no value of its own to read: its owner's map reads it.
- **On failure, too,** with what there is: a step that failed has no value under its id, so `state.ask` is undefined, and `{{ state.ask?.status }}` gives nothing.
- **Not for a block whose condition is false.** It didn't run, so it has nothing to report, and its span ends at once (OBS-011).
- **Not for a run whose parameters are refused.** Its span starts before the check (`packages/components/workflow/src/index.ts:270-278`) and fails with `WORKFLOW_INVALID_PARAMS` (`:299-307`), but `params` doesn't hold what its `Params` promise, so expressions written against them would read the wrong shape. The run's caller names what identifies it, such as the route's `order`, and the operator's `params` kind captures what was refused (section 5.1).
- **On the request's path.** The expressions run before the span ends, so they add to the time a request takes, as any expression of the script does. They are cheap, as conditions are.

### 4.4 When it fails

An expression of `traced` that throws, such as `{{ state.order.item }}` when `state.order` is null, records nothing under its name. The component emits a `warn` event of its own, such as the workflow's `traced.failed`, with the block, the name and the error's message, the first time that block's name fails, and not again: a mistake shows once, without a record for each event. Every failure is counted in a metric, `tessere.traced.failures`, by `tessere.block.type`, `tessere.block.id` and `tessere.traced.name`, all of them the script's (OBS-009). The block's work isn't affected: `traced` describes the work, and must never change it.

### 4.5 Checks

- **`tessere validate` refuses** a `traced` expression that reads `vars`, which no scope of `traced` has, so that it is refused as any name out of scope is, or a header of OBS-012, such as `request.headers.authorization` or `request.headers["x-api-key"]`. The DSL has the paths an expression reads, from its engine's `check` (`packages/system/dsl/src/Validator.ts:1905`).
- **It warns** of a `traced` expression that reads a path that a schema marks `sensitive` (WF-024), such as `params.card` of a `Params` with `card: string, sensitive`, since it checks the paths against the shapes of `params` and `state` (`:1948-1977`). It is a warning, not an error: at run time the value is recorded as `‹sensitive›` (section 6.3), so the author sees that it is there and that it is masked. It warns too of an expression whose engine can't tell all it reads, in a scope that holds a `sensitive` value, which is masked the same way.
- **It warns of a name with two types,** where it can tell (section 4.1).
- **`tessere test` evaluates `traced`.** Tests don't start telemetry today: only `tessere run` and an app's run do (`packages/runtime/src/Runtime.ts:481`, `:583`). So a mistake in a `traced` expression would show only in production, as a warning. Recommended: `tessere test` gives components a Core `RecordingTelemetry` that is on and keeps nothing but the warnings of `traced`, and a test case whose run emits one fails, with the expression's place. The test component's SPEC says so.

## 5. What the operator captures

### 5.1 The kinds

`TESSERE_TELEMETRY_CAPTURE` is a comma-separated list of kinds, beside `TESSERE_TELEMETRY`, empty by default. What each kind captures is what the debug points already expose (DBG-011): the same values, by the same names, with the same masks, which each component's SPEC lists in its Debugging section and its Telemetry section will map to attributes. A component that adds a debug point adds what it captures in the same place.

| Kind         | What                                                                                                                                                                                                                     | Attributes                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params`     | A workflow's, an agent's or a command's parameters, also those that were refused, masked by their `Params`                                                                                                               | `tessere.params`, on the span of the run                                                                                                                                                                                                                                                                                                                                      |
| `results`    | Their result, masked by their `Result`, also one that its `Result` refused                                                                                                                                               | `tessere.result`                                                                                                                                                                                                                                                                                                                                                              |
| `outputs`    | A step's value, masked as `step.completed` masks it (`packages/components/workflow/src/Runner.ts:249-261`), also one that its `Result` refused                                                                           | `tessere.output`, on the step's span                                                                                                                                                                                                                                                                                                                                          |
| `calls`      | What a connector sent and got back, on its client span: headers by name (section 5.3), the query, a body, SQL parameters, a record's key, value and headers; an error's body, and the causes of the error it failed with | `http.request.header.<key>`, `http.response.header.<key>`; `url.full` with its query; `http.request.body.content`, `http.response.body.content`; `db.query.parameter.<key>`; `rpc.grpc.request.metadata.<key>`, `rpc.grpc.response.metadata.<key>`; `messaging.kafka.message.key`, `tessere.messaging.message.body`, `tessere.messaging.header.<key>`; `tessere.error.causes` |
| `requests`   | What a listener received and answered, on its event's span: headers by name, the query, the body, and the response's body                                                                                                | `http.request.header.<key>`, `http.response.header.<key>`, `url.query`, `http.request.body.content`, `http.response.body.content`; `rpc.grpc.request.metadata.<key>`, `rpc.grpc.response.metadata.<key>`; `graphql.document`, `tessere.graphql.variables`; `messaging.kafka.message.key`, `tessere.messaging.message.body`, `tessere.messaging.header.<key>`                  |
| `conditions` | Why a branch was taken: the values of the paths that a condition, a route's or a responder's condition, reads; a switch's value                                                                                          | `tessere.condition.reads`, the paths and their values as a JSON object; `tessere.switch.value` on a switch's span                                                                                                                                                                                                                                                             |
| `prompts`    | A model's messages and instructions, and the arguments and result of a tool call, an agent's or an MCP listener's; experimental, as the GenAI conventions are (OBS-008)                                                  | `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`                                                                                                                                                                                                                                      |
| `all`        | Every kind that the distribution implements                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                                                                               |

- **OpenTelemetry's names where it has them.** Headers are `http.request.header.<key>` and `http.response.header.<key>`, the name in lower case, the values as a list of strings ([HTTP spans](https://opentelemetry.io/docs/specs/semconv/http/http-spans/)). Bodies are `http.request.body.content` and `http.response.body.content`, in development, which instrumentations "MUST NOT capture by default" (the same page). SQL parameters are `db.query.parameter.<key>`, by name or by their index from 0, in development, which instrumentations "SHOULD NOT capture by default since values may contain PII" ([database attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/db/)). Tools' arguments and results are opt-in, and "may contain sensitive information" ([execute tool](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md)), as are a model's messages, which instrumentations "SHOULD NOT capture by default" ([the GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/README.md)). Where they have none, the name is Tessere's: the messaging conventions have no attribute for a message's body or headers, only its size ([messaging attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/messaging/)).
- **The conventions' version each component follows.** A name is part of a component's public interface (OBS-008), so a component captures under the names of the conventions it already follows. The gRPC components record `rpc.system`, `rpc.service` and `rpc.grpc.status_code` (`packages/components/listener-grpc/src/GrpcListener.ts:496-498`, `:563`), which today's conventions deprecate, and the Kafka listener `messaging.kafka.offset` (`packages/components/listener-kafka/src/KafkaListener.ts:731`). So gRPC's metadata is `rpc.grpc.request.metadata.<key>` and `rpc.grpc.response.metadata.<key>`, and a Kafka record's key `messaging.kafka.message.key`. Today's conventions name them `rpc.request.header.<key>`, `rpc.response.header.<key>` and `rpc.response.trailer.<key>` ([RPC attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/rpc/)), and `kafka.message.key` ([messaging attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/messaging/)); they move with the rest of each component's attributes, when it moves to those conventions, a breaking change.
- **The query.** The conventions give the query of a server span as `url.query`, and of a client span inside `url.full` ([HTTP spans](https://opentelemetry.io/docs/specs/semconv/http/http-spans/)), with the values of signature parameters replaced by `REDACTED`, keys kept, and a URL's user and password by `REDACTED:REDACTED` ([URL attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/)). The conventions match the keys in their case; OBS-012 matches them in any case, and names more. So `requests` adds `url.query`, and `calls` gives `url.full` with its query, where today it has none (`packages/components/connector-http/src/index.ts:294-295`).
- **Values as JSON text.** The conventions ask for a body as the text it was, and for messages and tools' arguments as structured values, AnyValue. A component holds a body parsed, such as the HTTP connector, which reads it in full and parses JSON (`packages/components/connector-http/src/index.ts:47-56`, `packages/components/connector-http/src/util.ts:141-155`), and masking needs the parsed value (section 5.4). A span's attribute in Core's contract is a primitive or a list of them (`packages/system/core/src/Telemetry.ts:8`). So a value that isn't a string is recorded as its JSON text, which the conventions' readers show as text.
- **A switch's value** goes beside `StepStart.fields`, not in them: fields go on `step.started` too (`packages/components/workflow/src/Context.ts:79-83`), which the app log writes, and a captured value must not. `StepStart` gains `captured`, which only the span takes. Its attribute is `tessere.switch.value`, outside `tessere.step.*`, where a step type's fields are.
- **The causes of an error.** An error that wraps another hides it: the HTTP connector's `HttpConnectorRequestError` holds the failure it reports as `reason` (`packages/components/connector-http/src/index.ts:175-186`), and Node's `fetch failed` holds its own `cause`. `tessere.error.causes` lists the messages of the chain, outermost first, on the client span where the call failed.
- **`conditions` uses the paths an expression reads** (section 6.3). The values are read again from the context after the condition is evaluated, masked by the schema of their path, and a path of `vars` or of a header of OBS-012 is recorded with the value `REDACTED`. A path that the engine can't follow is left out.
- **`prompts` is one switch.** OpenTelemetry's GenAI conventions name `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`, with modes for spans and events ([the GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/README.md)). Tessere doesn't honour it: one setting decides what a Tessere span captures. The engine warns at start when it is set (section 5.3), and the reference says so.

### 5.2 When

`TESSERE_TELEMETRY_CAPTURE_WHEN` is `failed`, the default, or `always`.

- **`failed`** captures on a span that failed, and on one that its protocol refused. Each listener's SPEC names what its protocol refuses, and which spans that marks: an HTTP or OpenAPI request answered with a 4xx, its route's span, and a validator's that refused it; a Kafka or AMQP message that a route rejects; a gRPC call answered with a status that is the client's fault, such as `INVALID_ARGUMENT` or `NOT_FOUND`; a GraphQL response with an error of the client's, such as one a variable causes; an MCP tool's result with `isError`; a SOAP `Client` fault; an app's command that refuses its arguments. That is the lowest exposure: a request that succeeds stays lean, and the detail is there for what went wrong. A refusal is included because it is where a caller and a service disagree, and that is an incident too. An event that no route takes is captured only under `always`: on a public port, anyone can send those (section 7.4).
- **`always`** captures on every span. It is for a test environment, or for a service whose traces stay with its owners.
- **The span decides when it ends.** A component holds the values it already has until its span ends, such as the parameters of a run or a step's value, and the span builds, masks and records them only if it qualifies. An ended span can't change, so whether it qualifies is known only from its own outcome, not from its trace's: a step that succeeded before a later one failed carries no payload under `failed` (section 7.3).

### 5.3 Settings

- **Unknown kinds are refused when the service starts,** as a switch that isn't `true` or `false` is (TOTEL-001, `packages/components/telemetry-otel/src/OpenTelemetry.ts:157-172`), so that a typo, such as `param`, doesn't silently capture nothing. A kind is known once a phase implements it (section 10), so a kind of a later phase is refused as unknown until then, and `all` is every kind of the distribution's version: a release that adds a kind extends it, and its changelog says so. A `WHEN` that is neither `failed` nor `always` is refused too.
- **`TESSERE_TELEMETRY_CAPTURE_HEADERS`** names the headers that `calls` and `requests` capture, comma-separated, in any case. One list, for both sides and both directions: a header the operator wants, such as `x-request-id` or `content-type`, is wanted wherever it appears, and one list is one place to review. Java's agent has four, one for each side and direction ([HTTP instrumentation](https://opentelemetry.io/docs/zero-code/java/agent/instrumentation/http/)); Datadog's `DD_TRACE_HEADER_TAGS` has one ([Node.js configuration](https://docs.datadoghq.com/tracing/trace_collection/library_config/nodejs/)). Without it, no header is captured. The same list names gRPC's metadata and a Kafka or AMQP message's headers.
- **Credential headers are never captured,** even when the list names them: those of OBS-012, which hold credentials, such as `authorization`, `cookie` and `x-api-key`, or a client's address, such as `forwarded` and `x-forwarded-for`. Their values are often derived from a secret, which masking doesn't catch (OBS-015). Python's instrumentations leave that to a setting the operator fills, `OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_SANITIZE_FIELDS`, which replaces a value with `[REDACTED]` ([Flask instrumentation](https://opentelemetry-python-contrib.readthedocs.io/en/latest/instrumentation/flask/flask.html)); Tessere fixes the list, so that nobody has to remember it.
- **Where they are read.** The Standard Distribution passes them to the engine as it passes the switch, from the environment, in its `services.yaml` (`packages/tessere/services.yaml:102-104`), and so do the CLI Distribution's (`packages/tessere-cli/services.yaml:98`) and `packages/qa`'s (`packages/qa/services.yaml:107`). Its Docker script passes every variable of the environment to the container already (`packages/tessere/docker/tessere:140-149`), so it needs no change. A service in TypeScript gives them to the engine's constructor, through `OpenTelemetryOptions` (`packages/components/telemetry-otel/src/OpenTelemetry.ts:53`, `:546`), since `Tessere.create` takes the provider as it is built (`packages/framework/src/Tessere.ts:42-48`), and gives it its secrets there too.
- **Audit.** The engine writes what it exports, and where, to the system log when it starts (`ITelemetryProvider.start`, `packages/system/core/src/Telemetry.ts:186-190`); that record names the kinds it captures, `WHEN` and the headers, so that the service's log says what its traces hold. It warns when a capture setting is set while telemetry is off, since nothing is then captured, and when `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` is set, since Tessere ignores it.

### 5.4 Size and volume

- **Only what a component already holds.** Capture never reads or copies a stream for telemetry: not an HTTP response that a step streams on, server-sent events, a model's answer as it streams, nor a file. A stream is recorded by what the component knows of it, such as its content type, or not at all. The conventions ask the same: an instrumentation must not "change stream position or close the body stream" ([HTTP spans](https://opentelemetry.io/docs/specs/semconv/http/http-spans/)).
- **A binary value** is recorded as its content type and size, such as `‹binary application/pdf, 48213 bytes›`.
- **Masked before it is written.** Secrets are masked in the value, at any depth, as `Secrets.deep` does (`packages/components/debugger-dap/src/Secrets.ts:33-47`), and then the value is written as JSON: JSON escapes a secret that holds a quote or a backslash, which masking the text would then miss.
- **Cut by structure.** A structured value is cut so that its text stays valid JSON: a long string in it ends with `…`, a list with `"… 120 more"` as its last item, an object with `"…": "8 more"` as its last entry. A string on its own is cut at a character, with `…`; a number or a boolean is recorded as it is. The limit is 4096 characters a value, or `OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT` (or `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT`) if it is smaller, which the engine already reads (`packages/components/telemetry-otel/src/Configuration.ts:240-252`), since the SDK would cut the text where it falls, leaving JSON that doesn't parse. OpenTelemetry's own limit has no default ([attribute limits](https://opentelemetry.io/docs/specs/otel/common/#attribute-limits)).
- **A budget for each span.** The SDK keeps 128 attributes a span by default, `OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT`, which the engine reads, and drops the rest ([attribute limits](https://opentelemetry.io/docs/specs/otel/common/#attribute-limits)). A span captures at most 32 attributes, or fewer if the limit, less the attributes the span already has, leaves fewer, and at most 32 KiB of text. The HTTP listener's span, the fullest, has at most 19 of its own with one session value: 13 when it starts (`packages/components/listener-http/src/HttpListener.ts:887-901`), the handle's `tessere.component.type` and `tessere.component.id` (`packages/components/telemetry-otel/src/OpenTelemetry.ts:561-562`), and later its status and handler (`HttpListener.ts:1033-1035`), `tessere.outcome` (`:698`) and `error.type`. So 32 more fit within 128. A batch of spans is 512 by default ([`OTEL_BSP_MAX_EXPORT_BATCH_SIZE`](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#batch-span-processor)): at 32 KiB each, 16 MiB, below the 20 MiB a Collector takes in one request over HTTP by default ([`max_request_body_size`](https://github.com/open-telemetry/opentelemetry-collector/blob/main/config/confighttp/README.md)). What doesn't fit the budget is left out, the first captured kept first, and `tessere.capture.dropped` gives how many were left out.

### 5.5 Sampling

- **Head sampling keeps or drops a trace's detail with the trace.** A span that isn't sampled isn't recording, so it builds nothing.
- **A caller's `traceparent` now decides more.** A caller that sends a sampled trace context makes a service record its request's spans (the OpenTelemetry proposal's section 3.11); under `always`, it also makes the service capture its payloads. That makes the open question of a listener that starts a trace of its own on a public port, linked to the caller's, more pressing (section 11).
- **Tail sampling keeps every failure.** A Collector that keeps traces with an error, as most policies do, keeps exactly the spans `failed` captures. Under `always`, every payload goes to the Collector before it decides (section 7.2).

### 5.6 Logs

At `debug`, `step.completed` already exports a step's output, with the ids of its span, through `sink-otel` (`packages/components/workflow/src/Runner.ts:252-261`). Events leave out what a schema marks `sensitive` (`redact` without a mask, `packages/system/schema/src/Model.ts:187-201`), while capture masks it, so that a reader sees that it was there. With both on, the same data is exported twice, which the user guide says. Neither is a reason to turn the other off: the log is for a service's own records, a trace for the request across services.

## 6. Mechanics in Core and the engine

### 6.1 The contract

The new members are optional, so that a distribution's own provider, which implements `ITelemetryProvider` (CORE-047), keeps working without them. Components call them through Core's helpers, which fall back when a handle or a span lacks them:

```ts
// packages/system/core/src/Telemetry.ts (sketch)
/** A kind of value that the operator captures (OBS-014). */
export type CaptureKind = 'params' | 'results' | 'outputs' | 'calls' | 'requests' | 'conditions' | 'prompts';

export interface ITelemetry {
  // ...
  /** Whether telemetry is on, and the operator captures values of this kind. */
  captures?(kind: CaptureKind): boolean;
}

export interface ISpan {
  // ...
  /**
   * Values of a kind, by attribute name, which the span builds, masks, cuts
   * and records when it ends, if the operator captures the kind and the span
   * qualifies: it failed or was refused, under `failed`; always, under
   * `always`. Otherwise `values` is never called.
   */
  capture?(kind: CaptureKind, values: () => Readonly<Record<string, unknown>>): void;
  /** Values the script names (OBS-013), masked and cut, recorded now. */
  traced?(values: Readonly<Record<string, unknown>>): void;
  /** Marks the span refused by its protocol, which `failed` captures as a failure. */
  refuse?(): void;
}

/** False for a handle without `captures`. */
export function captures(telemetry: ITelemetry, kind: CaptureKind): boolean;
/** Nothing for a span without `capture`. */
export function capture(span: ISpan, kind: CaptureKind, values: () => Readonly<Record<string, unknown>>): void;
/** Nothing for a span without `traced`. */
export function traced(span: ISpan, values: Readonly<Record<string, unknown>>): void;
/** Nothing for a span without `refuse`. */
export function refuse(span: ISpan): void;
```

- **A provider without them records no values,** rather than record them unmasked, since only the engine has the secrets. The runtime warns at start, once, when the distribution's provider lacks `captures` and a capture setting is set, or the script has a `traced` map.
- **The component masks by schema, the engine by secret.** Only the component knows the schemas of what it holds, so the function it gives `capture` returns values already masked as `‹sensitive›`, as its debug points do. The engine masks secrets, writes JSON, cuts and keeps to the budget, with a helper of Core's, so that every engine does it alike.
- **A component checks `captures(telemetry, kind)`** before it keeps anything for a kind, and `span.isRecording()` before it calls `capture`, so that nothing is held, nor any closure made, while capture is off or the trace isn't sampled.
- **`RecordingTelemetry`**, Core's, takes the capture settings, and counts the functions it calls, so that a component's tests check that nothing is built while capture is off, as they check OBS-006 with `new RecordingTelemetry(false)` today (`packages/components/SPEC.md:61`).

### 6.2 Secrets move to Core

`Secrets` (`packages/components/debugger-dap/src/Secrets.ts`) moves to Core, so that the engine masks as the debug session does, and the debug session imports it from there.

- **A live getter.** Telemetry starts before the build, so that what components do while they are built is traced too (`packages/runtime/src/Runtime.ts:476-484`, FW-017), but the builder collects the secrets as it reads them (`packages/runtime/src/Builder.ts:222`, `:678-680`). `TelemetryService`, which `start` gets (`packages/system/core/src/Telemetry.ts:164-175`), gains an optional `secrets`, a getter of those read so far, as the debug session already has one (`packages/runtime/src/Runtime.ts:786-788`). A provider that ignores it keeps working.
- **Every string the engine records is masked:** the attributes a span starts with and those set after it, a list's items included, its status message, and the causes of its error, whether capture is on or not. That closes the leak of section 2.3 for secrets.
- **No minimum length.** A secret is masked whatever its length: a minimum would leave exactly the secrets it skips in clear. A short secret masks more than it should, which makes a recorded value harder to read, never less safe; the runtime warns at start of a secret shorter than 8 characters.

### 6.3 Resolvers carry what they read

`traced`'s masking by schema, the checks of section 4.5 and the `conditions` kind need to know, at run time, the paths an expression reads. A resolver knows its expression and its place (`IResolver.origin`, `packages/system/core/src/Resolver.ts:28`, set at `packages/runtime/src/Builder.ts:532`), but not what it reads. `ResolverOrigin` gains `reads` and `readsComplete`, from the expression engine's `check` (`packages/system/core/src/Expression.ts:19-31`), which the builder calls once for each expression of the script when it builds; today it calls `check` only for a partial config (`Builder.ts:614`).

A `traced` value is `‹sensitive›`, whole, when one of the paths its expression reads is, or is inside, a value that a schema marks `sensitive`, or when its engine can't tell all it reads, `readsComplete` false, and its scope holds a `sensitive` value. The component knows the schemas of its scope, `Params`, the steps' `Result`s, a listener's request, and checks the paths once, when the block's span is first recorded, as it builds its name once.

### 6.4 The components SPEC

The Telemetry section (`packages/components/SPEC.md:36-61`) gains a rule beside "It builds the name and attributes once" (`:42`): values that change with each event, `traced` and captured ones, are never part of the name or of the attributes built once; they are set after the span starts, under `isRecording()`, through Core's `traced` and `capture`. Each component's SPEC gains, in its Telemetry section, the attributes each kind captures, and, for a listener, what its protocol refuses (section 5.2); its Debugging section doesn't change, since the values are the same.

### 6.5 Gaps that carry over

What has no schema can't be masked by one: a step without a `Result`, one with `Result: any`, such as `Workflow(customer)`'s (`examples/hello-telemetry/index.tess:147`), a listener's `request` without a schema, a connector's response, a switch's value. These are captured with the script's secrets masked and nothing else, as the debugger shows them (DBG-014). The user guide says so, and that a `Result` that marks what is `sensitive` is how to keep it off.

## 7. What it costs

### 7.1 On a span

`traced` costs an expression's evaluation for each name, at the end of each block that has one, while telemetry is on: about what a condition costs. Capture under `failed` costs nothing for a span that succeeds but the closure a component keeps, and for a span that fails, a copy of its values to mask them, their JSON, and the attributes. Under `always`, that is every span. Masking every string attribute costs a search for each secret in each string the engine records, which the script's few secrets keep small.

### 7.2 Volume

The example records 235 spans a minute: ten runs answered with 200, of 20 spans each, the 404's 17 and the 500's 18 ([the proposal for traces that mirror the script, section 7.4](traces-mirror-script.md#74-volume), `docs/proposals/traces-mirror-script.md:520-526`). Under `failed`, the minute gains seven captured attributes: the five of the 500 of section 1 and the two of the 404. Under `always`, it gains a value for each run, step and call. Elsewhere, what multiplies it:

- **A for-each step** captures each item's run, with its output: a list of 1000 items gives 1000 outputs, each within the budget, and the batch holds 2048 spans before it drops ([`OTEL_BSP_MAX_QUEUE_SIZE`](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#batch-span-processor)).
- **Retries** capture each attempt's request and response.
- **GraphQL** merges a field's items into one span (OBS-011), whose capture holds the first items within the budget.
- **Tail sampling with `always`** ships every payload to the Collector, to be dropped there for the traces it doesn't keep: the network and the Collector's memory pay for traces nobody reads. `failed` with tail sampling costs least.
- **Backends charge by volume**, and some by attribute size, and keep traces for weeks. A team that turns on `always` in production should know its retention and who can read it.

### 7.3 What `failed` doesn't show

A span qualifies by its own outcome, since an ended span can't change. So under `failed`:

- **The steps that succeeded before a failure** carry no output. In the 500, `DataStep(order)` found the order, and its value isn't on its span. The workflow's span, which fails, carries its `params`, and `traced` names what matters, such as `stage = {{ state.order?.status }}`.
- **A condition that was false** never fails, so `conditions` shows it only under `always`. Its result is on the span anyway, `tessere.condition`, and `traced` can name what it read.

That is the trade the user chose: lean spans for what succeeds, with the script naming the few values that always matter.

### 7.4 Risk

- **Personal data in traces.** Capture puts it in traces, which leave the service, as logs at `debug` already do. The mitigations are the rule's: off by default, by kind, `failed` by default, masked at the source, never `vars`, credentials or a client's address, and bounded. What remains is the operator's responsibility, and the user guide says what to check before turning it on: who reads the traces, how long they are kept, and whether the Collector's `redaction` processor should mask or hash more, by key or by pattern ([redaction processor](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/redactionprocessor/README.md), beta for traces).
- **Refusals are the client's to cause.** Under `failed`, a request that a listener refuses, such as one answered with a 4xx, is captured with its body. On a public port, anyone can send as many as they like, each up to the span's budget: the volume of what is captured is theirs to choose. Head sampling bounds it, as it bounds spans, and so does a smaller budget. An event that no route takes is captured only under `always` (section 5.2), so a scan of a port's paths captures nothing.

## 8. Alternatives considered

- **Leave it to the Collector.** Record everything and let the `redaction` processor take out what shouldn't leave. Rejected: the data would leave the process first, and the Collector knows neither the script's schemas nor its secrets. It stays a second line.
- **A list of attributes for each component**, such as `TESSERE_TELEMETRY_CAPTURE_HTTP_CONNECTOR=body`. Rejected: an operator thinks in what a request carried and what a call got back, not in components; a distribution has dozens of them, and each list would need its own masks. Kinds that follow the debug points reuse the values and masks each component's SPEC already gives in its Debugging section.
- **Payloads as log records, not on spans.** OpenTelemetry is moving events from spans to log records ([the OpenTelemetry proposal's section 3.9](opentelemetry.md#39-span-events-are-being-deprecated)), and the GenAI conventions allow content on events. Rejected for now: an operator in an incident reads the trace, and a span's attributes are where a trace view shows them; logs at `debug` already carry outputs for those who want them there. If spans grow too big, this is the way out (section 11).
- **Only `traced`, no capture.** The author names what matters, and nothing else is ever recorded. Rejected: the author can't foresee every incident, and the detail of a failed call, what the other system answered, is exactly what nobody names in advance.
- **Only capture, no `traced`.** Rejected: identifiers matter on every request, also those that succeed, for finding a trace from a customer's complaint, and capturing `always` to have them records everything else too.
- **Capture by the trace's outcome**, so that every span of a failed request carries its detail. Not possible in the process: a span that ended has been handed to the exporter, and can't change. A Collector's tail sampling with `always` gives it, at the cost of section 7.2.
- **Required members of the contract.** Simpler for components, but a distribution's own provider would no longer build, a breaking change of Core (CORE-047). Optional members with Core's helpers keep it working, recording no values.
- **A setting for each workflow or listener**, such as `capture = ["params"]` in the script. Left as an open question: the operator's setting applies to the whole service, which is simpler to reason about and to audit.
- **Hashing identifiers** instead of recording them, as the redaction processor can with HMAC. Left as an open question.
- **A separate `traceValues` name for the listener's map.** Not needed if one property can be a list or a map (section 4.2), which keeps one word for one idea; it is the fallback if phase 4 finds the DSL can't check both forms.

## 9. What changes in the specification

**[`SPEC.md`](../../SPEC.md):**

- OBS-012 to OBS-016 in section 3.1 (section 3).
- **LSN-011** (`:499`): `traced` is a list or a map; the map gives `tessere.traced.<name>` (OBS-013). Its sentence "A component MUST NOT put any other value of a session on a span" keeps holding for the session's values, which only the list, or an expression of the map, puts on a span.
- **NFR-002** (`:1500`): secrets MUST NOT appear in logs, traces or error responses; what isn't caught is OBS-015's.
- **Appendix B** (`:1480`) gains two rows: "All components | Values that the script names in `traced`, and the kinds the operator captures, off by default, on failed or refused spans by default, masked and bounded | OBS-012 to OBS-016"; and "The engine ([`@tessere/telemetry-otel`](../../packages/components/telemetry-otel/SPEC.md)), through the distribution's `services.yaml` | The capture settings, `TESSERE_TELEMETRY_CAPTURE`, `TESSERE_TELEMETRY_CAPTURE_WHEN` and `TESSERE_TELEMETRY_CAPTURE_HEADERS`, and the masking of secrets in all a span records | OBS-014, OBS-015".
- **WF-024** (`packages/components/workflow/SPEC.md:50`): what is `sensitive` is masked in traces too.

**[The draft OpenTelemetry proposal](opentelemetry.md):** its sections 3.11 and 11, and OBS-007 in section 16, point here; they are amended in the same pull request, as pull request #559 amended them for the traces that mirror the script. On acceptance: OBS-007 becomes what a span holds by default; OBS-009 is kept as it is, no value on a metric; OBS-010 (`docs/proposals/opentelemetry.md:798`) gains the attributes each kind captures, and what each listener refuses; and its open question on trust in an incoming trace (section 15, `:781`) gains the reason of section 5.5.

**[`packages/components/SPEC.md`](../../packages/components/SPEC.md#telemetry):** its Telemetry section, as section 6.4 says. Each component's SPEC changes in its phase: its Telemetry section, and the bans of section 2.1 (`packages/components/listener-http/SPEC.md:163`, `packages/components/connector-filesystem/SPEC.md:42`, `packages/components/listener-filesystem/SPEC.md:69`), which become "by default".

**[The core SPEC](../../packages/system/core/SPEC.md):** section 6 gains `CaptureKind`, the optional `captures`, `capture`, `traced` and `refuse`, their helpers, and the helper that masks, writes and cuts a value; `Secrets`; `TelemetryService.secrets`; `ResolverOrigin.reads`; `RecordingTelemetry`'s capture settings.

**[The DSL SPEC](../../packages/system/dsl/SPEC.md):** a `traced` name with a dot is an error; a `traced` expression that reads `vars` or a header of OBS-012 is an error, and one that reads a `sensitive` value, or a name given two types, a warning.

**[The test component's SPEC](../../packages/components/test/SPEC.md):** `tessere test` evaluates `traced`, and a case whose run warns of one fails (section 4.5).

**[The engine's SPEC](../../packages/components/telemetry-otel/SPEC.md):** its section 2, The switch, gains the capture settings beside TOTEL-001, and the warnings of section 5.3; its section 6, Recording, the masking of every string, the cutting and the budget.

**The distributions:** the capture settings among the engine's arguments in `packages/tessere/services.yaml`, `packages/tessere-cli/services.yaml` and `packages/qa/services.yaml`.

**The manifests:** `traced` in the workflow's `$defs`, on `Workflow` and every step type; on every listener as a list or a map, with a description that no longer says "never personal data" but "what the trace is found by, or explains it"; on the route-like blocks; on the app's `Command`; on `Agent`.

**The docs, the skill and the example:**

- [`docs/user-guide.md`](../user-guide.md): "What a trace never holds" (`:3719`) becomes what a trace holds by default, and what the script and the operator add; `traced` (`:3531-3542`) gains the map; a section on capturing for an incident, with the risks of section 7.4 and the gaps of OBS-015.
- [`docs/reference.md`](../reference.md): the settings beside `TESSERE_TELEMETRY` (`:226`) and in Telemetry (`:7085`); the kinds and their attributes under Spans (`:7110`).
- The agent skill's chapters that describe `traced`, those of the app and the ten listeners (such as `packages/components/listener-http/skill/chapter.markdown`), and the workflow's, with the `.tess` files beside them that their fences quote.
- [`examples/hello-telemetry`](../../examples/hello-telemetry/README.md): the `traced` maps of section 4.1 in its `index.tess`, and the capture settings and the trace of section 1 in its README.

**Changesets.** No change is breaking: nothing that a script writes or a span carries today changes, and Core's new members are optional. Phase 1 adds public API to Core, `Secrets` and `TelemetryService.secrets`, so it is a `minor` for `@tessere/core`, and a `patch`, a fix, for `@tessere/telemetry-otel`, `@tessere/runtime`, `@tessere/debugger-dap` and `@tessere/workflow`. Every later phase is a `minor` for each package that gains `traced` or a kind.

**Related:** [OQ-20](../../SPEC.md#oq-20-app-log-fields-and-guardrails), the guardrails of the app log, which asks how the logger recognizes values that must not be logged; masking secrets in Core answers part of it for traces.

## 10. Phases

One ticket and one pull request each, with its docs, its components' SPECs, the reference, the skill's chapters and the example where they apply, and its changeset.

| Phase                                    | Core gains                                                                                                                                                     | Kinds accepted after it        | Settings after it                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------ |
| 1. Secrets masked in what a span records | `Secrets`, `TelemetryService.secrets`                                                                                                                          | None                           | None                                 |
| 2. Workflows and steps                   | `CaptureKind`, `captures`, `capture`, `traced`, their helpers, the masking and cutting helper, `ResolverOrigin.reads`, `RecordingTelemetry`'s capture settings | `params`, `results`, `outputs` | `CAPTURE`, `CAPTURE_WHEN`            |
| 3. Connectors                            |                                                                                                                                                                | and `calls`                    | and `CAPTURE_HEADERS`                |
| 4. Listeners and the app's commands      | `refuse` and its helper                                                                                                                                        | and `requests`                 | The same; the headers apply to these |
| 5. Agents and models                     |                                                                                                                                                                | and `prompts`                  | The same                             |
| 6. Conditions                            |                                                                                                                                                                | and `conditions`               | The same                             |

1. **Secrets masked in what a span records.** `Secrets` and the live getter in Core and the runtime; the engine masks the script's secrets in every string attribute, a span's starting attributes and those set after, and in every status message; the workflow's own messages stop holding values: `StepConditionError` (`packages/components/workflow/src/Runner.ts:89`) and `LogStep`'s error (`packages/components/workflow/src/Step/LogStep/index.ts:18`) say what kind of value they got, such as "text", not the value. A fix of today's leak (section 2.3), which ships first, whatever else is decided.
2. **Workflows and steps.** The settings, `WHEN`, the contract of section 6.1, the masking and cutting, resolvers that carry what they read (section 6.3), the kinds `params`, `results` and `outputs` of workflows and steps, and `traced` on `Workflow` and every step type, with the checks of section 4.5 and `tessere test`. Workflows only fail or don't, so `refuse` waits for phase 4.
3. **Connectors.** `calls`, `CAPTURE_HEADERS` and its fixed list, the query's redaction, and `tessere.error.causes`.
4. **Listeners and the app's commands.** `requests`; `refuse`, for what each listener's protocol refuses (section 5.2); `traced` on listeners, as a list or a map (section 4.2), on what is a route to them, and on the app's `Command`, with LSN-011; and the `params` and `results` of a command.
5. **Agents and models.** `prompts`, with the arguments and results of tool calls, an agent's and an MCP listener's; an agent's `params` and `results`; and `traced` on `Agent`.
6. **Conditions.** `conditions` on every block that has a condition, and a switch's value, on the reads of phase 2.

## 11. Open questions

- **Narrowing capture** to some workflows or listeners, by the operator, or in the script (section 8).
- **Hashing identifiers** with HMAC, so that a trace can be found by a customer's id without holding it, as the Collector's redaction processor can.
- **Payloads as log-based events**, if spans grow too big for backends (section 8).
- **`traced` values on log records**, as a listener's session values reach them through the layout (SOTEL-008), so that a request's records can be found by its order too.
- **A trace of its own on a public port.** The OpenTelemetry proposal's question, whether a listener should start a trace of its own, linked to a caller's, is more pressing now that a caller's sampled `traceparent` can make a service capture its payloads under `always` (section 5.5).
