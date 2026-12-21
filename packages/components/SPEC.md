# Components specification

This document holds the rules that apply to every component. It is part of the Tessere specification: read [section 3 of the top-level SPEC.md](../../SPEC.md#3-components) first, which explains what a component is and holds the requirements every component must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../SPEC.md#about-this-document).

Each folder here is a separately published package named `@tessere/<folder>`: a component, which extends Tessere and which a distribution chooses in its service definition, or a library that the listener and the connector of one protocol share, such as `@tessere/kafka` or `@tessere/grpc`. What every distribution has, and none chooses, such as the DSL and the CLI, is a system package, in [`packages/system`](../system) ([section 2 of the top-level SPEC.md](../../SPEC.md#2-system)). A component that provides types for the service wiring MUST publish a component manifest, `manifest.yaml` at the package root (CORE-016, see the [manifest SPEC](../system/manifest/SPEC.md)). The protocol libraries provide no types, so they have none. Each component stands on its own: which may share code, or depend on another, and why code that looks alike is no reason to, is in [section 3.1 of the top-level SPEC.md](../../SPEC.md#each-component-stands-on-its-own) (COMP-001 to COMP-004). Each component MUST have its own `SPEC.md` (NFR-011) with its details, including how it implements the requirements of the Core interfaces such as debugging (DBG-011, see [Debugging](#debugging)), and its status. See [workflow/SPEC.md](workflow/SPEC.md) for an example.

## Naming

Components that implement a kind of integration are named `<kind>-<type>`. The kind comes first, so related components sort together.

| Kind       | Pattern             | Examples                                                                  |
| ---------- | ------------------- | ------------------------------------------------------------------------- |
| Connector  | `connector-<type>`  | `connector-http`, `connector-kafka`                                       |
| Listener   | `listener-<type>`   | `listener-http`, `listener-kafka`                                         |
| Workflow   | `workflow-<type>`   | `workflow-temporal`                                                       |
| Model      | `model-<type>`      | `model-anthropic`, `model-bedrock`, `model-openai`                        |
| Sink       | `sink-<type>`       | `sink-console`, `sink-otel`                                               |
| Expression | `expression-<type>` | `expression-javascript`, `expression-mustache`, `expression-coffeescript` |
| Telemetry  | `telemetry-<type>`  | `telemetry-otel`                                                          |
| Debugger   | `debugger-<type>`   | `debugger-dap`                                                            |

Other components use a single descriptive name. The standard workflow implementation is `workflow`, and agents, prompt steps and the model contract are `agent`; the root of a script is provided by `service`, and its global configuration by `config`; the logger, which delivers log records to sinks, is `logger`; and the test files of scripts are provided by `test`. A library that the listener and the connector of one protocol share is named after the protocol, such as `kafka` or `soap`. The system packages, among them [`@tessere/core`](../system/core) with the interfaces and types shared by components and the runtime, live in [`packages/system`](../system), outside this folder.

## Units of time

Every duration a component exposes is in milliseconds (NFR-014). For components this means:

- A setting that takes a duration, such as `timeout`, `retryDelay` or `drainTimeout`, is in milliseconds, and its name carries no unit. Its manifest schema is `type: integer`, since a script sets whole milliseconds, and its `description` says the unit, such as `Milliseconds a call may take before it fails.` Its `default` is in milliseconds too: `default: 30000`, not `default: 30`.
- A duration a component measures, such as the `duration` of an event, is in milliseconds and may have a fraction, such as `3.2`. Its schema is `{ type: number, description: Milliseconds }`.
- The TypeScript type of a duration is `number`, and its doc comment says it is in milliseconds. The value is passed as it is to APIs that take milliseconds, such as `setTimeout` and `AbortSignal.timeout`, without converting it.
- A unit of an external system, such as seconds in a protocol header or a client library option, is converted where the component talks to that system, and never reaches the script, the manifest or the events.
- The component's `README.md` gives durations in milliseconds, in its tables and its examples. Examples write large values with numeric separators, such as `timeout = 30_000` (DSL-104).

A component that has a specific need for another unit records the reason in its own `SPEC.md`, and names the setting with its unit, such as `ttlSeconds` (NFR-014).

## Telemetry

A component's spans mirror the script (OBS-011): one for each block of the script that acts while it handles an event, that is tried, checks, calls, answers or runs, nested as the blocks nest, and none for a block that only holds others, such as `Routes` or `Steps`. For each such block:

- **It names the span with Core's `blockSpan(type, id, { reference, source })`**, which gives the name as `debugName` gives it, as the block's frame in the debugger is named, and the attributes that say which block it is: `Route(order)`, `Handler` for a block without an id, and `HttpConnector(@shop)`, with `reference`, for a block that the script reaches through a reference, such as a step's `connector = @shop`; with `tessere.block.type`, `tessere.block.id`, and, from the block's `source` (its `$source`, which its type's manifest names in `construct.args`), `code.file.path` and `code.line.number`. A call block, such as a handler's `Workflow(@order)`, has no span of its own: the run or the call it starts is its span, named for the definition, with the `@`. A span's name never holds a value of an event, or the index of an item: those are attributes. `tessere.component.type` and `tessere.component.id` keep naming the instance that records the span, which the telemetry handle adds (TOTEL-010).
- **It nests the span through the current one.** The code that tries the block starts its span, which is the child of the span current there, and runs the block's work in it, with `span.run` or `telemetry.span`, so that the spans of the blocks inside, started the same way, are its children, as is the span of a block that the script reaches through a reference from it, such as a step's connector. A block instance serves concurrent events, so a span is never kept in one: the code that tries the block holds it.
- **It builds the name and attributes once (OBS-006).** They are the same for every event, so the component builds them the first time it records the block's span while telemetry is on, and keeps them, as `ConnectorStep` keeps its frame: never while telemetry is off.
- **It sets the values of an event after the span starts, through Core (OBS-012 to OBS-016).** The values that change with each event, those the block's `traced` map names (OBS-013) and those of a kind the operator captures (OBS-014), are never part of the span's name, nor of the attributes built once. They are set after the span starts, only while `span.isRecording()`, through Core's `traced(span, values)` and `capture(span, kind, values)`, which do nothing for a provider without them, rather than record values unmasked. The component masks what a schema marks `sensitive` as `‹sensitive›`, as its debug points do (OBS-015), and gives the values as they are: the engine masks the script's secrets, writes the values, cuts them and keeps a span's captures within their budget, with Core's helpers (OBS-016). For a kind, the component first checks `captures(telemetry, kind)`, and keeps nothing for it, not even a closure, while it is false; it gives `capture` a function, which the span calls only when it ends, if it qualifies, so that what a span that succeeds holds is never built under `failed`. It captures only the values it already holds, never reads or copies a stream for them, and records a binary value by its type and size. What a call or a request carries, it captures with Core's helpers, inside the function it gives `capture`, so that every component does so alike (CORE-055): the headers the operator names with `headerAttributes`, which never gives one of OBS-012; a URL with `redactedUrl`, or a query with `redactedQuery`; a body with `capturedBody`; and the causes of the error it failed with, as `tessere.error.causes`, with `errorCauses`. Its SPEC's Telemetry section names the attributes each kind gives, and, for a listener, what its protocol refuses; its Debugging section stays as it is, since the values are the same.
- **It gives the span its kind.** The span of an incoming event is the outermost span of the service's work, and the span of a call to another system the innermost of the call, which writes its own trace context into it. Both keep the kind and the attributes that their protocol's conventions give them, such as `server` or `client` and `http.route`. Every other span is `internal`.
- **It records a tested condition.** A block whose condition is evaluated has a span, with the result as `tessere.condition`; a span whose condition is false ends at once, and doesn't fail. A block that is never tried has none.
- **It records an error where it occurred.** An error is recorded on the span of the block where it occurred, as its status, `error.type` and message, and fails each span it passes through as it is thrown, up to the component that handles it, which answers as its protocol says: in an HTTP listener, a refused call fails `HttpConnector(@warehouse)`, its step, `Workflow(@order)` and `Handler`, and the listener's 500 fails the route's span and the request's.
- **It mirrors its event's outcome in the span of a route.** The span of what is a route to its listener, such as a `Route`, a `Schedule` or a `Watcher`, fails or not as its event does, with the same `error.type`: for HTTP, a 5xx fails it and a 4xx doesn't. Its event's own attributes, such as `tessere.outcome` and the session's, stay on the event's span.
- **It emits a listener's own events in the listener's span.** A listener's events, such as `request.received`, `request.completed` or a message's or a run's outcome, are emitted in the listener's span, whatever block's span is current, so that their records carry it, while what the script's blocks do, and their records, stays in their own spans.
- **It names a block reached through an alias with `@`, and a replacement without it.** A block that the script reaches through an alias, the same instance as a definition at the listener's or the app's level, is named with `@`, as `Output(@json)` or `Handler(@lookup)`. A listener-level block tried in place of a response of the listener's own, such as `Responder(not-found)` (LHTTP-015), is named without `@`, and its span is the child of the span current where the failure it answers is handled, such as the handler's whose call failed, or the listener's, for an event that no route takes. A response the listener builds itself, with no block, has no span: its outcome is on the event's span.

While a component's `$telemetry` is not `enabled`, as while telemetry is off, the component builds nothing for it (OBS-006): it starts no span, but uses `NOOP_SPAN`, or runs the work itself rather than through `span`; it records no measurement; and it builds no span name, attributes or carrier for them. It reads `enabled` where it would record, each time, since a handle is off until the service starts:

```ts
let span: ISpan = NOOP_SPAN;
if (this.telemetry.enabled) {
  // Built for each step the first time telemetry is on, and kept: they are the same for every event.
  const named = (this.named[id] ??= blockSpan(step.getType(), step.getId(), { source: step.getSource() }));
  span = this.telemetry.startSpan(named.name, { attributes: named.attributes });
}
```

Attributes set on a span after it starts are built only when `span.isRecording()` is true, which is false while telemetry is off and while the trace isn't sampled. The component's tests check its spans' names, parents, kinds and attributes with `RecordingTelemetry`, and the rule of OBS-006 with `new RecordingTelemetry(false)`, whose handles are off but still record what they are asked to: a component that follows it records nothing. For what it captures, they give `RecordingTelemetry` the kinds and when, as `new RecordingTelemetry(true, { capture: ['params'], when: 'always' })`, and check its `captureCalls`, which counts what a component gave a span to capture, and `capturesBuilt`, which counts the functions a span called: none while a kind isn't captured, and none under `failed` for a span that succeeded.

## Debugging

A component's debugging is specified with the rest of its design, never added afterwards (DBG-011), so that debugging covers the components added after the debugger was first built as it covers the first ones. Each component with a manifest has a section of its `SPEC.md` named Debugging, and a proposal for a component has one too. For each kind of its types (CORE-019), it says:

- The debug points the component reports (CORE-011): when each is reached, at which definition of the script, and what it exposes there, by the names that definition's expressions read it as.
- What it masks in what it exposes: the values of secrets (NFR-002), and those a schema marks `sensitive` (WF-024).
- What keeps running while an execution is paused at one of its points, such as a broker's session timeout or a client waiting for a reply.

A component that reports no points says why, such as a sink, which takes no part in an execution.

The `specs` step of `npm run lint` (`scripts/check-specs.mjs`) fails for a component with a manifest whose `SPEC.md` has no Debugging section, or one whose text starts with "To be specified".

## Defaults

A manifest's `default` is more than documentation: the builder passes it to the component in place of a property the script leaves out (CORE-020), and a ConnectorStep's `options` get the defaults of its connector's `request` in the same way (CONN-008). The component can't tell a default from a value the script gave. For components this means:

- A property has a `default` only when the code treats a property that isn't given as it treats that value given, as a `timeout` does.
- A property that isn't given, where the code reads that otherwise, has no `default`, and its `description` says what applies instead, which the code applies. Such a property is one that some uses refuse, or one that may be given in another way, which the code checks isn't given twice. connector-redis does so: a default `offset` in its request would reach every command, and `HINCRBY`, which takes none, would refuse it; and a default `database` would clash with a `url` that names its database, as `/2`. Both say what applies in their description, and neither declares a default.
- A unit test that constructs the class gives only what it gives, and never sees the manifest's defaults. Only a script run end to end shows what reaches the component, so a component whose manifest declares defaults has a test in `packages/qa` that runs a script on it, as `packages/qa/src/Redis.test.ts` does (NFR-019).

## Constructors

A script never calls a constructor: the service locator does, with the arguments `construct.args` lists (CORE-020). Code that creates components with `new` calls it directly, such as with `@tessere/framework` (FW-009), so a constructor is written to be read at its call site, where its types are checked (FW-010):

- First, positionally, what the component can't do without: its id, when its type requires one, the properties it needs, and what is injected, such as `$context`, `$events` and `@Logger`.
- Then one object, last and optional, with everything it may leave out, by name: the attributes and the child blocks a script may omit, and an id its type makes optional. Its type is exported as `<Class>Options`, such as `HandlerOptions`, and a key is undefined to leave the value out. The manifest builds the object with an argument written as an object of names, such as `{ id: $id, store, responders: Responders }` (CORE-020).

```ts
const handler = new Handler({ workflow: call, responders: [new HttpResponder({ id: 'greeting', body })] });
```

So that a call site never passes `undefined` for a value it doesn't give, and arguments of the same type, such as the resolvers of a responder's `condition`, `headers` and `body`, can't be swapped without the compiler noticing. `service`, `workflow` and `listener-http` follow this, with the types the OpenAPI listener takes from the HTTP listener; other components move to it when they are next changed.

## Install scripts

A component's dependencies are installed without running their install scripts where a distribution's image installs them, as its Dockerfile does ([packages/tessere/SPEC.md](../tessere/SPEC.md#4-docker-image)), and wherever npm 12 or later hasn't been told to allow them. A component that needs a dependency's install script, such as one that downloads a native binary, names the dependency in its `package.json`, as `"tessere": { "installScripts": ["<package>"] }`, so that the image runs that script, and no other. It makes the dependency optional (`optionalDependencies`), so that a platform where the script fails still installs the distribution, and loads it when it is first used, never when the component is imported, so that a script that doesn't use the component runs without it. When it can't be loaded, the component fails with an error that says how to run the script. `@tessere/kafka` does so for Kafka's client.

## Licenses

A component is under Apache-2.0, as every package of the repository is (NFR-020): its `package.json` gives `"license": "Apache-2.0"`, and it holds copies of the root `LICENSE` and `NOTICE`, with `NOTICE` in its `files`, since npm publishes a `LICENSE` of its own accord but not a `NOTICE`.

- **Its dependencies.** A dependency, and what it installs, is under a permissive license (NFR-021), checked before the component takes it. The component's `SPEC.md` names the libraries it is built on, and their licenses, where it describes them, as the [gRPC SPEC](grpc/SPEC.md) does.
- **What it copies.** Code or content that a component copies from another project keeps that project's copyright notice and carries its license's text, in the file that holds the copy and in what the component serves or writes from it (NFR-022), as GraphiQL's page does in [the GraphQL listener](listener-graphql/SPEC.md).

## A chapter for the agent skill

A component MAY have a chapter, which `tessere export skills` gives to a coding agent that writes scripts for a distribution with the component (SKILL-002, [CORE-016](../system/manifest/SPEC.md#1-component-manifests)). Most components need none: the manifest already tells the agent which blocks the component has and what each takes, through `tessere export components --type`. A chapter is worth writing for what the manifest can't say, such as how the blocks behave together, a mistake that `tessere validate` accepts without a word, or how to mock the component in a test.

- **What goes in.** The behavior, the mistakes, an example, and how to test it. For a block's options it sends the reader to `tessere export components --type <Block>`, and doesn't repeat them.
- **What stays out.** Another component's blocks (SKILL-004): a chapter names only its own blocks and those that every distribution starts with, since a distribution may leave the others out. It doesn't link to another chapter either, and it doesn't use `util`, whose helpers a distribution chooses.
- **Where it is.** `skill/chapter.markdown` in the package, named in its `package.json` as `"tessere": { "skill": "skill/chapter.markdown" }` beside the manifest, and listed in `files`. It is `.markdown`, since an image deletes every `.md` file. The scripts that its code is taken from, `skill/index.tess` and its tests `skill/index.test.tess`, stay in the repository and out of `files`. The `examples` and `skills` steps of `npm run lint` check them (SKILL-003), and [CONTRIBUTING.md](../../CONTRIBUTING.md#skills) says how to write one.

## Unit tests

Each module of a component has its own unit tests, beside it in `src/` (NFR-015). For components this means:

- A module is tested through its exports, with the inputs and results its callers use, rather than through the parser, the validator or the component that calls it. A pure function, such as one that reads a literal or checks a value against a schema, is tested with a table of cases covering each kind of input.
- Other components and Core services a module needs are replaced by stand-ins written in the test, such as a fake expression engine or resolver, so that a failure points at the module.
- A module that talks to an external system, such as a database, a broker or a provider's API, is tested against a stand-in that runs in the test, never against the system itself (NFR-017). The best stand-in is a server of the test's own on a free port that speaks the system's protocol and returns the replies the test scripts, because the real client library then runs too, and the tests show what it sends and what the module makes of its replies. connector-mongodb's and connector-mysql's `Driver.test.ts`, and connector-redis's and connector-neo4j's `RedisConnector.test.ts` and `Neo4jConnector.test.ts`, are examples. An engine that runs inside the test, such as PGlite for Postgres, also counts. Where neither is practical, a stand-in for the client library replaces it, written to behave as the library's source shows. Many components use both kinds: the stand-in for the library to reach every branch, and the stand-in for the server to show that the library behaves as assumed.
- A unit test is never skipped because a system is not available, such as a suite that runs only when an environment variable names a server. What only the real system can show belongs in end-to-end tests against it, in [packages/qa/systems](../qa/systems), which `npm run test:systems` runs (NFR-024).
- Every script, document and data file a test uses is its own, written in the test or kept in the component for its tests, never one of `examples/` or `docs/` (NFR-018). A test that needs a script like an example's writes one with only what it checks, as a string, and writes it to a temporary directory of its own when the code reads files.
- A module that only declares types, or only wraps Node.js core functionality or a library without logic of its own, needs no tests of its own.
