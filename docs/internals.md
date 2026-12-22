# Tessere Internals

This guide is for software engineers who build Tessere components, or work on Tessere itself. It explains how Tessere is put together, how a script becomes a running service, and how to write components. Distribution maintainers, who choose the components an organization's scripts can use and publish them, have a guide of their own: [Building a distribution](distro.md). It assumes you know TypeScript, Node.js and npm, and that you have read the [User Guide](user-guide.md), which covers what script authors see.

The specifications are the authority on what each part must do. This guide explains how the parts fit together and links to the requirements, by their ids, such as CORE-020. Start with the top-level [SPEC.md](../SPEC.md); each package also has a `SPEC.md` of its own, with a Status section that says what is implemented.

> Tessere is in early development. Interfaces, the manifest format and the service definition can still change between minor versions.

## Contents

- [Architecture](#architecture)
- [From script to running service](#from-script-to-running-service)
- [Following one request through the code](#following-one-request-through-the-code)
- [Working in the repository](#working-in-the-repository)
- [Writing a component](#writing-a-component)
- [Core contracts](#core-contracts)
- [Kinds of component](#kinds-of-component)
- [Distributions](#distributions)
- [The skill for coding agents](#the-skill-for-coding-agents)
- [Using the runtime as a library](#using-the-runtime-as-a-library)
- [Conventions](#conventions)

## Architecture

Tessere is built in layers. Each depends only on the layers below it:

```
system/*  <──  components/*  <──  runtime  <──  distro  <──  distributions: tessere (the Standard Distribution) and your own
```

| Layer             | Package                                             | What it is                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **System**        | `@tessere/core` and the others in `packages/system` | What Tessere is built from, which every distribution has: `@tessere/core`, the interfaces and types every other package shares (listeners, connectors, workflows, the service, expressions, logging, events and the service model); the DSL, `@tessere/dsl`, with `@tessere/manifest` and `@tessere/schema`; and the CLI, `@tessere/cli`, with `@tessere/console` |
| **Components**    | `@tessere/<component>`                              | What extends Tessere, each its own package, which a distribution chooses: the workflow engine, listeners, connectors, sinks, the logger and the expression engines                                                                                                                                                                                                |
| **Runtime**       | `@tessere/runtime`                                  | Loads a distribution, creates components from a service model, and runs them: `ServiceLocator`, `Builder` and `Processor`; and the runtime engine, `Runtime`, that every distribution runs scripts on                                                                                                                                                             |
| **Distro**        | `@tessere/distro`                                   | What every distribution is built on: the `tessere` command, `main`, on the runtime engine, and its `distro` commands, which set a distribution up                                                                                                                                                                                                                 |
| **Distributions** | `@tessere/tessere`, and your own                    | The Standard Distribution: `@tessere/distro` wired with the standard components. A custom distribution is a package like it                                                                                                                                                                                                                                       |

The rules that keep the layers apart:

- A system package depends only on other system packages (SYS-001), and `core` on none. An ESLint rule refuses any other `@tessere` import in `packages/system`.
- Components may depend on system packages, never on the runtime, `distro` or a distribution, and on other components only [for the reasons the specification gives](../SPEC.md#each-component-stands-on-its-own) (COMP-001 to COMP-003).
- The runtime depends on system packages and components: the manifest reader and the schema language, which it reads manifests and values with, and the DSL and the test component, which its runtime engine is built from. It doesn't decide which components a service uses: the distribution's service definition does.
- `@tessere/distro` depends on the runtime, and on the CLI and its console, which its `tessere` command is built from.
- A distribution depends on `@tessere/distro` and on the components it wires, and on nothing else, so that a component it leaves out isn't installed with it.
- Components keep their own code, also where it looks alike (COMP-001). What they may share belongs in `core`, in another system package, or in the library of their protocol or product (COMP-002), not in the runtime.

`tsc -b` project references reject a dependency cycle between packages, and the madge check in `npm run lint` rejects one within a package.

## From script to running service

`tessere run --script index.tess` goes through these steps. [Following one request through the code](#following-one-request-through-the-code) does so in more detail.

1. **Load the distribution.** `ServiceLocator.create(services.yaml)` reads the service definition, loads the manifest and the module of each component package it lists, checks that every type's class is exported, and creates the shared services. The result is the **service locator**, which can create an instance of any type by name.
2. **Read the script.** `Dsl.process` parses the script and the files it imports, checks them against the manifests, and produces the **service model**: a tree of nodes, one per block, each with its type, kind, id, attributes and children. Expressions, placeholders and references stay marked objects, with a `$__value__` key, because nothing is evaluated yet.
3. **Build.** `Builder.build` turns each node into values, children first. It evaluates the service's `Config`, then every value its manifest marks as evaluated at instantiation. It compiles every value marked as evaluated at run time into an `IResolver`. It hands the values to `ServiceLocator.instantiate`, which checks them against the type's schema, converting strings where the schema expects numbers or booleans, and calls the class as `construct` says. The root node gives the service, an `IService`.
4. **Start.** `Processor.start` starts each of the service's listeners with a workflow resolver, which runs a workflow by id, and the service's config.
5. **Stop.** On `SIGINT` or `SIGTERM`, `Processor.stop` stops the listeners, each of which lets the requests in progress finish. `ServiceLocator.close` then flushes the shared services that hold anything back, such as the logger.

| Step    | Package                               | Code                                                                                                    |
| ------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Command | `@tessere/distro`, `@tessere/runtime` | [TessereCli.ts](../packages/distro/src/TessereCli.ts), [Runtime.ts](../packages/runtime/src/Runtime.ts) |
| Load    | `@tessere/runtime`                    | [ServiceLocator.ts](../packages/runtime/src/ServiceLocator.ts)                                          |
| Read    | `@tessere/dsl`                        | [Dsl.ts](../packages/system/dsl/src/Dsl.ts)                                                             |
| Build   | `@tessere/runtime`                    | [Builder.ts](../packages/runtime/src/Builder.ts)                                                        |
| Run     | `@tessere/runtime`                    | [Processor.ts](../packages/runtime/src/Processor.ts)                                                    |

`tessere test` uses the same steps, with a test file attached. `TestFileFinder` picks the test files of the path it is given, and finds the script of each: the main files nearest to the test file, which `Dsl.isMainFile` tells by their first block, that hold the file it tests, `quote.tess` for `quote.test.tess`, by importing it or being it, which `Dsl.files` says ([TestFiles.ts](../packages/runtime/src/TestFiles.ts)). `Dsl.process` checks the script with each test file's `TestSuite` as a block of its root, given by the `attach` option, so that the test file's references and expressions are checked against the script's definitions and `Config`. `planTests` of `@tessere/test` works out, for each test, the nodes to build in place of the script's: its mocks, and a mock that refuses every call for each other connector and model. `Builder.session` builds only what the test reaches, with those substitutes and the test's `fixtures` given by name, which the expressions of the test file read wherever its manifest's `instantiationScope` or `scope` names them, and `listenerContext` gives the test what a listener would be started with, without starting any. The test runs its call, and checks what it gave, then how the mocks were used ([Runtime.ts](../packages/runtime/src/Runtime.ts), [the test SPEC](../packages/components/test/SPEC.md)).

Two halves make up the **service wiring** the script is checked against and built from:

- The **manifests**, one per component package, declare the types the package provides, and how each is built. A component's author writes it.
- The **service definition**, `services.yaml`, one per distribution, lists the packages and declares the shared services. The distribution maintainer writes it.

## Following one request through the code

This section follows `tessere run --script examples/hello-workflow/index.tess`, and one `POST /hello` request to it, through the packages that do the work. [`examples/hello-workflow/index.tess`](../examples/hello-workflow/index.tess) has one route, `Route(hello)`, whose handler calls the workflow `greet`.

These packages did the work, in this order:

```
tessere run --script index.tess
│
├─ bin.ts             The Standard Distribution's command: hands the distribution,
│                     its name, version and services.yaml, to @tessere/distro's.
├─ main               Parses the command line and loads .env.
│
├─ Runtime.create     Sets up the service locator from packages/tessere/services.yaml:
│                     the component packages, their manifests and the shared services.
│
└─ Runtime.start      Logs which distribution, and which version, runs the service.
   ├─ Dsl.process       Parses the script and checks it against the manifests.
   │                    The result is a service model: a tree of blocks.
   ├─ Builder.build     Turns each block into values, and has the service locator
   │                    check them and create the instance. The root block gives a Service.
   └─ Processor.start   Starts the service's listeners.
                        The HTTP listener opens port 8080.
```

| Step               | Package            | File                                                                                         |
| ------------------ | ------------------ | -------------------------------------------------------------------------------------------- |
| Distribution       | `@tessere/tessere` | [bin.ts](../packages/tessere/src/bin.ts), [services.yaml](../packages/tessere/services.yaml) |
| Command line       | `@tessere/distro`  | [TessereCli.ts](../packages/distro/src/TessereCli.ts)                                        |
| Runtime            | `@tessere/runtime` | [Runtime.ts](../packages/runtime/src/Runtime.ts)                                             |
| Service locator    | `@tessere/runtime` | [ServiceLocator.ts](../packages/runtime/src/ServiceLocator.ts)                               |
| Parse and validate | `@tessere/dsl`     | [Dsl.ts](../packages/system/dsl/src/Dsl.ts)                                                  |
| Build              | `@tessere/runtime` | [Builder.ts](../packages/runtime/src/Builder.ts)                                             |
| Run                | `@tessere/runtime` | [Processor.ts](../packages/runtime/src/Processor.ts)                                         |

### The distribution: `services.yaml`

Before it reads your script, the runtime needs to know which block types exist and which classes implement them. That is the distribution's job, and the distribution is the first thing `Runtime.create` takes: its name, its version and its service definition. The Standard Distribution's [bin.ts](../packages/tessere/src/bin.ts) gives the `tessere` command of `@tessere/distro` its own, whose service definition is [`packages/tessere/services.yaml`](../packages/tessere/services.yaml), and the command passes it on as `Runtime.create(distribution)`. A different distribution gives its own instead.

`services.yaml` has four parts:

- **`components`**: the packages whose types scripts can use, such as `@tessere/listener-http`. Each package names its manifest in its `package.json`, under `tessere.manifest`.
- **`services`**: shared services, created once and passed to every component that asks for them, such as `Logger`. An argument written `%env(LOG_LEVEL)%` is read from the environment.
- **`expressions`**: the expression engines. `{{ ... }}` uses the default, JavaScript; `(mus){{ ... }}` uses Mustache, and `(pour){{ ... }}` CoffeeScript.
- **`events`**: the shared services that receive the events components emit, such as a request that was answered. The logger is one: it writes them to the app log ([Logs](tutorial.md#9-logs) in the tutorial).

`ServiceLocator.create` reads the file, loads each package's manifest and module, checks that every type's class is exported, and creates the shared services. The result is the **service locator**: it creates an instance of any type by name, as the type's manifest says.

### Manifests: what a block means

Each component package has a `manifest.yaml` that describes the types it provides to scripts. Here is part of [`packages/components/listener-http/manifest.yaml`](../packages/components/listener-http/manifest.yaml):

```yaml
types:
  HttpListener:
    kind: listener
    export: HttpListener # the class the package exports
    id: required # written as HttpListener(api)
    schema: # the attributes and child blocks it accepts
      ...
    events: # what it reports, such as request.completed, and at which level
      ...
    construct: # how to build it
      args: [$id, Config, '@Logger', $events, $context, { description, session: Session }]
      calls:
        - method: setResponders
          args: [Responders]
        - method: setRoutes
          args: [Routes]
    types:
      Route: # only valid inside an HttpListener
        ...
        construct:
          args: [$id, method, path, Handlers]
```

The DSL uses the `schema` to validate a script: which attributes a block accepts, which children it can have, and where expressions may appear. The service locator uses the `schema` again to check the values an instance is created from, and `export` and `construct` to create it. `events` lists what the type's instances report, each with a level its developer chose.

### The service model

`Dsl.process` turns the script into a service model: one node per block, with its type, id, attributes and child blocks. The `Route(hello)` block becomes roughly:

```js
{
  type: 'HttpListener/Route',
  kind: 'route',
  id: 'hello',
  attributes: { method: 'POST', path: '/hello' },
  children: {
    Handlers: [
      {
        type: 'HttpListener/Handler',
        children: {
          Workflow: { type: 'HttpListener/Handler/Workflow', id: 'greet', target: <reference to greet>, attributes: { params: <expression> } },
          Responders: [ { type: 'HttpListener/Responder', id: 'greeting', ... } ],
        },
      },
    ],
  },
  source: { file: 'examples/hello-workflow/index.tess', line: 25, column: 7 },
}
```

Expressions, references and placeholders are kept as marked objects (`{ $__value__: 'expression', ... }`). The DSL checks them, but nothing is evaluated yet.

### The builder and the service locator: from model to instances

Neither knows any component. The builder turns each node into values: the block's id, its attributes, and its child blocks, which it builds first. It passes them to the service locator's `instantiate`, which checks them against the type's schema and calls the class with the arguments `construct` lists. For the route above:

| `construct` argument  | Comes from                            | Value                |
| --------------------- | ------------------------------------- | -------------------- |
| `$id`                 | the block's id                        | `'hello'`            |
| `method`, `path`      | attributes                            | `'POST'`, `'/hello'` |
| `Handlers`            | a child list, each built first        | `[Handler]`          |
| `@Logger` (elsewhere) | a shared service from `services.yaml` | the system logger    |
| `$events` (elsewhere) | the service locator                   | the block's emitter  |

So the route is built as `new Route('hello', 'POST', '/hello', [handler])`, and the handler, before it, with its call, `new WorkflowCall('greet', { params })`: the id of the workflow it calls, and an object with what the block may leave out, here its parameters.

Before that, the service locator checks the values against the schema, so a component always gets what its manifest declares. A string where the schema expects a number, an integer or a boolean is converted first, if it is written exactly as that value, such as `"8080"` from an environment variable. Anything else that doesn't fit stops the start, naming the block, the property and the value:

```
Cannot build HttpListener 'api' at index.tess:19:5: Config.port must be an integer, not 'abc'
```

The builder evaluates values in two ways:

- **When the service starts.** The service's `Config` block is evaluated first, top to bottom, so that every other value can read `config`. `%env(NAME)%` and `%secret(NAME)%` are read from the environment at this point.
- **For each request.** A property the manifest marks `expression: runtime`, such as a workflow call's `params` or a responder's `body`, is compiled once and given to the component as a resolver. The component calls `resolve(context)` for each request, with names such as `request` or `workflow` in the context.

A reference such as `connector = @billing` gives the same instance as the `HttpConnector(billing)` block itself, because each block is built once, and so does an alias such as `Handler(@check-token)`.

The root block, `Service`, gives a [`Service`](../packages/components/service/src/index.ts) instance. It holds the listeners, workflows and config.

### Starting

Once the script is valid, and before it is built, `Runtime.start` starts the distribution's telemetry provider, if it has one, so that what components do while they are built, such as checking their queries, is recorded too. `Processor.start` then gets the service's config and starts each listener with three things:

- a **workflow resolver**, a function that runs a workflow by id: `(id, params) => service.getWorkflow(id).run(params, config)`. Listeners never see the service.
- the **config**, for the listener's own expressions.
- **`execute`**, which starts the execution of a request ([A request](#a-request)).

What a listener does with a request is its own: the `Processor` knows nothing about routes, handlers or responders.

The HTTP listener registers each route with Fastify and opens its port.

### A request

A `POST /hello` request runs through [`HttpListener`](../packages/components/listener-http/src/HttpListener.ts):

1. **Start the execution.** The listener calls `execute` with the request. The runtime creates the request's execution context, which holds `config`, `request`, the `session`, with an id of its own, `workflow` and `vars`, and evaluates the listener's `Session` block, if it has one. Everything that follows runs in it, so every log record of the request names its session.
2. **Map.** The route's first handler evaluates its workflow call's `params` with those values in scope, which gives `{ name: 'Ada' }`. If the expression fails, the script has a mistake, and the response is a 500.
3. **Run.** The listener calls the workflow resolver with `greet` and the parameters. [`Workflow.run`](../packages/components/workflow/src/index.ts) checks them against the `Params` schema: a missing `name` throws `WorkflowParamsError`, a mistake in the script too, which the listener turns into a 500. Then it runs each step with `config`, `params` and `state` in scope. Its result is the value of the last step, `{ message: 'Hello, Ada!' }`, checked against the `Result` schema. The listener sets it on the execution as `workflow`.
4. **Respond.** The first of the handler's responders whose `condition` holds builds the response, reading `workflow`. A responder without a condition always matches. If none matched, the response would be a 500: a handler that calls a workflow answers the request, and only one that calls none, such as a check of a header, lets the next handler run.

A workflow that throws gives a 500, and so does a request that no handler answers. However the request ends, the listener emits one event that says how, such as `request.completed` or `request.rejected` ([Logs](tutorial.md#9-logs) in the tutorial).

### Stopping

On Ctrl+C or SIGTERM, the `tessere` command stops the service. `Processor.stop` stops each listener, which lets requests in progress finish (by default within 10 seconds). Then the service locator closes the connectors, flushes the shared services, the logger among them, and flushes the telemetry provider last, so that it exports what the logger's last records gave it.

## Working in the repository

The repository is a TypeScript monorepo of separately published npm packages. [CONTRIBUTING.md](../CONTRIBUTING.md) describes its layout, setup and commands, and [AGENTS.md](../AGENTS.md) the rules automated tools follow in it. In short:

```bash
nvm use
npm install
npm run build          # type-checks and builds every package, in dependency order
npm run format         # Prettier, before checking
npm run lint           # ESLint with type information, Prettier's check, circular imports
npm test               # builds, then runs Jest on src/**/*.test.ts
npm run test:packages  # packs every package and checks the tarballs
```

Each command takes package names to act on fewer packages, such as `npm test workflow runtime`. Packages import each other through their `dist/`, so rebuild after changing one before you check another. After deleting or renaming source files, run `npm run clean` first, since `tsc -b` doesn't remove stale output. The pre-commit hook runs `lint`, `test` and `test:packages`, as CI does.

## Writing a component

A component is a package that provides types to scripts, or a service to distributions, by implementing Core's contracts. This section builds a small connector, `SmsConnector`, to show each part.

### The package

Name the package after its kind and technology, such as `connector-sms` ([naming](../packages/components/SPEC.md#naming)). A component in this repository lives in `packages/components/<name>/`:

```
connector-sms/
├── package.json     Name, exports, dependencies, and "tessere": { "manifest": "manifest.yaml" }
├── tsconfig.json    Extends tsconfig.base.json, with references to the packages it imports
├── manifest.yaml    The types it provides to scripts
├── README.md        How to use it, for script authors
├── SPEC.md          What it must do, and its status
├── LICENSE          A copy of the root LICENSE
├── NOTICE           A copy of the root NOTICE
└── src/
    ├── index.ts
    └── index.test.ts
```

To add it:

1. Copy `package.json`, `tsconfig.json`, `README.md`, `LICENSE` and `NOTICE` from an existing component, and update `name`, `description`, `keywords`, `homepage` and `repository.directory`. Keep `manifest.yaml` and `NOTICE` in `files`, and test files out of it.
2. Add the package to the `references` of the root `tsconfig.json`, then run `npm install` to link it.
3. For each package it imports, such as `@tessere/core`, add a dependency with `npm install @tessere/core -w @tessere/connector-sms`, and a `references` entry in its `tsconfig.json`. Use `dependencies`, not `devDependencies`, even for type-only imports, since the published declarations import them.

A dependency whose install script must run, such as one that downloads a native binary, is optional, loaded when it is first used, and named in `"tessere": { "installScripts": [...] }`, so that a distribution's image runs its script ([Install scripts](../packages/components/SPEC.md#install-scripts)). `@tessere/kafka` does so for Kafka's client.

A component outside this repository is an ordinary npm package with the same `package.json` field and manifest.

### The manifest

`manifest.yaml` declares each type the package provides: its kind, the export that implements it, a JSON Schema for its blocks, how an instance is built, and the events it emits. It is data only, so tools read it without running the component (CORE-016, CORE-017). The [manifest SPEC](../packages/system/manifest/SPEC.md) is the full reference.

```yaml
# Manifest of @acme/connector-sms: the types it provides to scripts.
types:
  SmsConnector:
    kind: connector
    export: SmsConnector
    description: Sends text messages.
    id: required
    schema:
      type: object
      properties:
        description: { type: string, description: 'A note on what it is for, for those who read the script.' }
        Config:
          type: object
          description: The SMS API it calls.
          properties:
            apiUrl:
              type: string
              format: uri
              description: The API's URL, such as `https://sms.example.com/v1`.
              x-tessere: { expression: instantiation }
            apiKey:
              type: string
              description: The key the API wants.
              x-tessere: { expression: instantiation }
          required: [apiUrl, apiKey]
          additionalProperties: false
      required: [Config]
      additionalProperties: false
    # What a ConnectorStep gives the connector, in its options.
    request:
      type: object
      properties:
        to: { type: string, description: The phone number to send to., x-tessere: { expression: runtime } }
        text: { type: string, description: The text of the message., x-tessere: { expression: runtime } }
      required: [to, text]
      additionalProperties: false
    # What the connector gives the step, which stores it.
    response:
      type: object
      properties:
        id: { type: string, description: The id the API gave the message. }
      required: [id]
      additionalProperties: false
    events:
      message.sent:
        level: debug
        message: The message was sent
        data:
          type: object
          properties:
            duration: { type: number, description: Milliseconds }
    construct:
      args: [$id, Config, $events, { description }]
```

| Key           | What it says                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `kind`        | The kind of component, which decides where a block of this type can go (CORE-019)                                      |
| `export`      | The name of the package export that implements the type                                                                |
| `description` | One sentence, which tools show. Give each entry of the block one too, in its schema                                    |
| `id`          | Whether a block of this type takes an id: `required`, `optional` or `none`                                             |
| `schema`      | A JSON Schema for the block, in the profile of CORE-029                                                                |
| `request`     | For a connector, which must have it: a JSON Schema for a `ConnectorStep`'s `options` ([Connectors](#connectors))       |
| `response`    | For a connector: a JSON Schema for what `do` gives, which a test's mock is checked against ([Connectors](#connectors)) |
| `events`      | The events its instances emit (CORE-039)                                                                               |
| `construct`   | The constructor's arguments, `args`, and methods to call after it, `calls` (CORE-020)                                  |
| `types`       | Nested types, visible only inside blocks of this type, such as `HttpListener`'s `Route` (CORE-021)                     |

The kinds are `service`, `config`, `connector`, `listener`, `route`, `handler`, `call`, `validator`, `responder`, `workflow`, `step`, `sink`, `logger`, `model` and `agent`. Core defines them, so a new kind is a change to Core.

#### The schema

The schema describes a block as an object, and each of its properties is one entry of the block. The property's name decides how the entry is written in a script (CORE-028):

| Property                                                | Written as                       | Example                                    |
| ------------------------------------------------------- | -------------------------------- | ------------------------------------------ |
| Lower-case name, any schema                             | An attribute                     | `timeout = 30_000`                         |
| Upper-case name, `type: object`                         | A data child, holding attributes | `Config`, with `port = 8080` below it      |
| Upper-case name, `x-tessere.component`                  | A component child                | `Handler`, with its entries below it       |
| Upper-case name, `type: array` of `x-tessere.component` | A collection of components       | `Routes`, with `Route(a)` below it         |
| The same, with `x-tessere.inline`                       | The blocks it holds              | `HttpListener(api)`, directly in `Service` |

`x-tessere` says how a value may be written (CORE-018):

| Option         | Value                                                                             | Meaning                                                                                                                                                                                                                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `component`    | `{ kind: <kind> }` or `{ type: <Type> }`, or a list of them                       | The value is a block of that kind or type                                                                                                                                                                                                                                                                                          |
| `reference`    | A kind, such as `connector`                                                       | The value is a reference, `@id`, to a block of that kind                                                                                                                                                                                                                                                                           |
| `expression`   | `instantiation` or `runtime`                                                      | The value, and any value inside it, may be an expression or a template, evaluated at that time                                                                                                                                                                                                                                     |
| `scope`        | A list of names, such as `[request]`                                              | Names in scope for run-time expressions anywhere inside the value, besides `config` and those of enclosing properties                                                                                                                                                                                                              |
| `placeholders` | `true`                                                                            | The value may be a placeholder, such as `%env(NAME)%`. Only `Config` uses it, so that a script reads its environment in one place                                                                                                                                                                                                  |
| `keysOf`       | `{ reference, schema, partial? }`                                                 | The keys of this object must be parameters of the schema block, such as `Params`, of the definition a reference points to; with `partial`, they needn't include the required ones                                                                                                                                                  |
| `schema`       | `true`, or `{ rules?, optional? }`                                                | The child, or each block of the collection, is written in the schema language of scripts, such as a workflow's `Params`; `rules` lets it give `Rules`, `optional` no schema at all                                                                                                                                                 |
| `schemas`      | `{ <name>: { child, of? } }`                                                      | Inside the block or property, the name has the shape of a schema block, such as `params` of `Params`, so that what an expression reads of it is checked                                                                                                                                                                            |
| `inline`       | `true`, on a collection                                                           | The collection's blocks are written directly in the block that holds it, without the collection's name. Only the service uses it, for its definitions, such as its listeners, since their types say what they are                                                                                                                  |
| `exactlyOne`   | A list of entry names, on a type's schema                                         | A block gives exactly one of these entries                                                                                                                                                                                                                                                                                         |
| `atMostOne`    | A list of entry names, on a type's schema                                         | A block gives one of these entries or none, such as a handler's `Workflow` or `Agent`                                                                                                                                                                                                                                              |
| `atLeastOne`   | A list of entry names, on a type's schema                                         | A block gives at least one of these entries, and may give several, such as a validator's parts and its `condition`                                                                                                                                                                                                                 |
| `onlyWhen`     | `{ <entry>: { <attribute>: [<value>, ...] } }`, on a type's schema or an object's | A block gives the entry, and an object the key, only when the attribute has one of the values, written or its default, such as a route's `retryCount`, which only some values of `onFailure` use; `tessere validate` reports the entry otherwise, unless the attribute is an expression or a placeholder. The entry has no default |
| `requiredWhen` | `{ <entry>: { <attribute>: [<value>, ...] } }`, on a type's schema or an object's | A block gives the entry, and an object the key, when the attribute has one of the values, written or its default, such as a route's `deadLetter` for `onFailure` `dead-letter`. The entry has no default                                                                                                                           |
| `firstMatch`   | `{ attribute, per? }`, on a collection                                            | The blocks are tried in order and the first whose `attribute` holds is used, such as a handler's responders; `tessere validate` warns about a block that one above it, without the attribute, always takes first. With `per`, blocks compete only for what that attribute takes, such as the events of an `on`                     |
| `stopsAt`      | A list of entry names, on a collection                                            | The blocks run in order, and none runs after one that gives one of these entries, which make a block always answer; `tessere validate` warns about each block after it. No manifest uses it now                                                                                                                                    |
| `events`       | `true`                                                                            | The value names events, with `*` for a word; each must match an event a type declares                                                                                                                                                                                                                                              |
| `reservedIds`  | A list of ids, on a type's schema                                                 | Ids a block of the type can't have, such as the names a stream uses itself                                                                                                                                                                                                                                                         |
| `reservedKeys` | A list of keys, on an object's schema or a type's                                 | Keys that only the runtime sets, which the object, written as a block or a literal, can't have, such as a `Session`'s `id`                                                                                                                                                                                                         |
| `public`       | `true`, on a property of an event's `data`                                        | The field is safe to show to a client that follows a run                                                                                                                                                                                                                                                                           |

A DSL ignores an option it doesn't know, so that an editor's older DSL can check the scripts of a newer distribution. So a new rule gets an option of its own, and never changes what an existing option means or requires: a DSL that doesn't know it then checks less, rather than reporting what isn't wrong (CORE-018).

A manifest's schemas use a profile of JSON Schema 2020-12 (CORE-029): `type`, `properties`, `required`, `additionalProperties`, `items`, `minItems`, `maxItems`, `enum`, `const`, `default`, `format`, `pattern`, `minimum`, `maximum`, `minLength`, `maxLength`, `title`, `description`, `examples`, and `$defs` with `$ref` at the top level. Combinators and conditionals, such as `oneOf` and `if`, are not allowed: the DSL checks schemas itself, at a precise place in the script, and this profile keeps every rule one it can explain.

A manifest can also add formats to the schema language of scripts, under `formats` at its top level, each a `pattern` or the `export` of a function that checks a value. A component whose blocks check values against a script's schemas, as a workflow does, names `$formats` among its `construct.args` to receive them, and checks values with `@tessere/schema` ([SPEC](../packages/system/schema/SPEC.md)).

Choose the timing of each expression carefully:

- **`instantiation`** for settings: an address, a port, a header sent with every call. The runtime evaluates the value before it creates the component, and the component receives the value.
- **`runtime`** for what depends on each event or step: a request's body, a response's status. The component receives an `IResolver` and evaluates it each time, with the names it puts in scope.

### The class

The export implements the Core interface of its kind, if Core defines one, and receives its constructor arguments in the order `construct.args` lists them:

```ts
import type { Config, IConnector, IEventEmitter } from '@tessere/core';
import { DomainError } from '@tessere/core';

export type SmsConfig = Config & { apiUrl: string; apiKey: string };

/** A message to send: the request of a ConnectorStep's `options`. */
export type SmsRequest = { to: string; text: string };

/** The message the API accepted, which the step stores. */
export type SmsResponse = { id: string };

/** The other system refused the message. */
export class SmsRefusedError extends DomainError {
  readonly code = 'SMS_REFUSED';
}

/** What an SMS connector may take besides its id, its config and its emitter. */
export type SmsConnectorOptions = { description?: string | undefined };

/** Sends text messages through an SMS API. The script type `SmsConnector`. */
export class SmsConnector implements IConnector<SmsRequest, SmsResponse> {
  private readonly description: string | undefined;

  constructor(
    private readonly id: string,
    private readonly config: SmsConfig,
    private readonly events: IEventEmitter<'message.sent'>,
    options: SmsConnectorOptions = {},
  ) {
    this.description = options.description;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  // The type as scripts write it, which a debugger's call stack shows.
  getType(): string {
    return 'SmsConnector';
  }

  getConfig(): Config {
    return this.config;
  }

  async do(request: SmsRequest): Promise<SmsResponse> {
    const start = performance.now();
    const response = await fetch(`${this.config.apiUrl}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.config.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok) throw new SmsRefusedError(`The SMS API answered ${response.status}`);
    const { id } = (await response.json()) as SmsResponse;
    this.events.emit('message.sent', { duration: performance.now() - start });
    return { id };
  }
}
```

A script can then use it like any other connector:

```text
SmsConnector(sms)
  Config
    apiUrl = {{ config.sms_url }}
    apiKey = {{ config.sms_key }}
…
ConnectorStep(notify)
  connector = @sms
  options
    to = {{ params.phone }}
    text = "Your order has shipped"
```

### The values a component receives

Each entry of `construct.args`, and of the `args` of each of `construct.calls`, is one of (CORE-020):

| Entry                             | Gives                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| A property name, such as `Config` | The property's value, or `undefined` if the block doesn't give it and it has no default          |
| `$id`                             | The block's id                                                                                   |
| `$target`                         | For a block whose id is a reference, `Type(@id)`, the instance of the definition it refers to    |
| `$attributes`                     | All of the block's attributes as one object, for a type whose keys are open-ended, as `Config`   |
| `$events`                         | The instance's event emitter ([Events](#events))                                                 |
| `$telemetry`                      | The instance's telemetry handle, an `ITelemetry` ([Telemetry](#telemetry))                       |
| `@Name`                           | The shared service of that name, from the service definition                                     |
| An object of these, by key        | One object with the value of each, without those that are `undefined`; `{ store }` names `store` |

List first what the component can't do without, its id, the properties it needs and what is injected, and give everything a block may leave out in one object, last, as the `SmsConnector` above does with its description. Code that creates the component with `new` then names what it gives, and passes no `undefined` for what it doesn't ([Constructors](../packages/components/SPEC.md#constructors) in the components' SPEC).

By the time the constructor runs:

- Every value has been checked against the schema, so the component gets what its manifest declares. In a script, the DSL has applied the schema's defaults. A component created in code gets only the values it is given, so treat a missing value as its default too, as `ConsoleSink` does with `enabled ?? true`.
- A value marked `instantiation` has been evaluated.
- A value marked `runtime` is one `IResolver` for the whole value, whether or not it holds an expression, so a `body` with `message = "ok"` below it arrives as a resolver too (CORE-037). Call `resolve(context)` each time, with `config` and exactly the names the manifest puts in scope there, and nothing else (DSL-103).
- A child block is an instance, built before its parent, and a collection is an array of instances.
- A reference is the instance of the block it points to.

A collection that other blocks need to find, or that is large, can be passed through a method call after construction, as `HttpListener` does with `setRoutes`.

Values that no schema checks, such as a `ConnectorStep`'s `options`, which depend on the connector, reach the component as they are: check them, and throw a `DomainError` that says what is wrong.

### Events

A component reports what happens to the application as events, and never writes app records itself (CORE-005, LOG-021). The [logger SPEC, section 6](../packages/components/logger/SPEC.md#6-events) has the rules in full.

1. **Declare each event in the manifest**, with its name, level and message, and optionally a description and a schema for its data (CORE-039). The name is lower-case words separated by dots, the subject and then what happened to it, in the past tense: `message.sent`, `call.failed` (LOG-023).
2. **Choose the level** as the judgement of how important the event is. It is fixed for every occurrence, and neither a script nor a distribution can change it. An occurrence whose importance varies is two events, such as `call.completed` and `call.failed` (LOG-022).
3. **Name `$events` in `construct.args`.** The emitter accepts only the events the type declares; a type that declares events must take it, and one that declares none must not.
4. **Emit** with `this.events.emit(name, data)`. `emit` returns at once and never fails because of a subscriber. It throws only for a mistake your tests should find: an event the type doesn't declare, or a message given or left out where the manifest says otherwise (LOG-024).

An event can be the author's own, as a log step's `outcome.logged` is: its manifest gives its level and its message as `{ attribute: <name> }`, the values the block gives for those attributes (CORE-039). A level's attribute takes no expression, so that the level is fixed for the block. A message's attribute may be a run-time value (`x-tessere: { expression: runtime }`): evaluate it each time, as you do any run-time value, and pass what it gives as the message, `this.events.emit(name, data, message)`.

The data must be plain data that can be written as JSON, and must never hold a secret: report a URL without its query string, and a request without its headers (LOG-025). Pass data that is costly to build as a function, a `LogFactory`, which is called only if a subscriber reads the data, and at most once:

```ts
this.events.emit('step.completed', () => ({ output: summarize(outcome), duration }));
```

Event names, and their levels, are part of the component's public interface: renaming one, removing it or changing its level is a breaking change.

A script can let a client that follows a run, through a listener's `Stream` or `Progress` block, see your events (RSP-004). It sees only the fields of an event's data that the manifest marks `x-tessere: { public: true }`. Mark what holds neither personal data nor internal details, such as a name, a count or a duration, and never parameters, results, outputs or error messages; leave a field unmarked when in doubt. List the public fields in your SPEC. Marking a field public, or no longer public, changes what clients see, so treat it as you treat the event's name.

Whether something is an event or a system record:

| Write a system record when...                                              | Emit an event when...                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| It concerns the engine, whatever script it runs                            | It concerns the application the script describes                            |
| The operator has to act: a port in use, a sink failing, a drain timing out | The author or an end user wants to follow it: a request, a workflow, a step |
| It is a fault the script didn't cause, such as a bug in a component        | It is an outcome of the script's own logic, including its errors            |

### Telemetry

A component records its spans and metrics through its telemetry handle, an `ITelemetry` from Core, which it receives by naming `$telemetry` in `construct.args`. The handle names the instance in all it records, and records into whatever telemetry provider the distribution wires, such as OpenTelemetry's ([telemetry](distro.md#telemetry) in the distribution guide). Without one, the handle is `NOOP_TELEMETRY`, which records nothing and costs a function call: default the constructor's parameter to it, so that code that creates the component with `new` doesn't have to give one. Never import `@opentelemetry/api` in a component: the contract keeps components apart from the technology, as `ILogger` does from where records go.

Record a span where the component already knows that work starts and ends, around the call it makes or the event it handles. `span` runs a function in a new span, a child of the current one, ends it when the function settles, and marks it failed if it throws:

```ts
const response = await this.telemetry.span(
  method,
  { kind: 'client', attributes: { 'http.request.method': method, 'url.full': url } },
  async (span) => {
    const headers: Record<string, string> = {};
    this.telemetry.inject(headers); // traceparent, so the trace goes on in the system called
    const response = await fetch(url, { method, headers });
    span.setAttributes({ 'http.response.status_code': response.status });
    return response;
  },
);
```

- **A listener** starts the span of each event it handles, with `kind: 'server'`, and continues the caller's trace with `parent: this.telemetry.extract(headers)`. Run the execution inside it, with `span.run`, so that what the event's workflows record are its children, and its events' records carry its ids. A listener that nothing calls, such as a schedule, gives `root: true`. Give the span the session's id with Core's `sessionAttributes(execution.session)`, as `tessere.session.id` (LSN-011): the engine gives every span of the run the session's values itself (OBS-017), so never put one on a span, nor any on a metric. Mark the listener's type `span` in its manifest, so that its blocks take `Telemetry`, beside its `Session`, and name `Telemetry` in its `construct.args` (CORE-056).
- **Names mirror the script** (OBS-011): a span for each block of the script that acts while the event is handled, named as the script writes the block, nested as the blocks nest, and none for a block that only holds others. Take the name and the attributes that say which block it is from Core's `blockSpan(type, id, { reference, source })`: the name as `debugName` gives it, as the block's frame in the debugger is named, such as `Route(order)`, `Handler` for a block without an id, and, with `reference`, the `@` form, `HttpConnector(@shop)`, for a block that the script reaches through a reference, such as a step's `connector = @shop`; `tessere.block.type`, `tessere.block.id` and, from the block's `source`, `code.file.path` and `code.line.number`. A name has one value for each block, never a value of the event. The protocol's span, the event's `server` span and the call's `client` span, keeps its kind and the attributes of its conventions, such as `http.route`, which a trace view reads where the name used to say it; every other span is `internal`.
- **Nest through the current span.** The code that tries a block starts its span, a child of the current one, and runs the block's work in it, so that the blocks inside are its children. A block that has a condition gets `tessere.condition`, and a span whose condition is false ends at once and doesn't fail. A call block and what it runs are one span: a handler's `Workflow(@order)` is the workflow's own span, which the workflow names. An agent that starts a tool gives the tool's span its call's attributes under Core's `TOOL_CALL`, as a listener gives a run its progress channel under `PROGRESS`; the run or the call puts them on its own span.
- **Build them once, while telemetry is on.** A block's name and attributes are the same for every event, so build them the first time you record the block's span, and keep them, as the workflow's `ConnectorStep` keeps its frame's: never while telemetry is off (OBS-006).
- **Failures** go through `span.fail(error)`, which sets `error.type` from the error's code. Fail a span for what is the component's or its system's fault, not a 4xx, which is the client's.
- **Metrics** are instruments the handle gives, `histogram`, `counter`, `upDownCounter` and `observableUpDownCounter`, taken once, in the constructor. A duration is recorded in milliseconds, with `duration: true`, and exported in seconds. Their attributes are few: ids, methods, routes, outcomes, never a session.
- **While telemetry is off**, nothing is built for it (OBS-006): check `this.telemetry.enabled` before starting a span, use `NOOP_SPAN` or run the work directly when it is false, and record measurements only when it is true. Attributes set after a span starts are built only when `span.isRecording()` is true, which is false while telemetry is off or the trace isn't sampled. Test it with `new RecordingTelemetry(false)`, whose handles are off but still record what they are asked to ([the rule](../packages/components/SPEC.md#telemetry)).

Names of spans, attributes and metrics are part of the component's public interface, as its events' are: list them in a `Telemetry` section of its SPEC. Test them with Core's `RecordingTelemetry`, which keeps what a component records, with the parents of its spans: give the component `telemetry.handle('HttpConnector', 'shop')`, and read `telemetry.named('HttpConnector(@shop)')` or `telemetry.values('http.client.request.duration')`.

### The system log

A component writes to the system log through the shared logger, which it receives by naming `'@Logger'` in `construct.args`. `ILogger` has a method for each level, `trace` to `fatal`, which takes a message and optional details, or a `LogFactory` for them:

```ts
this.logger.error('The HTTP listener cannot listen', { listener: this.id, port, error: messageOf(error) });
```

Never write to the console (CORE-005). The logger delivers records after the call returns, so logging never holds up the code that logs (LOG-008).

### Execution context

Everything that handles one incoming event runs in an **execution**, which the runtime keeps with `AsyncLocalStorage` and is the only one to start ([SPEC, Execution context](../SPEC.md#execution-context)). An execution holds the values expressions read: `config`; `session`, whose `id` the runtime makes and beside which sit the attributes the listener's `Session` block gives (EXC-004); `workflow` and `vars`, which the listener sets as it goes; and the event's own values, such as `request`. Tessere defines no session attribute of its own, not even a correlation id: the script decides what a session holds. The logger ties every record to its session, workflow and step this way (LOG-006), so a component never passes them around.

A component reads the execution through `IExecutionContext`, which it receives by naming `$context` in `construct.args`: `session()` is the session, `values()` the execution's values, `scope()` the workflow and step running, and `get(key)` a value set for the code running now. Two kinds of component do more than read it:

- **A listener** starts each event's execution with the `execute` the `Processor` gives it in its `ListenerContext`, and handles the event inside it. It doesn't hold the store, so it can't start an execution any other way. The runtime evaluates the session mapping in the new execution, and tells the listener if it failed; the listener sets its own values, such as `workflow`, through the execution it is given:

  ```ts
  return execute({ values: { request }, session: this.sessionMapping }, async (execution) => {
    if (execution.sessionError !== undefined) {
      this.events.emit('session.unmapped', { error: execution.sessionError });
    }
    execution.set('workflow', await workflowResolver(id, params));
    // ...
  });
  ```

- **The workflow component** adds the workflow's id to the scope while a workflow runs, and each step's id while the step runs, with `within(scope, fn)`. It also sets the app log's level that a workflow or step gives, with `withValue(APP_LOG_LEVEL, level, fn)`, which only the logger reads (LOG-014, EXC-006).

Everything called inside `execute`, `within` or `withValue`, directly or asynchronously, sees what they set, and a value set with `execution.set` applies to everything that runs afterwards. A component that only calls out, such as a connector, needs nothing: its events carry the session and scope of the step that called it. A component that needs to keep a value of its own for the code it runs defines a `ScopeKey<T>`, in Core if another component reads it.

### Errors

Throw an error that extends `DomainError`, with a stable `code`, for a failure that is expected, such as another system refusing a request, so that workflows can tell it apart from a bug (CORE-004). A workflow parameter that is not valid is a `WorkflowParamsError`, which listeners report as a mistake in the script, not in the event, since the script maps the event to the parameters (LSN-009).

### Testing

Tests are Jest files next to the code, `src/**/*.test.ts`, run by `npm test`. ES module tests import `jest` from `@jest/globals`. The packages' tests show the common patterns:

- **An execution context** on `AsyncLocalStorage`, as the runtime's `ExecutionContextStore`, which components can't import, and **a recording emitter** that keeps each event with the execution context it was emitted in: see [workflow's tests](../packages/components/workflow/src/index.test.ts).
- **A memory sink**, which keeps each batch it is given: see [logger's tests](../packages/components/logger/src/index.test.ts).
- **A recording telemetry**, Core's `RecordingTelemetry`, which keeps the spans and the values a component records: see [the HTTP connector's tests](../packages/components/connector-http/src/index.test.ts).
- **Creating a type through the service locator**, to test the manifest and the class together: see [the runtime's tests](../packages/runtime/src/ServiceLocator.test.ts).
- **Running a script end to end** with the runtime engine: see [the runtime's tests](../packages/runtime/src/Runtime.test.ts), on a distribution of their own, and [the components' end-to-end tests](../packages/qa/src/Components.test.ts), in `packages/qa` (NFR-019).

### Documentation

- `README.md`: how to use the package, for script authors, or for engineers if it provides no types.
- `SPEC.md`: what the package must do, as requirements, and a Status section that says what is implemented. Every component has one (NFR-011); see [packages/components/SPEC.md](../packages/components/SPEC.md).
- `manifest.yaml`: a `description` for each type, and comments for anything a schema can't say.
- `skill/chapter.markdown`, optionally: what a coding agent needs to know of the package's blocks beyond the manifest ([Writing a chapter](#writing-a-chapter)).
- A component of the Standard Distribution also lists its events in the [logger SPEC, section 6.4](../packages/components/logger/SPEC.md#64-events-of-the-standard-components), its blocks in the [Reference](reference.md#blocks), and its spans and metrics in the Reference's [Telemetry](reference.md#telemetry).

### Writing a chapter

A component can have a chapter in the skill that `tessere export skills` exports. Most don't need one: the manifest already says which blocks the component has and what each takes. Write one for what it can't say, such as how the blocks behave together, a mistake that `tessere validate` accepts without a word, or how to mock the component in a test. [The components SPEC](../packages/components/SPEC.md#a-chapter-for-the-agent-skill) says when one is worth it, and [CORE-016](../packages/system/manifest/SPEC.md#1-component-manifests) what it must be like.

A package holds the chapter and, beside it, the scripts its code comes from:

```
skill/
├── chapter.markdown   published: frontmatter with a description, a title, the text
├── index.tess         not published: the script that the chapter's `tess` fences are taken from
└── index.test.tess    not published: its tests
```

The `package.json` names the chapter beside the manifest, and publishes only the chapter:

```json
{
  "tessere": { "manifest": "manifest.yaml", "skill": "skill/chapter.markdown" },
  "files": ["dist", "manifest.yaml", "skill/chapter.markdown", "NOTICE"]
}
```

It is `.markdown` because a distribution's image deletes every `.md` file of the packages it installs. A chapter stands alone, since a distribution may have no other: it names only its own blocks and those every distribution starts with, and links to nothing but absolute URLs. [CONTRIBUTING.md](../CONTRIBUTING.md#skills) says how to write one and what the checks refuse.

## Core contracts

`@tessere/core` defines what the other packages share. Its [SPEC](../packages/system/core/SPEC.md) has the requirements.

| Contract             | Methods                                                                                                      | Implemented by                                                   | Used by                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------ |
| `IListener`          | `getId`, `getDescription`, `getType`, `getConfig`, `start(context)`, `stop()`                                | Listeners, such as `HttpListener`                                | `Processor`                          |
| `IConnector`         | `getId`, `getDescription`, `getType`, `getConfig`, `do(request)`, and `close()` if it holds something        | Connectors, such as `HttpConnector`                              | `ConnectorStep`                      |
| `IToolProvider`      | `listTools(signal)`, `callTool(name, args, signal)`                                                          | Connectors whose system offers tools, such as `McpConnector`     | Agents, through `Connector(@id)`     |
| `IWorkflow`          | `getId`, `getDescription`, `getSignature`, `run(params, config)`                                             | `Workflow`, `Agent`                                              | The workflow resolver, agents' tools |
| `IService`           | `getName`, `getConfig`, `getListeners`, `getConnectors`, `getWorkflows`, `getWorkflow(id)`                   | The root type, `Service`                                         | `Processor`                          |
| `WorkflowResolver`   | `(workflowId, params) => Promise<result>`                                                                    | `Processor`                                                      | Listeners                            |
| `IResolver`          | `resolve(context)`                                                                                           | Expression engines, and the builder for plain values             | Components with run-time values      |
| `IExpressionEngine`  | `scan`, `check(source)`, `compile(source, scope)`                                                            | `@tessere/expression-javascript`, `@tessere/expression-mustache` | The DSL and the builder              |
| `ILogger`            | `trace`, `debug`, `info`, `warn`, `error`, `fatal`                                                           | `Logger` in `@tessere/logger`                                    | Every component, for the system log  |
| `IExecutionContext`  | `session()`, `values()`, `scope()`, `get(key)`, `within(scope, fn)`, `withValue(key, value, fn)`             | `ExecutionContextStore` in `@tessere/runtime`                    | The workflow, the logger             |
| `ExecutionStarter`   | `(input, fn) => result`, where `fn` receives the `Execution`                                                 | `Processor`                                                      | Listeners                            |
| `ILogSink`           | `write(entries)`, `flush()`                                                                                  | Sinks, such as `ConsoleSink`                                     | The logger                           |
| `IEventEmitter`      | `emit(name, data)`                                                                                           | The runtime, one per instance                                    | Components that declare events       |
| `IEventSubscriber`   | `receive(event)`                                                                                             | `Logger`, and any subscriber a distribution adds                 | The runtime                          |
| `ITelemetry`         | `span`, `startSpan`, `extract`, `inject`, `histogram`, `counter`, `upDownCounter`, `observableUpDownCounter` | A telemetry provider, one per instance                           | Components that record telemetry     |
| `ITelemetryProvider` | `forComponent(component)`, `current()`, `start(service, log)`, `flush()`                                     | `OpenTelemetry` in `@tessere/telemetry-otel`                     | The runtime, the logger              |
| `IDebugger`          | `enabled`, `frame(frame, fn)`, `point(point)`, `timeout(ms)`                                                 | A debugger provider, one per instance, or `NOOP_DEBUGGER`        | Components that report debug points  |
| `IDebuggerProvider`  | `forComponent(component)`, `start(service, log)`, `stop()`                                                   | `DebugAdapter` in `@tessere/debugger-dap`                        | The runtime, in debug mode           |
| `DomainError`        | An `Error` subclass with a stable `code`                                                                     | Components' expected errors                                      | Workflows, listeners                 |

Kinds whose shape depends on the component that holds them, `route`, `handler`, `call`, `validator` and `responder`, have no Core interface (CORE-019), and the runtime doesn't run them: the listener does. `@tessere/listener-http` has its own `Route`, `Handler`, `Validator` and `WorkflowCall` classes, and declares `IHttpResponder` in [Http.ts](../packages/components/listener-http/src/Http.ts), which `HttpResponder` implements. A `Validator` checks a request before a handler calls anything, with the engine of `@tessere/schema` for the shape of its parts, as [the draft proposal](proposals/http-validators.md) describes. `Handler` from `@tessere/service` is a simpler handler, one workflow per route, which the placeholders of other listeners still use. `@tessere/listener-openapi` doesn't have handlers of its own: an `OpenApiListener` builds an `HttpListener`, with a route for each operation of its document and a check of each, which the HTTP listener runs around the route's handlers, and its manifest copies the HTTP listener's nested types, whose classes it exports, since manifests can't refer to each other's ([the draft proposal](proposals/openapi-listener.md)). `@tessere/connector-openapi` is built the same way on a connector: an `OpenApiConnector` holds an `HttpConnector`, which it calls through, and its manifest copies the HTTP connector's settings, response and events ([its proposal](proposals/openapi-connector.md)). What the two read of an OpenAPI document is in `@tessere/openapi`, a package without types for scripts. In the same way, what the Kafka listener and connector share, the connection, Kafka's client, the formats of keys and values, and the errors, is in `@tessere/kafka` ([their draft proposal](proposals/kafka.md)). Steps are the workflow component's own: `IStep`, `StepContext` and `StepOutcome` are in [`@tessere/workflow`](../packages/components/workflow/src/Context.ts).

## Kinds of component

### Listeners

A listener receives events from outside, such as HTTP requests or Kafka messages, and starts workflows. It implements `IListener`:

- `start(context)` resolves once the listener is ready to receive events, and rejects if it can't start, such as when its port is in use. The `ListenerContext` holds `workflowResolver`, which runs a workflow by its id; `config`, the service's config, which every expression the listener evaluates reads as `config`; and `execute`.
- `stop()` stops accepting events, and resolves once the events in progress have finished, within a timeout of the listener's.

For each event, a listener:

1. handles the event in an execution it starts with `execute`, with the event's values and its `Session` mapping, which the runtime evaluates ([Execution context](#execution-context)). A mapping that fails doesn't fail the event: its session has only its id, and the listener emits an event that says so;
2. finds the route that matches the event, and rejects an event that matches none;
3. maps the event to a workflow's parameters, with the execution's values in scope, such as `request`;
4. runs the workflow through `workflowResolver`, sets its result on the execution as `workflow`, and rejects the event if the workflow throws a `WorkflowParamsError`;
5. turns the result into the protocol's response, through responders. The HTTP listener repeats steps 3 to 5 for each of a route's handlers, until one of a handler's responders answers;
6. emits exactly one event that says how the event ended, such as `request.completed` or `request.failed`, and reports to the system log only a fault that the script didn't cause.

A listener whose events nobody waits for skips step 5, and its event of step 6 is all there is of the outcome. `ScheduleListener` is one: its events are the times its schedules are due, which it waits for itself, each handled in an execution with `schedule` as its value. Since nothing outside holds the process open for it, `tessere run` keeps the process alive until it is stopped. `FilesystemListener` is another: its events are the changes to files that its watchers match, filtered where the watcher sees them, so that a change no watcher matches is not an event at all. It keeps the changes to one file in order, and bounds how many it handles at once ([the draft proposal](proposals/filesystem.md)). `KafkaListener` is a third: its events are the messages of its routes' topics, which it reads as a member of a consumer group. It hands each message to a queue of its partition at once, so that the client never waits for a run, which would have the group take it for dead, and handles the messages of a partition one after another. It commits a message's offset only once its handling has ended, and lets the runs of partitions the group takes away finish before it commits them and lets them go ([the draft proposal](proposals/kafka.md)). `AmqpListener` is a fourth: its events are the messages of its routes' addresses, which a broker gives it as one of their consumers, up to a number it may hold unsettled. It settles a message only once its handling has ended, so that the broker gives a message whose consumer was lost to another ([the draft proposal](proposals/amqp.md)).

What a route, a handler or a responder is depends on the protocol, so the listener's package declares those types and their interfaces. It can reuse `Handler` from `@tessere/service` if its handlers need nothing else.

A service can run on several workers, processes on one machine that each run the whole service ([Running on several workers](reference.md#running-on-several-workers)). Whether a listener may run in each of them depends on its protocol, so its type says so in its manifest, as `workers`, beside its `schema`. `workers: all` is for a listener that serves connections, such as the HTTP listener: the cluster module of Node.js shares its port between the workers and hands each connection to one of them, so it must keep nothing that a later event needs in memory. It is also for a listener whose protocol shares the events out itself, such as the Kafka listener, each of whose workers is a member of its consumer group. `workers: one` is for a listener that acts on what every process sees, such as a timetable, a directory, or a notification that every connection gets: the runtime starts it in the first worker only. A type that doesn't say is `one`, so that a listener is never run twice by mistake; a type of another kind can't say. Either way, `start` and `stop` don't change: each worker builds and starts its listeners as a service of one process does.

A listener that tests can send events implements Core's `IInjectable`: `inject(context, event)` handles one event as `start` would have it handle one it receives, with the same `ListenerContext`, in an execution of its own, but without being started: no port, timer or watcher, and nothing kept on the instance that `start` would refuse, since a test builds the listener and never starts it. It resolves with what the listener would have sent, or, for a listener nobody waits for, how the run ended, and rejects an event it can't take. Declare both shapes in the type's manifest, as `inject`, beside its `schema`: `event`, which `tessere test` checks a test's event against, and `reply`. Keep what the constructor does free of the outside world, such as opening a directory, and do it in `start`. Don't return a type of a third-party library from `inject`, whose declarations may need Node's types; declare the reply as a type of your own. The HTTP listener builds the same Fastify server as `start` and sends the event with Fastify's `inject`; the schedule listener handles the time as when it is due; the filesystem listener matches the change to a watcher as for a change it sees; the MCP listener runs the tool's call in an execution, as a `tools/call` request does; the Kafka listener runs the message through the first route that takes it, once, and says what it would do next, without waiting, committing or sending anything (CORE-048).

A listener that lets a client follow a run (RSP-004) runs the workflow with a progress channel, set under Core's `PROGRESS` key with the `withValue` of its `$context`, around its call of `workflowResolver`. Workflows and agents report their start and an agent's text to it, and the runtime's emitter offers it every event emitted during the run. Extend Core's `ProgressChannel`, which decides from the script's `ProgressOptions` what reaches the client, in which form and in which order; implement `opened`, which a run's start calls, `send`, which delivers one item in the protocol, and `formFailed`. Wait for `drained()` before sending the response, and call `cancel()` when the client goes away. Declare the `Stream`-like block and its `Event` blocks as nested types of kind `stream` and `stream-event`, exported as Core's `ProgressOptions` and `ProgressEventForm`. The HTTP listener's `EventStream` and the MCP listener's progress channel are the examples.

### Connectors

A connector implements `IConnector`, and makes one call to another system for each `do(request)`. Declare the request and response types it uses, and give them as `IConnector`'s type arguments, as `SmsConnector` does with `IConnector<SmsRequest, SmsResponse>` (CORE-007): code that calls any connector, such as `ConnectorStep`, still sees an `IConnector`, whose request and response are `unknown`. Document them for script authors, since a `ConnectorStep`'s `options` are the request and its stored value is the response.

Declare the request in the type's manifest too, as `request`, beside its `schema`: an object schema of what a step's `options` hold. The runtime refuses a connector type without one when it loads a distribution, and `tessere validate` checks every step's `options` against it, with the request's own `x-tessere` options for where an expression may be written: give `expression: runtime` to each field a run may compute, and leave it out of a field that must be fixed in the script, such as the Postgres connector's `sql`. A field may refer to a block nested in the connector, with `reference` and `within: connector`, as the Postgres connector's `query` refers to one of its `Queries`; the step then receives that block's instance. `exactlyOne` and `atMostOne` work on the request's keys. The connector still checks what `do` receives, since it gets the request only when the step runs (CONN-008). Emit an event for each call, and one for a call that fails for good, without secrets in the data. A connector is created once and shared by every step that refers to it, so it must not keep state between calls that one call could see from another. A connector that holds something between calls, such as a connection or a session, implements `close()`, which the runtime calls when the service stops, and when the service fails to start after the connector was built (CONN-005).

Declare the response too, as `response`: an object schema of what `do` gives, which a step stores. A test's mock of the connector is checked against it, so that a mock can't give what the connector never would; give a default to what a mock may leave out, such as the HTTP connector's `headers`, and none to what follows from another field, such as Postgres's `row`, which is the first of `rows` (TEST-009).

A connector whose system offers tools, such as an MCP server, can also implement Core's `IToolProvider`, so that agents offer them to their models with `Connector(@id)`: `listTools(signal)` gives each tool's name, description and input schema in JSON Schema, and `callTool(name, args, signal)` gives its result as text for a model, with `isError` when the tool reports a failure. The agent knows nothing of the protocol, and checks with `isToolProvider` that the connector is one. Pass the `signal` on, so that a run that stops stops its calls. `McpConnector` is the example ([the draft proposal](proposals/mcp-connector.md)).

A connector whose requests carry paths, names or other values that can come from data must not let them reach further than the script meant. `FilesystemConnector` is the example: every path goes through its `Sandbox`, which refuses paths that leave its root by name or through a link, and its errors and events name paths relative to the root, never the host's ([the draft proposal](proposals/filesystem.md)). A component that needs the same rules, such as `FilesystemListener`, uses the `Sandbox` that `@tessere/connector-filesystem` exports, rather than its own. `PostgresConnector` is the other example: the text of its SQL is fixed when the script is written, since its request declares `sql` without an expression, and every value goes to the database as a parameter, apart from the SQL. Its errors and events leave out Postgres's detail and context, and the quoted values of a type error, which can hold data ([the draft proposal](proposals/postgres.md)). `MysqlConnector` follows it, and also refuses, before anything is sent, every statement but those that read and write rows, since MySQL prepares statements that change tables and commit on their own ([its proposal](proposals/mysql.md)). `Neo4jConnector` fixes Cypher in the same way, with Cypher's own `$name` parameters, and also refuses labels and relationship types taken from a value, `$(...)`, `$any(...)` and `$all(...)`, so that data can't choose what part of the graph a query reaches, and `LOAD CSV`, which reads files and URLs. Neo4j plans each query with `EXPLAIN` before it first runs, which tells a read from a write, and a read runs in a transaction that reads, which a cluster gives to a reader ([its proposal](proposals/neo4j.md)). `MongodbConnector` has no text to fix, so it fixes the documents of each operation, its filter, update or pipeline, which its request declares without an expression. It reads each document as MongoDB does, and sends a parameter so that MongoDB can only read it as a value: a value with a key that starts with `$` is refused, a parameter in an aggregation expression is sent inside `$literal`, and a parameter can't stand where MongoDB reads names or conditions. Its errors leave out the documents and quoted values of MongoDB's messages ([its proposal](proposals/mongodb.md)). `RedisConnector` fixes the command, from a list of its own, and the shape of each key: a key is a text, or a list of parts joined with `:`, and a part a run gives has its `%` and `:` written `%25` and `%3A`, so that it can't reach a key of another shape. Each value is one argument of the command, never an option, a key or a command. Its errors and events never hold a key, a field or a value, and leave out the quoted texts of Redis's messages ([its proposal](proposals/redis.md)).

### Steps

A step type implements `IStep` from `@tessere/workflow`, and is of kind `step`, so that a workflow's `Steps` accept it:

- `run(context, runner)` receives `config`, `params` and `state`, and returns what the step did: `{ kind: 'value', value }`, which the workflow stores under the step's id, as `null` when it is `undefined`; `{ kind: 'halt', result }`, which ends the workflow; or `{ kind: 'none' }`, which leaves the state and the result as they were. A step that holds steps runs them with `runner`, so that they run as the workflow's own.
- `getLogLevel()` returns the level its `logLevel` attribute sets, if any, `getCondition()` the resolver of its `condition`, and `getResult()` the schema of its `Result`, which the runner checks the step's value against. Extending `AbstractStep` gives all three: a step type passes them to `super` in its options, with its `description`, and declares the attributes in its manifest. `Result` is only for a step type that stores a value.
- `getSteps()` returns the steps a step holds, such as a `BundleStep`'s, so that the workflow checks their `Result` schemas when it is built. A step that holds none doesn't implement it.
- `getCalledResult()` returns the `Result` schema of the workflow or the agent a step runs, as `WorkflowStep` and `AgentStep` do. The runner doesn't check the value against it, since what the step ran already has, but leaves what it marks `sensitive` out of the step's `step.completed`. A step that runs neither doesn't implement it.
- `storesValue()` returns `false` for a step type that never produces a value, such as `LogStep`, so that a skipped step of that type stores nothing rather than `null`. `AbstractStep` returns `true`.

The step runner evaluates a step's condition, and skips the step when it gives `false`, with `{ kind: 'skipped' }`, so a step type writes no code for it. The workflow emits `step.started`, `step.completed`, `step.failed` and `step.skipped` for every step, so a step type emits only events of its own, such as `LogStep`'s `outcome.logged`.

### Log sinks

A sink delivers log records to one destination, such as a file or a log platform. It implements `ILogSink` and is of kind `sink`, so a script's `Logger` can list it in its `Sinks`, and a distribution can make it a shared service for the system log:

- `write(entries)` receives one batch, and rejects its promise if the delivery fails (LOG-019). Each `LogEntry` holds the `record` and its `output`, what its stream's layout gave for it, which is the record itself, the same object, for a stream without a layout (CORE-034). A sink that writes records as data writes `output` (LOG-033); one whose destination has a model of its own may take that model's fields from `record`, as `OpenTelemetrySink` does, which gives the fields of `output` as attributes beside them (SOTEL-008). When the layout failed, `output` is the record with `layoutFailed`, and the entry's own `layoutFailed` says why (LOG-032), so that a sink can tell it from a layout that gives a field of that name, and doesn't send the whole record where it would send a layout's fields. Whether it keeps a failed batch and retries is up to the sink, as its destination needs (LOG-011). A sink that keeps records holds 2048 at most by default, those being sent among them, and when it is full drops the newest record of the lowest level (LOG-036). A sink that delivers over a network sends batches of its own, by size and by time, one request at a time, and waits longer after each failure in a row (LOG-038).
- `flush(signal)` delivers anything it still holds, before the process exits, and gives up when `signal` aborts, at the logger's deadline (LOG-012).
- `stats()`, for a sink that keeps records, gives how many it holds and how many it has dropped, by level (LOG-037). The logger reports what it drops, and a sink that fails or delivers again (LOG-039).

A sink must never write to the logger it delivers for: the logger reports its failures for it. By convention, a sink takes no id, and has an `enabled` attribute, evaluated at instantiation, so that a script can turn it on or off per environment. `LogRecord`, in Core, is the record a sink receives in each entry; the [logger SPEC, section 2](../packages/components/logger/SPEC.md#2-log-records) describes its fields. `OpenTelemetrySink` sends a session's id and values with each record, as the engine writes them for the spans of its run, with the script's secrets masked (SOTEL-001, OBS-017); another sink that sends records out of the process sends of a session only its id itself, and what its stream's layout gives, since a session's values may be personal data.

### Expression engines

An expression engine implements `IExpressionEngine`. It is not a type of block: a distribution creates it as a shared service and registers it under an indicator ([The service definition](distro.md#the-service-definition)). A package that provides one declares it in its manifest, under `services`, so that `tessere distro update` adds it to a distribution that depends on the package (CORE-044).

- `scan` says how the DSL finds the end of an expression: `code` skips strings, comments and balanced braces, as for JavaScript; `text` counts only `{{` and `}}`, as for Mustache.
- `check(source)` reports errors and warnings without evaluating the expression, the dotted paths it reads, such as `config.port`, and whether its result can differ between runs.
- `compile(source, scope)` compiles the expression once, for the names in `scope`, and returns an `IResolver`.

The DSL and the builder use the same engines, so a script that validates also compiles (CORE-035).

### Models

A model type calls an LLM provider for agents and prompt steps. It is of kind `model`, so a script writes it directly in `Service`, as one of the service's models, and it implements `IModel` from `@tessere/agent`, usually by extending `AbstractModel`, which emits `call.completed` and `call.failed` for it:

```ts
export class MistralModel extends AbstractModel {
  constructor(
    id: string,
    description: string | undefined,
    private readonly config: MistralModelConfig,
    events: IEventEmitter<ModelEvent>,
    telemetry?: ITelemetry,
    source?: SourceLocation,
  ) {
    // `source`, where the script writes the model, goes to AbstractModel, which
    // names the span of each call with it: `MistralModel(@mistral)`.
    super(id, description, events, telemetry, source);
  }

  // The type as scripts write it, which names the model's spans and frames.
  // Without it, they are named `Model(@mistral)`.
  getType(): string {
    return 'MistralModel';
  }

  getModel(): string {
    return this.config.model;
  }

  protected async call(request: ModelRequest): Promise<ModelReply> {
    // Send request.instructions, request.messages and request.tools in the
    // provider's own form, and read its reply into text, tool calls, why it
    // stopped and the tokens it used.
  }
}
```

Stream the reply from the provider, and call `request.onText` with each piece of its text as it arrives, so that a client can follow the run (MDL-007); a long reply then doesn't run into an HTTP timeout either. Its manifest passes `$source` last in `construct.args`, as `AnthropicModel`'s does: `args: [$id, description, Config, $events, $telemetry, $source]`. Mark the public fields of your `call.completed`, as the existing model types do.

The [agent SPEC, section 3](../packages/components/agent/SPEC.md#3-models) lists what every model type does: send the conversation unchanged, send back a reply it made in the provider's own form (`native`), never force a tool call, convert schemas with `toStrict` and `toStructuredOutput`, ask in the instructions for a `Result` that `isOpen` finds open where the provider's structured output takes only closed objects, and use the same names for the same settings. Its manifest declares `call.completed` and `call.failed` as `AnthropicModel`'s does. Test it against a local stand-in for the provider's API, through the SDK's `baseURL`, as `@tessere/model-anthropic` does. Supporting another provider changes nothing else: not the DSL, not the agents.

### Event subscribers

An event subscriber implements `IEventSubscriber`: `receive(event)` is called for every event emitted in the service, synchronously, in the async context of the code that emitted it. A distribution names its subscribers in its service definition. A subscriber that throws doesn't affect the component or the other subscribers. The logger is one; another could keep an audit trail, without any component changing.

## Distributions

A distribution is the runtime wired with a chosen set of components, with the `tessere` command of `@tessere/distro`, and what `ServiceLocator.create` loads: a service definition, `services.yaml`, whose component packages and shared services are resolved from the definition's own folder, so that they are the distribution's own dependencies ([From script to running service](#from-script-to-running-service)). The Standard Distribution, [`@tessere/tessere`](../packages/tessere), is one. How to build one, choose its components with `tessere distro`, and publish it as an npm package or an image is in [Building a distribution](distro.md), for distribution maintainers.

## The skill for coding agents

`tessere export skills --target <folder>` ([packages/distro/src/Skill.ts](../packages/distro/src/Skill.ts), [its SPEC](../packages/distro/SPEC.md#5-the-skill)) writes what a coding agent needs to write scripts for a distribution, in the [Agent Skills](https://agentskills.io) format. It is composed from three sources, and it loads no component's code and reads no `.env`:

- **The export.** The distribution's blocks, expression engines and helpers, as `tessere export components --json` prints them (DIST-005). The skill names the blocks that the distribution has, and none that it excludes, and lists those whose package has no chapter with the command that describes them.
- **The base.** [packages/distro/skill/base.markdown](../packages/distro/skill/base.markdown), published with `@tessere/distro`: the loop of looking up, writing, validating and testing, the language, and the mistakes that `validate` doesn't report. It is the same for every distribution, so it names only the blocks that every distribution starts with, and refers to the chapters only as "the chapters listed at the end".
- **The chapters.** One for each package that names one under `tessere.skill` in its `package.json`: the distribution's own, then the component packages in the order of `services.yaml`, then the expression engines. Each becomes a file in `references/`, and a line in the skill's index.

The result is `SKILL.md`, which an agent reads whole, and the chapters, which it opens when it needs them. Every file it wrote starts with a comment that names the distribution's package, which is how exporting again finds what to replace, and why a skill of another distribution is refused. How to write a chapter for a component is in [Writing a chapter](#writing-a-chapter).

## Using the runtime as a library

The runtime engine is also a library, in `@tessere/runtime`. This is what `tessere run` does:

```ts
import { once } from 'node:events';
import { Runtime } from '@tessere/runtime';
// The Standard Distribution: its name, its version and its service
// definition, which ships with its package.
import { distribution } from '@tessere/tessere';

const runtime = await Runtime.create(distribution);
const { diagnostics, service } = await runtime.start('examples/hello/index.tess');
for (const diagnostic of diagnostics) console.error(String(diagnostic));

if (service !== null) {
  await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]); // Ctrl+C or SIGTERM
}
// Stops the service, if it started, and flushes the log.
await runtime.close();
```

`runtime.validate(path)` only checks the script. Your own distribution is a package like `@tessere/tessere`, with the components you choose; [Building a distribution](distro.md) shows how to build one.

To put the pieces together yourself, with or without a script, use `ServiceLocator`, `Builder` and `Processor`:

```ts
import { Builder, Processor, ServiceLocator } from '@tessere/runtime';

// The distribution: its components and shared services.
const locator = await ServiceLocator.create('./services.yaml');

// The components a service model describes, such as one @tessere/dsl made from a script.
const service = await new Builder(locator).build(model);

// Start the listeners, and stop them again.
const processor = new Processor(service, logger, locator.context);
await processor.start();
// ...
await processor.stop();
await locator.close();
```

The service locator also creates components without a script, checking the values against the type's schema first:

```ts
const listener = await locator.instantiate('HttpListener', {
  id: 'api',
  properties: { Config: { port: 8080 }, Routes: [route] },
});
```

The [runtime's README](../packages/runtime/README.md) has the details.

To create the components with `new` instead, without a script or a service definition, use `Tessere` of `@tessere/framework`. It holds what a distribution gives the components of a script: the execution context, the logger, and an emitter for each component's events, read from the manifests of the packages you name. It runs the service as `tessere run` does:

```ts
import { Tessere } from '@tessere/framework';

const tessere = await Tessere.create({ components: ['@tessere/workflow', '@tessere/listener-http'] });
const greet = new Workflow('greet', tessere.context, tessere.events('Workflow', 'greet'), { params, result, steps });
// ... the listener, and a Service that holds both.
await tessere.run(service);
```

Where a script writes an expression, give a resolver: `resolver` of `@tessere/core` makes one of a function of the names in scope. [examples/hello-typescript](../examples/hello-typescript/index.ts) is hello-workflow wired up this way, and [the framework's README](../packages/framework/README.md) has the details.

> **Not available yet.** A typed API for wiring components in TypeScript (FW-010): constructors take positional arguments, in the order of their manifest's `construct.args`.

## Conventions

- **Specifications first.** A change in behavior starts in the relevant `SPEC.md`, whose requirements have stable ids and say MUST, SHOULD or MAY. Each package's Status section says what is implemented. The conventions are in [About this document](../SPEC.md#about-this-document).
- **Modules.** Packages are ES modules. Relative imports omit the extension (`'./x'`), and type-only imports use `import type`, since `verbatimModuleSyntax` is on.
- **Names.** An `interface` declares a contract, has at least one method, and its name starts with `I`, such as `IListener`. A shape that only describes data is a `type`, without the prefix, such as `LogRecord`. A class has no prefix (NFR-012).
- **Comments.** `/** */` for the exported API, in prose; `//` for everything else.
- **Logging.** Components never write to the console: the system log goes through `ILogger`, and the app log through events.
- **Checks.** Run `npm run format`, then `npm run lint`, `npm test` and `npm run test:packages`, as the pre-commit hook and CI do.
