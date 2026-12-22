# Proposal: Detail in traces

Status: proposed, 2026-12-21, and implemented in all six phases on 2026-12-22 ([#579](https://github.com/TessereHQ/tessere/pull/579) to [#584](https://github.com/TessereHQ/tessere/pull/584)); `SPEC.md` holds OBS-012 to OBS-016. **Amended on 2026-12-22** by [section 12](#12-amendment-telemetry-and-the-session), which isn't implemented yet: a block's values are written in `Telemetry`, a block that Tessere owns, and go on its span as `tessere.telemetry.<name>`, rather than in a `traced` property that each manifest declares; and the session's values go on every span of its run and every exported record, so that a listener no longer names them. The sections it changes say so where they start. The scripts here are written in `text` fences, which nothing validates; those of sections 1 to 11 are written as implemented, before the amendment.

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
12. [Amendment: `Telemetry` and the session](#12-amendment-telemetry-and-the-session)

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

**Amended** ([section 12](#12-amendment-telemetry-and-the-session)): the map is written as `Telemetry`, a block of Tessere's, whose values go on the span as `tessere.telemetry.<name>`, and the session's values go on every span of its run and every exported record without being named, so that a listener's `traced` list is gone.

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

**Amended** ([section 12.7](#127-what-changes-in-the-specification)): OBS-012's "the session values a listener's `traced` list names" becomes the session's id and values, which go on every span of its run and every exported record (OBS-017); OBS-013's `traced` map becomes the `Telemetry` block (CORE-056), whose values are `tessere.telemetry.<name>`, and its sentences on the session move to OBS-017; OBS-015 and OBS-016 cover the session's values too; and Appendix B gains their row.

**NFR-002 and OBS-007 change**, in words that can be met: no component puts a secret on a span, and the engine masks the script's secrets in every string it records, as text. OBS-015 names the gaps.

## 4. Values the script names

### 4.1 A `traced` map

**Amended** ([section 12.3](#123-telemetry-a-block-of-tesseres)): the map is written as a block, `Telemetry`, as `Session` is, its values go on the span as `tessere.telemetry.<name>`, and no manifest declares it: the manifest system gives it to the types that mark it. Where, names, types, values and scopes stay as this section gives them; the manifest bullet below is superseded.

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
- **Values** are converted as LSN-011's session values are, by Core's `sessionAttributes` (`packages/system/core/src/Telemetry.ts:407-425`, with `telemetryValueOf` at `:358-397`): a string, a number or a boolean as it is, a list of one of them as a list, and anything else as its JSON text; undefined, null and `NaN` add nothing. A value whose expression reads a `sensitive` path is `‹sensitive›`, whole (section 6.3). Then its secrets are masked, and it is cut (sections 5.4 and 6.2).
- **The manifest.** Workflow's and the steps' `traced` is a shared definition in `$defs`, as `condition` is (`packages/components/workflow/manifest.yaml:12-17`), referred to by each step type: an object whose entries are run-time expressions.

### 4.2 The listener's list stays

**Amended** ([section 12](#12-amendment-telemetry-and-the-session)): superseded. The list is removed, since the session's values go on every span of its run (section 12.4), and the map is a block, `Telemetry` (section 12.3); `traced` means nothing to Tessere any more. `tessere validate` refuses the list with a message that says so (DSL-141).

The list, `traced = ["requestId"]`, keeps giving `tessere.session.<name>`, so nothing that reads those attributes breaks (OBS-008). On a listener, `traced` is a list or a map, by how it is written: a list of names of session values, as today, or a map of expressions. Its type is `[array, object]`, which CORE-029's profile allows and Redis's `fields` already has (`packages/components/connector-redis/manifest.yaml:195`), written as a block in `examples/hello-redis/index.test.tess:173`. Its `items` are names, which aren't expressions, and its `additionalProperties` are run-time expressions: the builder turns a property marked `expression: runtime` into a resolver (`packages/runtime/src/Builder.ts:462-464`), and gives each entry of an object the schema of its key, `additionalProperties` included (`:482-485`, `propertyOf` at `packages/system/manifest/src/Manifest.ts:488-496`). So the list stays literal names, and each entry of the map is a resolver. Phase 4 checks that `tessere validate` and completions handle both forms on one property, as they do for `fields`, before it relies on it. A map on a listener names its values itself: a session value it wants is `requestId = {{ session.requestId }}`, which gives `tessere.traced.requestId`.

### 4.3 When it is evaluated

- **Only while the span is recording,** so that neither telemetry that is off nor a trace that isn't sampled builds anything, as OBS-006 and the components SPEC ask of attributes set after a span starts (`packages/components/SPEC.md:50-61`).
- **Once the block's work is done,** before its span ends, in its block's scope: a workflow's reads `params` and `state`, as its `Result` does; a step's reads `params` and `state`, with its own value under its id, as the steps after it will read it, so that `state.ask.status` is the answer of `ConnectorStep(ask)`; a route's reads what its responders read, without `vars`, such as an HTTP route's `request`, `session` and `workflow` (`packages/components/listener-http/manifest.yaml:70-94`); a listener's reads its event's values, such as an HTTP listener's `request` or a schedule's `schedule`, and `session`. No scope of `traced` has `vars`. A step without an id, such as the step of a switch's case, has no value of its own to read: its owner's map reads it.
- **On failure, too,** with what there is: a step that failed has no value under its id, so `state.ask` is undefined, and `{{ state.ask?.status }}` gives nothing.
- **Not for a block whose condition is false.** It didn't run, so it has nothing to report, and its span ends at once (OBS-011).
- **Not for a run whose parameters are refused.** Its span starts before the check (`packages/components/workflow/src/index.ts:270-278`) and fails with `WORKFLOW_INVALID_PARAMS` (`:299-307`), but `params` doesn't hold what its `Params` promise, so expressions written against them would read the wrong shape. The run's caller names what identifies it, such as the route's `order`, and the operator's `params` kind captures what was refused (section 5.1).
- **On the request's path.** The expressions run before the span ends, so they add to the time a request takes, as any expression of the script does. They are cheap, as conditions are.

### 4.4 When it fails

**Amended** ([section 12.3](#123-telemetry-a-block-of-tesseres)): the event is `telemetry.failed`, the metric `tessere.telemetry.failures`, and its attribute `tessere.telemetry_name`, outside `tessere.telemetry.*`.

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

**Amended** ([section 12.4](#124-the-session-on-every-span-and-every-record)): the session's values, capped at 16 and 4 KiB, now go on every span, and count among its attributes; section 12.4 gives the HTTP listener's span's sizing with them.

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

**Amended** ([section 12.6](#126-alternatives-considered)): one property for a list and a map turned out to be one word for two ideas, under two names on the span; the amendment's own alternatives are in section 12.6.

## 9. What changes in the specification

**Amended** ([section 12.7](#127-what-changes-in-the-specification)): what this section says of LSN-011, of the manifests' `traced` and of a change that breaks nothing holds for phases 1 to 6, as they shipped. The amendment changes LSN-011, OBS-012, OBS-013, OBS-015, OBS-016 and Appendix B again, adds OBS-017, CORE-056 and DSL-141, and breaks the listener's list, which 0.8.0 has (section 12.8).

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

**Amended** ([section 12.8](#128-phases)): phases 7 to 9 follow, after the six below, which shipped.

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
- **`traced` values on log records**, as a listener's session values reach them through the layout (SOTEL-008), so that a request's records can be found by its order too. **Amended** ([section 12](#12-amendment-telemetry-and-the-session)): these are now a block's `Telemetry` values; the session's values reach exported records without a layout (OBS-017), but a block's `Telemetry` values still don't, and the question stands for them.
- **A trace of its own on a public port.** The OpenTelemetry proposal's question, whether a listener should start a trace of its own, linked to a caller's, is more pressing now that a caller's sampled `traceparent` can make a service capture its payloads under `always` (section 5.5).

## 12. Amendment: `Telemetry` and the session

Amended on 2026-12-22, once phases 1 to 6 had shipped, and revised the same day after two reviews. The claims about the code in this section were checked against `main` on 2026-12-22, at commit `2a6f1da`. Nothing in it is implemented yet.

### 12.1 Why

Running [`examples/hello-telemetry`](../../examples/hello-telemetry/index.tess) with telemetry on shows two ways of putting the script's values on a span, under two names, from one word:

- **A listener's `traced` list**, `traced = ["requestId"]` (LSN-011), puts values of the session on its event's span as `tessere.session.<name>` (`packages/components/listener-http/src/HttpListener.ts:1021`, through Core's `sessionAttributes`, `packages/system/core/src/Telemetry.ts:407-425`). It predates this proposal, and was released in 0.8.0 ([#543](https://github.com/TessereHQ/tessere/pull/543)).
- **A `traced` map**, on a workflow, a step, an agent, a listener, a route or an app's `Command`, gives `tessere.traced.<name>` (OBS-013). It came with phases 2 to 6, which no release holds yet.

So `HttpListener(api)` shows `tessere.session.requestId`, and `Route(order)`, a few lines below it in the script, `tessere.traced.order` (`examples/hello-telemetry/index.tess:110`, `:117-119`). Both are written `traced`, and nothing in the script says why one goes under `session` and the other under `traced`.

And `traced` is a lower-case property, an attribute by CORE-028, that each component's manifest declares itself, thirteen manifests in all. Some declare it in a shared definition that several types refer to: the workflow's `$defs.traced`, for its step types (`packages/components/workflow/manifest.yaml:21-30`), the agent's (`packages/components/agent/manifest.yaml:19-30`), GraphQL's `$defs.resolver`, the schema of `Query`, `Mutation` and `Field` (`packages/components/listener-graphql/manifest.yaml:7-79`), and MCP's `$defs.tool`, that of its `Workflow` and `Agent` tools (`packages/components/listener-mcp/manifest.yaml:4-37`). The others declare it on each type, each with its own description (such as `packages/components/listener-http/manifest.yaml:30-43`). It looks like any attribute of the component, and nothing stops a component's author from declaring a `traced` that means something else.

The session, meanwhile, is already the author's own object. The author sets its values in a listener's `Session` block (EXC-004), every record written in its execution holds it (LOG-006, `packages/components/logger/src/index.ts:132-137`), and every span of the run is recorded in its context. Naming some of its values again, for one span, is a step that the records don't need.

### 12.2 Decisions

The user settled these on 2026-12-22:

1. **The session's values go on every span of its run, and on every exported record.** The engine gives every span that starts in an execution the session's id and each of its values, as `tessere.session.<name>`, without their being named. That covers the listener's span, the routes', the workflows', the steps', the agents' and the connectors' client spans. The OTLP sink gives every record the same attributes, so that both signals hold the same. The list form of `traced` is removed.
2. **Credentials copied into the session are the author's choice.** Nothing masks or refuses them. The docs say that what the author puts in the session goes on every span and every record, so that credentials stay out of it.
3. **The block is `Telemetry`, a data block that Tessere owns,** written as `Config` and `Session` are. Its values always go on the block's span as `tessere.telemetry.<name>`. A component's manifest doesn't declare it: the manifest system gives it to each block type that marks it, and refuses a manifest that declares a `Telemetry` of its own. Everything else of the map stays: its scopes, its masks, the checks of DSL-140, its warning when a value fails, and evaluation only while the span records.
4. **Lower-case `traced` means nothing once this is done.** It isn't reserved: a component may declare a `traced` of its own, for its own purpose.
5. **Breaking only for what was released.** The session on every span and on every record adds behaviour that no release has, as do the `traced` maps and `tessere.traced.*`, so renaming them breaks nothing that was released. Removing the list form does: 0.8.0 has it, and `@tessere/core` 0.6.0 has `sessionAttributes(session, traced)`, whose parameter goes with it. Only the phase that removes them is a `minor` whose changelog lines, for those packages, start with `**Breaking:**`.

### 12.3 `Telemetry`, a block of Tessere's

The example's listener, route and workflow, as the amendment writes them:

```text
HttpListener(api)
  Config
    port = {{ config.port }}
  // The request id of each request, on its records and on every span of its run.
  Session
    requestId = {{ request.headers["x-request-id"] }}
  Routes
    Route(order)
      method = "GET"
      path = "/orders/{id}"
      // On the route's span: which order, and what the workflow found.
      Telemetry
        order = {{ Number(request.params.id) }}
        outcome = {{ workflow?.outcome }}
      Handlers
        // ...

Workflow(order)
  Params
    id: integer
  // On the span of each run: which order, and what stage it was at.
  Telemetry
    order = {{ params.id }}
    stage = {{ state.order?.status }}
  Steps
    // ...
```

`Route(order)`'s span then holds `tessere.telemetry.order = 1` and `tessere.telemetry.outcome = found`, beside `tessere.session.id` and `tessere.session.requestId` (section 12.4).

**Names.** The block is `Telemetry`; its values are `tessere.telemetry.<name>`; its warning, the event `telemetry.failed`, where `traced.failed` is today; and the metric that counts failures, `tessere.telemetry.failures`. The metric's attribute that names the value, `tessere.traced.name` today, becomes `tessere.telemetry_name`, outside `tessere.telemetry.*`: attribute names are one namespace across signals in OpenTelemetry's conventions, so a `Telemetry` value of a block named `name` would give a span attribute of the same name with another meaning. Metric names are a namespace of their own, so a `Telemetry` value named `failures`, `tessere.telemetry.failures` on a span, doesn't clash with the metric. The shared service named `Telemetry` in a distribution's `services.yaml` (`packages/components/telemetry-otel/manifest.yaml:10`) isn't a block, and no script writes it.

**The marker.** A type says in its manifest that its blocks take `Telemetry` with a key of the type, `span`, beside `kind` and `workers`, rather than with a property of its schema: its blocks have a span that their `Telemetry` values go on. It isn't named `telemetry`, which a service of a manifest already has, as `telemetry: true`, to say that it is the telemetry provider (CORE-047, `packages/components/telemetry-otel/manifest.yaml:17`); one word with two meanings in one file is what this amendment removes from scripts. A key of a type never appears in a script, so no author mistakes it for an attribute. Its value is `true`, or an object whose keys are exactly the options that CORE-018 allows on the map's schema today, `scope`, `headers`, `query`, `credentials` and `schemas`, which the loader copies into the block's `x-tessere`, and `description`, the part of the block's documentation that differs by type: what its values read, and when.

```yaml
# packages/components/listener-http/manifest.yaml (sketch)
types:
  HttpListener:
    kind: listener
    span:
      scope: [request, session]
      headers: [request.headers]
      query: [request.query]
      description: They read the request as it came in, and `session`, once the request is answered.
    construct:
      args: [{ description, session: Session, traced: Telemetry, telemetry: $telemetry, ... }]
```

`schemas` matters to six of today's maps: those of the app's `Command` (`packages/components/app/manifest.yaml:272`), the Kafka and AMQP routes (`packages/components/listener-kafka/manifest.yaml:442`, `packages/components/listener-amqp/manifest.yaml:428`), the `Schedule` (`packages/components/listener-schedule/manifest.yaml:253`), the `Watcher` (`packages/components/listener-filesystem/manifest.yaml:297`) and GraphQL's resolvers (`packages/components/listener-graphql/manifest.yaml:73`), whose `workflow` and `agent` have the shape of what they call.

**The constructor's key.** A component receives the block's values under the key its `construct.args` give, and keeps the one it has today, `traced`, as in `traced: Telemetry`: 17 manifests already give their constructor `telemetry: $telemetry`, the instance's telemetry handle (CORE-020), which `telemetry: Telemetry` would clash with. A constructor's key is the component's own and never appears in a script, and lower-case `traced` means nothing to Tessere any more (decision 4), so keeping it costs nothing and changes no constructor.

`span: true` marks a type whose values read only what its block's scope has, with Tessere's description alone. The types marked are those OBS-013 lists, each a block with a span of its own (OBS-011): `Workflow`, every step type, `Agent`, every listener, what is a route to its listener, and the app's `Command` (section 4.1, "Where"). That is a choice of each type, not of its kind: MCP's tools are of kind `call` (`packages/components/listener-mcp/manifest.yaml:259`, `:270`) and are marked, though a tool has no span of its own: its values go on the span of the call, the request's, and win over the listener's of the same name (`:22-34`), while GraphQL's `Type`, of kind `route` (`packages/components/listener-graphql/manifest.yaml:509`), holds only its `Field`s and isn't. Handlers, validators and responders have spans but aren't marked, as section 4.1 says, and neither are connectors, which OBS-013 doesn't list. Nothing in a manifest says which types have spans, so the loader can't check that a marked type has one.

**The loader adds `Telemetry`.** `@tessere/manifest` exports a function that completes a manifest, which `readManifest` (`packages/system/manifest/src/Read.ts:73-80`) calls on what it reads, so that every reader in a distribution gets it: the service locator (`packages/runtime/src/ServiceLocator.ts:323`), the framework (`packages/framework/src/Tessere.ts:107`), and through them `tessere validate` and `tessere export components`. For each type marked `span`, at any depth of `types`, it adds to the type's schema the property that each manifest declares today, under its new name:

```yaml
# What the loader adds to the schema of a type marked span (sketch)
Telemetry:
  type: object
  description: >-
    Values that identify or explain the work, each an expression, which go on its span in a trace as
    `tessere.telemetry.<name>` ... <the type's description>
  additionalProperties: { x-tessere: { expression: runtime } }
  x-tessere: { telemetry: true, scope: [request, session], headers: [request.headers], query: [request.query] }
```

- **Shared definitions.** `readManifest` gives a manifest unlinked, with its `$ref`s, and `linkManifest` merges what is written beside a `$ref` into a copy of its definition shallowly (`target`, `packages/system/manifest/src/Manifest.ts:439-451`): a `properties` written beside `{ $ref: '#/$defs/resolver' }` would replace the definition's properties whole. So the loader doesn't write beside a `$ref`, nor into a definition, which a type that isn't marked may share: for a marked type whose schema is a `$ref`, it resolves the reference to a copy, as `target` does, and adds `Telemetry` to the copy. GraphQL's `Query`, `Mutation` and `Field`, and MCP's two tools, each get a schema of their own, and `$defs` stay as written.
- **The option keeps the DSL's checks.** The option that marks a map's schema, `x-tessere.traced` today, becomes `x-tessere.telemetry`, beside `headers`, `query`, `credentials` and `schemas`, which keep their names. It was never released, and only the loader writes it now, so the rename costs the DSL only the places that read it (`packages/system/dsl/src/Validator.ts:1692`, `packages/system/dsl/src/Context.ts:190`) and the option's type (`packages/system/manifest/src/Manifest.ts:226-236`); its checks of what a value reads (`Validator.ts:2111`, `checkTracedReads` at `:2136`) don't change.
- **The DSL checks names in a data child too.** The checks of DSL-140 on a map's names, a dot and one type for each name (`checkTracedName`), run only for an object written as a value (`Validator.ts:1686-1700`); a data child goes through `visitChild` and `visitBlock` (`:871-895`), which don't run them. The DSL runs them on a data child whose schema has `x-tessere.telemetry`, as it does on such a value; its checks of what a value reads already follow the option through `enter`, wherever the value is written.
- **The model and the builder.** The DSL puts a data child among its block's attributes (`packages/system/dsl/src/ServiceModelBuilder.ts:243-245`), and the builder turns each of its entries, `expression: runtime`, into a resolver (`packages/runtime/src/Builder.ts:509-511`, `:541-543`). A component receives the same object of resolvers as today, under the name its `construct.args` give, as `Session` is given (`packages/components/listener-http/manifest.yaml:306`). The runtime's check for a provider that can't record values looks for `Telemetry` instead of `traced` (`packages/runtime/src/Runtime.ts:254-263`).
- **One description.** Tessere's text says what is the same everywhere: the name, the type, `‹sensitive›`, when the values are evaluated, and what happens when one fails. The type's `description` adds what its values read. The thirteen manifests' own descriptions of `traced` go.

**The loader refuses what is Tessere's.** The same function refuses a manifest that declares, among the top-level properties of a type's schema, a property `Telemetry`; a type named `Telemetry`, which a script could write in the body of a block whose collection is inline (DSL-126), where it would read as the block; or an `x-tessere.telemetry` anywhere it didn't write it. Its error names the package and the type, and says what to write instead, such as: "The package '@acme/listener' declares 'Telemetry' on its type 'AcmeListener', which is Tessere's: mark the type with 'span', beside 'kind', and name 'Telemetry' in its construct args". `readManifest` throws it, so a distribution with such a component fails when it loads its service definition, naming the package, as CORE-033 asks for a manifest that isn't valid. Nothing verifies manifests on their own yet (`packages/system/manifest/SPEC.md:302`); CORE-031's verification, when it exists, checks the completed manifest, so that `Telemetry` in `construct.args` names a property of the schema. A lower-case `traced` isn't refused (decision 4).

**The skills step** of `npm run lint` parses the workspace's manifests itself (`scripts/check-skills.mjs:614-619`) and takes the names of a package's blocks from the capitalized names among its `types` and `properties` (`blocksOf`, `:287-303`). It wouldn't find `Telemetry` in a manifest as written, and would refuse a chapter that names it. It completes each manifest with the function `@tessere/manifest` exports before it reads its blocks, so that it sees what a distribution sees.

**The VS Code extension** reads a distribution's manifests through `tessere export components --json` (`packages/vscode/SPEC.md:95`), which writes them as the service locator read them, completed. So completion offers `Telemetry` wherever a block takes it, with the snippet of a data child (`packages/system/dsl/src/LanguageService.ts:1235`), and hover gives its description, without a change of their own. An older distribution exports its manifests with their own `traced`, and the extension checks its scripts as that distribution does.

**`tessere validate` and the old form** (DSL-141). On a block whose type takes `Telemetry` and doesn't declare a `traced` of its own, a `traced` is an error at the attribute, `DSL_UNKNOWN_ATTRIBUTE`, the code of an attribute that a type doesn't take, with a message that says what to write instead:

- written as a map: "`traced` is now written `Telemetry`, a block of Tessere's, as `Session` is: write `Telemetry` with the same values below it";
- written as a list, on a listener or a command: "A listener no longer names the session's values for its span: every span of its run holds them all, as `tessere.session.<name>`. Remove `traced`".

The DSL gives each problem its fix, as it gives the fixes of other problems (`renameFix` and `outdentFix`, `Validator.ts:410-430`): rename `traced` to `Telemetry`, or delete the list. A map is always written with its values below its name (DSL-128), as a data child is, so renaming its line is the whole fix, and an empty `traced`, a name with nothing below it, becomes an empty `Telemetry`; a list, written in brackets or as items, is deleted with its items. The extension only turns the DSL's fixes into edits of the protocol (`quickFixesOf`, `packages/vscode/src/Server.ts:131-149`), so it needs no code of its own. The message and its fixes exist only once the old form is refused, so they ship with the phase that refuses it, not as a ticket of their own. On a block whose type declares `traced` itself, `traced` is that component's, and on one that takes no `Telemetry`, an unknown attribute, as any other.

**What stays:** the scopes of section 4.3, the masks, the checks of DSL-140, the warning once for each block and name, the metric, Core's `TracedMaps`, evaluation only while the span records, and `tessere test`'s check (TEST-016), under their new names where they have them.

### 12.4 The session on every span and every record

Today the session's id goes on a listener's span, a command's, and the spans of workflows and agents (`packages/components/workflow/src/index.ts:310`, `packages/components/agent/src/Agent.ts:381`); its values go only on the listener's or the command's, and only those its list names. Routes, steps, handlers and connectors' client spans carry neither. Exported records carry its id, and its values only as far as the stream's layout gives them (SOTEL-008).

**Where the session is.** The runtime keeps each execution in Node's `AsyncLocalStorage` (`packages/runtime/src/ExecutionContextStore.ts:83-84`). It maps the session when the execution starts, before the listener's function runs (`:172-173`), and freezes it (`:70`). A component reads it with `$context`'s `session()` (`:111-113`), as the logger does for each record. A component starts its spans in that same async context, and the engine's `startSpan` runs synchronously in the component's call (`packages/components/telemetry-otel/src/OpenTelemetry.ts:674`). So the engine can read the session of each span where it starts, and no component needs to.

**How the engine gets it.** `TelemetryService`, which `start` gets (`packages/system/core/src/Telemetry.ts:280-300`), gains an optional `session`, a function that gives the session of the code running now, as it gained `secrets`, a getter, in phase 1. The runtime gives it `() => context.session()` beside `secrets` (`packages/runtime/src/Runtime.ts:1093-1101`), and so does the framework's `start` (`packages/framework/src/Tessere.ts:177`). The store already knows the provider, to give records their trace (`useTelemetry` and `trace()`, `ExecutionContextStore.ts:97-109`); this is the other way round. A distribution's own provider that ignores `session` records what components give it, as today.

**What it adds to a span.** In `startSpan`, once the span has started, and only if it records (`OpenTelemetry.ts:580-582`), the engine sets `tessere.session.id`, and, for each value of the session, `tessere.session.<name>`, each written with Core's `tracedValue`, in one conversion that masks the script's secrets and cuts the value (OBS-015, OBS-016), as a `Telemetry` value is written. The engine converts a session once, and keeps its attributes in a `WeakMap` keyed by the frozen session, so that each later span of the run costs a lookup and a copy. While telemetry is off, `startSpan` returns the no-op span before it reads anything (`:676-678`), and a span that isn't sampled doesn't record, so neither builds anything (OBS-006).

**A cap.** The SDK keeps 128 attributes a span by default, and drops each new key set after that (`node_modules/@opentelemetry/sdk-trace/dist/Span.mjs:75-89`). The session's attributes are set first, so a `Session` of many values would crowd out what is set later: a status code, `error.type`, the block's `Telemetry` values and what it captures. So a span takes at most 16 of the session's values, and 4 KiB of their text, the first ones in the order the `Session` gives them, beside its id; the number left out is `tessere.session_dropped`, outside `tessere.session.*`, where a value of the session could have its name. The engine counts the session's attributes in the span's count (`attributeCount`, `OpenTelemetry.ts:513-536`), so that the budget of what a span captures (`:631`) leaves room for them. Section 5.4's sizing changes: the HTTP listener's span has 17 attributes of its own without the session's, and at most 18 of the session's, its id, 16 values and the count, 35 in all; with 32 captured and the one the budget keeps for `tessere.capture.dropped` (`:631`), 68, which leaves 60 of the 128 for the listener's `Telemetry` values.

**In SDK mode.** Since the values are set after the span starts, a sampler and a span processor's `onStart` can't read them. That holds in SDK mode, the engine's own SDK, none of whose samplers reads attributes (`packages/components/telemetry-otel/src/Configuration.ts:21-28`). In library mode (TOTEL-016), a service in TypeScript records into the application's own SDK, whose sampler or processors may read attributes when a span starts: they won't see the session's. The engine's SPEC says so.

**Components.** The engine sets the session's attributes before anything a component sets after the span starts, and a component's own `tessere.session.id` is the same value. Components keep setting `tessere.session.id` where they do today, so that a provider without `session` still has it there. Core's `sessionAttributes(session, traced)` is public since `@tessere/core` 0.6.0, and the listeners set the values their list names among the attributes a span starts with (`HttpListener.ts:1021`), which an application's sampler and processors see in library mode. So phase 7 keeps both: a listed value is still set at the start, and the engine adds the rest after it, the same value under the same name. Phase 9 removes the list, and `sessionAttributes` loses its `traced` parameter, giving `tessere.session.id` alone; that change of a released export is breaking for `@tessere/core`.

**Which session.** A span carries the session of the execution it starts in. In the example, one service calls itself: the schedule's run calls the API through `@shop`, so `ConnectorStep(ask)` and `HttpConnector(@shop)` carry the schedule's session, and `HttpListener(api)` and everything below it the request's, since each request is an execution of its own (EXC-003). Both have the same `requestId`, since `ConnectorStep(ask)` sends `x-request-id` with the schedule's `clock-…` value (`examples/hello-telemetry/index.tess:165-171`). A span outside an execution, such as what a component does while it is built (FW-017), carries none.

**Records.** The OTLP sink gives each record that has a session the same attributes, `tessere.session.id` and `tessere.session.<name>`, with the same cap and `tessere.session_dropped`, written with `tracedValue` too, rather than leave all but the id to the layout. SOTEL-001 gains them, and the rule that the sink never adds a session's values itself (`packages/components/sink-otel/SPEC.md:27`) goes; a layout's field with one of these names is left out, as for the sink's other attributes (SOTEL-008, `:29`). The logger masks no secrets, so the engine masks the script's secrets in the session's attributes of each record it exports (TOTEL-019), as it does in what a span records (TOTEL-021); the rest of a record is as today. A record written outside an execution has no session, and gets none.

**Metrics** carry no value of a session, as before (OBS-009).

**Credentials.** A `Session` that copies a credential, such as `token = {{ request.headers.authorization }}`, puts it on every span of the run and every exported record. That is the author's choice (decision 2). OBS-013's sentences on it move to OBS-017, which says so, and the docs say it where `Session` is described, in each listener's and the app's manifest and chapter too: what the session holds goes on every record, and, while telemetry is on, on every span, so keep credentials out of it. Issue [#578](https://github.com/TessereHQ/tessere/issues/578) proposes that `tessere validate` refuse a `traced` entry that names, or a map that reads, a session value copied from a credential. It becomes unnecessary: the value is on every span already, whatever a `Telemetry` value reads, so refusing a read would protect nothing. It is closed as not planned when the amendment is accepted.

### 12.5 What it costs

- **Attributes on each span.** Each span of an execution gains one attribute for the session's id, where it had none, and one for each value of the `Session`, up to the cap. In the run of section 1, 4 of its 18 spans carry the id today, those of the two listeners and the two workflows, and the two listeners' spans carry `requestId`; under the amendment, all 18 carry both, 14 more ids and 16 more `requestId`s. At 54 and 55 characters each, key and value, such as `tessere.session.requestId` and `clock-2026-12-22T03:55:20.000Z`, that is about 1.6 KB more for the run. For the example's 235 spans a minute (section 7.2), whose twelve runs carry the id on 48 spans and `requestId` on 24 today, it is 187 ids and 211 `requestId`s more, about 10.1 KB and 11.6 KB, 21.7 KB a minute, before OTLP's own encoding and compression. These are estimates from the attributes' lengths, not measurements of an export. The keys repeat on every span, and the values on every span of a run.
- **The attribute limit.** A `Session` of n values takes n + 1 of the 128 attributes that each span keeps by default, at most 18 with the cap, and the budget of what a span captures shrinks with it (section 5.4, and section 12.4's sizing). A `Session` of a few values, as the docs advise, leaves it as it is.
- **Records.** Each exported record gains the session's values beside its id, within the same cap. A layout that already gives a value, such as the example's `requestId`, now gives it twice, under its own name and as `tessere.session.requestId`, until the layout drops it.
- **Time.** One conversion for each session, the first time a span of its run records, then a lookup and a copy for each span; for records, a conversion for each record the sink exports.
- **Personal data.** Every value the author puts in the session now leaves the process on every span and every exported record while telemetry is on, where today only those named in a list did, on one span, and those a layout gave, on records. That is what an operator reviews before upgrading: a `Session` that holds a customer's email, kept for the console's records, now reaches the traces and the log backend.
- **`Telemetry`** costs what `traced` costs: it is the same map under another name.

### 12.6 Alternatives considered

- **Keep both forms,** the list for the session and the map for the block's own values. Rejected: one word gives two namespaces, and the session's values reach one span by name while records hold them all. It is what the user found inconsistent.
- **Keep a lower-case `traced`, but reserve it,** so that the manifest system owns the attribute and no component may declare one. Rejected: it would still read as the component's attribute, and a reserved lower-case name is a rule a component's author only learns when it fails. Upper case is how the language already writes the data a block holds, `Config`, `Session`, `Params` (CORE-028), so `Telemetry` reads as Tessere's beside them.
- **`Traced` as the block's name.** The first draft of this amendment. Rejected by the user for `Telemetry`: the block is the block's part in the service's telemetry, as `Config` is its configuration and `Session` its session, and its values go under the same word on the span, `tessere.telemetry.<name>`.
- **Put the session's values only on the listener's span,** all of them, without names. Cheaper, by the 30 attributes of section 12.5 for each run of the example. Rejected: a span is often read without its trace's root, in a search of spans or in an exemplar of a metric, and a span of a step or a connector that failed would then hold nothing to tell whose request it was, while every record of the same work does. Every span of the run in its session's context is also one rule, where the listener's span alone would be an exception for every reader to remember.
- **Leave records to the layout,** as SOTEL-008 does today. Rejected by the user: a trace and the records of the same request would then hold different values of its session, and a backend that shows records beside their traces would find one by `tessere.session.requestId` and not the other.

### 12.7 What changes in the specification

Proposed as new requirements: OBS-017 in [section 3.1 of `SPEC.md`](../../SPEC.md#31-what-a-component-is), after OBS-016; CORE-056 in [the manifest SPEC](../../packages/system/manifest/SPEC.md); DSL-141 in [the DSL SPEC](../../packages/system/dsl/SPEC.md). OBS-017 and CORE-056 are the first IDs of their prefixes that nothing in the repository cites. The DSL's IDs were numbered in tens, which left gaps that nothing cites below DSL-140, so DSL-141 follows the highest one cited, as the DSL SPEC's newer requirements do.

This is OBS-017 as phase 9 leaves it. Phase 7 adds it for spans only, with "written as a `traced` value is"; phase 8 adds its sentence on records; phase 9 writes `Telemetry`, and drops the list from LSN-011.

> - **OBS-017** (MUST) **The session on every span and record.** While telemetry is on, the engine MUST give every span that starts in an execution (EXC-001) the session's id, as `tessere.session.id`, and its values, each as `tessere.session.<name>`, written as a `Telemetry` value is, with the script's secrets masked (OBS-015) and cut (OBS-016), and MUST build them only for a span that records (OBS-006). A span MUST carry the session of the execution it starts in. A span MUST take at most 16 of the session's values, and 4 KiB of their text, the first in the order the session gives them, and MUST give the number left out as `tessere.session_dropped`; the engine MUST count them among the span's attributes, so that what it captures stays within its budget (OBS-016). The OTLP sink MUST give each record that has a session the same attributes, with the same cap, and the engine MUST mask the script's secrets in those attributes when it exports the record. A provider MAY ignore the session; components then give `tessere.session.id` alone, where LSN-011 and OBS-003 say. A value that the script copies into its `Session` from a credential, or from another value of OBS-012, isn't masked or refused: it is the script's own choice, and the console's records hold it too. This MUST be said where `Session` is described, in the user guide and in each manifest that declares a `Session` too, with the advice to keep credentials out of the session.
> - **CORE-056** (MUST) **`Telemetry`, Tessere's.** A type MAY say that its blocks take `Telemetry` (OBS-013) with the key `span` of the type, beside `kind`, as `true` or as an object of `description`, what its values read, and of the options that CORE-018 allows on the block's schema, `scope`, `headers`, `query`, `credentials` and `schemas`. A reader of manifests MUST give the schema of each type so marked the property `Telemetry`: an object of run-time expressions (CORE-037) whose `x-tessere` has `telemetry: true` and those options, with Tessere's description followed by the type's, on a copy of the schema when the type's schema is a `$ref`, so that no definition changes. It MUST refuse a manifest that declares a property `Telemetry` among the top-level properties of a type's schema, a type named `Telemetry`, or an `x-tessere.telemetry` of its own, with an error that names the package and the type, and says what to write instead. A type MAY name `Telemetry` in its `construct.args`, as any property (CORE-020), under a key of its own, such as `traced: Telemetry`.
> - **DSL-141** (MUST) **The old `traced`.** On a block whose type takes `Telemetry` (CORE-056) and doesn't declare `traced`, an attribute `traced` MUST be `DSL_UNKNOWN_ATTRIBUTE`, with a message that says what to write instead, and a fix: a map, as `Telemetry`, with the same values, by renaming it; a list, which named a session's values, removed, since every span of the run holds them (OBS-017).

Changed:

- **LSN-011** (`SPEC.md:504`): a listener that records a span for each event MUST give it the session's id, as `tessere.session.id`, and MUST let a script write `Telemetry` (CORE-056) beside its session mapping (EXC-004), whose values go on that span as `tessere.telemetry.<name>`, from expressions that read the event and `session` (OBS-013). The session's values go on every span of the run by OBS-017; a component MUST NOT put a session's values on a span itself, nor any on a metric. An app's command MUST do the same for the span of its run. The list, and "so that the spans of workflows and agents carry only its id", go; its last sentence, that a script names only what a trace is found by and that a layout says what a record carries out of the process, becomes OBS-017's advice on what to keep out of the session.
- **OBS-012** (`SPEC.md:402`): "the session values a listener's `traced` list names (LSN-011)" becomes "the session's id and values (OBS-017)"; "its block's `traced` map" becomes "its block's `Telemetry`"; and its sentence "A copy of one of these values that the script puts elsewhere, such as in a result or a response's body, isn't caught" gains "or that it copies into its `Session` (OBS-017)".
- **OBS-013** (`SPEC.md:403`): "MUST take a `traced` map" becomes "MUST take `Telemetry`, which Tessere gives their types (CORE-056)", its values go on the span as `tessere.telemetry.<name>`, and `tessere validate`'s refusals are of an expression of `Telemetry`. Its last two sentences, on a value that the script copies into its `Session`, move to OBS-017.
- **OBS-015 and OBS-016** (`SPEC.md:405-406`): "by `traced`" becomes "by `Telemetry`, or as a value of the session (OBS-017)".
- **Appendix B** (`SPEC.md:1491`, `:1496`): the listeners' row gives "the session's id", and the values of its `Telemetry`; a row of its own gives "The engine and the OTLP sink | the session's id and values on every span of its run, and on every exported record, capped | OBS-017".
- **[The manifest SPEC](../../packages/system/manifest/SPEC.md):** CORE-016's list of a type's keys (`:140-151`) gains `span`; CORE-018's row of `traced` (`:202`) becomes that of `telemetry`, which only the loader writes, and its rows of `headers`, `query`, `credentials` and `schemas` (`:203-208`) speak of `Telemetry`; CORE-028 (`:214-216`) says that `Telemetry` is Tessere's; CORE-031 (`:268`) checks the completed manifest; CORE-056; its section on the code (`:300`) names the completing function.
- **[The components SPEC](../../packages/components/SPEC.md#telemetry):** its Telemetry section names `Telemetry` (`:43-44`) and its route spans (`:46`), and says that a component puts no value of a session on a span: the engine does (OBS-017).
- **[The core SPEC](../../packages/system/core/SPEC.md):** `TelemetryService.session`; `sessionAttributes(session)`, which gives only the id once phase 9 drops its `traced` (`:169`); `tracedValue` for the session's values; `RecordingTelemetry`'s check that a component starts its spans in the execution's context.
- **[The engine's SPEC](../../packages/components/telemetry-otel/SPEC.md):** its section 6, Recording, gains OBS-017, what it sets, when, the cap and the cache for each session; its section 6.4, Globals and library mode, that the application's sampler and processors don't see them at start (TOTEL-016); TOTEL-019, the masking of the session's values in records.
- **[The sink's SPEC](../../packages/components/sink-otel/SPEC.md):** SOTEL-001 gains the session's attributes, and the rule that the sink adds none of its values goes (`:27`); SOTEL-008 (`:29`) leaves out a layout's field with one of their names. **[The logger's SPEC](../../packages/components/logger/SPEC.md)** (`:709`): what a record exports of a session.
- **[The runtime SPEC](../../packages/runtime/SPEC.md)** and **[the framework's](../../packages/framework/SPEC.md):** each gives the provider `session`; the runtime's warning of a provider that can't record values reads `Telemetry`.
- **[The DSL SPEC](../../packages/system/dsl/SPEC.md):** DSL-140 (`:178`) speaks of `Telemetry` and `x-tessere.telemetry`, checks names in a data child, and its clause on a schema that also takes a list goes; DSL-141.
- **[The test SPEC](../../packages/components/test/SPEC.md):** TEST-016 (`:61`) names `Telemetry` and `telemetry.failed`, which `tessere test` matches (`packages/components/test/src/Test.ts:175`).
- **Each component's manifest, SPEC, README and chapter:** `@tessere/workflow`, `@tessere/agent`, `@tessere/app` and the ten listeners mark their types `span`, give their constructors `traced: Telemetry`, rename their events to `telemetry.failed`, and drop their `traced` properties and their shared `$defs.traced`, and `traced` in `$defs.resolver` and `$defs.tool`; their SPECs and READMEs speak of `Telemetry`, and the listeners' and the app's no longer of a list; the descriptions of the listeners' and the app's `Session` say what OBS-017 asks. `packages/components/logger/README.md:41` and `packages/components/sink-otel/README.md:34` say what a record exports of a session.
- **[The draft OpenTelemetry proposal](opentelemetry.md):** "Amended" notes that point here at its row of `tessere.session.<name>` (`:503`), now every span of an execution; its paragraph on session attributes (`:656`); and its open question on them (`:782`), which issue #539 answered with the list.
- **The docs:** [`docs/user-guide.md`](../user-guide.md), the session's values on spans (`:3531-3564`), which becomes what the session's values do in records and spans, and the advice on credentials, a trace's defaults (`:3741`), "Naming values: traced" (`:3745-3776`), and the sink's layout (`:3900`); [`docs/reference.md`](../reference.md), the scopes of `traced` (`:495-529`), the command's, the listeners' and the routes' tables and examples (such as `:1329`, `:1361-1366`, `:1542`, `:1628-1654`, `:1691`, `:1826`, `:2141`, `:2411`), the workflow's and the steps' (`:4228`, `:4317`), where `Telemetry` moves from the attributes to the children, its section `traced` (`:4610-4668`), with the list at `:4666`, and its section on spans (`:7360-7362`); [`docs/internals.md`](../internals.md) (`:569`), on how a listener gives its span the session.
- **The skill:** its base, `packages/distro/skill/base.markdown`, which documents `Telemetry` beside `Config` and `Session`; the chapters of the thirteen packages, such as `packages/components/listener-http/skill/chapter.markdown`, and the `.tess` files beside them that write `traced` (`packages/components/workflow/skill/index.tess`, `packages/components/agent/skill/index.tess`, `packages/components/listener-amqp/skill/index.tess`); and `scripts/check-skills.mjs`, which completes the manifests it reads (section 12.3).
- **The examples:** `examples/hello-telemetry/index.tess` (`:35`, `:110`, `:117`, `:146`, `:173`, `:191`, `:208`) and its README, and `examples/extended/index.tess` (`:144`, `:655-658`).
- **The tests:** about 30 test files write `traced` in their scripts or check `tessere.session.<name>` or `tessere.traced.<name>`, and change with the phase that changes what they test.

### 12.8 Phases

One ticket and one pull request each, with its SPECs, docs, skill chapters, examples and changeset, as section 10 asks. None of them says what a later phase does.

7. **The session on every span.** `TelemetryService.session` in Core, and `RecordingTelemetry`, which records the session each span starts in, so that a component's tests check that it starts its spans in the execution's context; the runtime and the framework give the session; the engine sets the session's id and values on every span that records, capped, with the cache for each session, and counts them in the span's attributes, and its SPEC says what library mode doesn't see. `sessionAttributes(session, traced)` keeps working, and the listeners and the app keep setting the values their list names when a span starts, so nothing that a span carries today, nor when it carries it, changes. The specification: OBS-017 for spans, written "as a `traced` value is"; OBS-012, OBS-015 and OBS-016 amended; OBS-013's last two sentences moved to OBS-017; LSN-011's sentence that keeps the session's values off other spans replaced; Appendix B's row, for spans; and the core, runtime, framework, engine and components SPECs. The docs: the user guide's section on the session's values (`docs/user-guide.md:3531-3564`), with the advice on credentials; the reference's section on spans (`docs/reference.md:7360-7362`); the "Amended" notes in the OpenTelemetry proposal (`:503`, `:656`, `:782`); and the descriptions of `Session` in the ten listeners' and the app's manifests and chapters, which say what OBS-017 asks. An end-to-end test in `packages/qa` checks that a step's span and a connector's client span carry the session. Changesets: `minor` for `@tessere/core`, `@tessere/runtime`, `@tessere/framework` and `@tessere/telemetry-otel`, whose line says that every span now carries every value of the session, so that an operator reviews what a `Session` holds; and a `patch` for each listener and `@tessere/app`, whose manifests and chapters say it where `Session` is described. No `**Breaking:**`: it adds behaviour that no release has, and removes nothing.
8. **The session on every record.** `Blocked by:` phase 7's ticket, whose cap and conversion it reuses. OBS-017's sentence on records, and Appendix B's part on them; the sink gives each record the session's attributes, capped (SOTEL-001, SOTEL-008), and the engine masks the script's secrets in those attributes when it exports a record (TOTEL-019), each with its tests. The logger's and the sink's SPECs and READMEs, and the user guide's section on the sink's layout (`docs/user-guide.md:3900`). Changesets: `minor` for `@tessere/sink-otel` and `@tessere/telemetry-otel`, whose line says that exported records now carry every value of the session; `patch` for `@tessere/logger`, whose README changes. No `**Breaking:**`, for the same reason.
9. **`Telemetry`, a block of Tessere's.** `Blocked by:` phase 7's ticket. The marker, `span`, and the loader in `@tessere/manifest`, with the completing function it exports (CORE-056, and CORE-016, CORE-018, CORE-028 and CORE-031 in the manifest SPEC), and `scripts/check-skills.mjs`, which uses it; the DSL's `x-tessere.telemetry`, its names checked in a data child, DSL-140 amended, and DSL-141 with its fixes; every component migrated, with its manifest's `traced`, its shared definitions' and its list gone, its constructor given `traced: Telemetry`, and its events and metric renamed; `sessionAttributes` without `traced`; `tessere test`, which matches `telemetry.failed` (TEST-016, `packages/components/test/src/Test.ts:175`); LSN-011, OBS-013 and OBS-017 written with `Telemetry`; the components SPEC; and the docs, the skill's base, which documents `Telemetry` beside `Config` and `Session`, its chapters, and the examples, written with `Telemetry`. Changesets: `minor` for `@tessere/manifest`, `@tessere/dsl`, `@tessere/core`, `@tessere/runtime`, `@tessere/test`, `@tessere/workflow`, `@tessere/agent`, `@tessere/app`, the ten listeners and the extension, `tessere`. Lines that start with `**Breaking:**`: those of the ten listeners, `@tessere/app` and `@tessere/dsl`, for the list that 0.8.0 has, which `tessere validate` now refuses; and that of `@tessere/core`, for `sessionAttributes`'s `traced` parameter, public since 0.6.0. Renaming the maps, `tessere.traced.*`, `traced.failed` and `tessere.traced.failures` isn't breaking on its own, since no release has them, and the other packages' lines aren't marked.

**Order.** Phase 7 only adds, and keeps the list working: once it is in, a listener's list is redundant, since every value it names is on the span already, so phase 9 removes the list without losing a value. What phase 9 changes is when the listed values reach a listener's span: after it starts, from the engine, rather than at its start, which only an application's sampler and processors in library mode can tell, and which phase 9's changeset says. In the other order, phase 9 would leave a listener's span with the session's id alone until phase 7 lands, so they would have to ship together; hence phase 9 is blocked by phase 7. Phase 8 depends only on phase 7, and may ship before or after phase 9. A distribution's own provider that ignores `TelemetryService.session` loses the listed values on its listeners' spans with phase 9 either way, which phase 9's changeset says too.

### 12.9 Questions settled during review

- **The session's values in exported records** go there too, as on spans (decision 1): SOTEL-001 and SOTEL-008 change, in phase 8.
- **Lower-case `traced`** isn't reserved (decision 4): once the block is `Telemetry`, the word means nothing, and a component may use it. `tessere validate`'s message for the old form applies only where a component doesn't declare `traced` itself.
- **The changesets' marks** follow what was released (decision 5): only the removal of the list, which 0.8.0 has, and of `sessionAttributes`'s `traced` parameter, which `@tessere/core` 0.6.0 has, are `**Breaking:**`, in phase 9.
