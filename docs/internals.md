# Tessere Internals

This guide is for software engineers who build Tessere components, and for distribution maintainers who assemble components into a distribution. It explains how Tessere is put together, how a script becomes a running service, and how to write components and distributions. It assumes you know TypeScript, Node.js and npm, and that you have read the [User Guide](user-guide.md), which covers what script authors see.

The specifications are the authority on what each part must do. This guide explains how the parts fit together and links to the requirements, by their ids, such as CORE-020. Start with the top-level [SPEC.md](../SPEC.md); each package also has a `SPEC.md` of its own, with a Status section that says what is implemented.

> Tessere is in early development. Interfaces, the manifest format and the service definition can still change between minor versions.

## Contents

- [Architecture](#architecture)
- [From script to running service](#from-script-to-running-service)
- [Working in the repository](#working-in-the-repository)
- [Writing a component](#writing-a-component)
- [Core contracts](#core-contracts)
- [Kinds of component](#kinds-of-component)
- [Building a distribution](#building-a-distribution)
- [Using the framework as a library](#using-the-framework-as-a-library)
- [Conventions](#conventions)

## Architecture

Tessere is built in four layers. Each depends only on the layers below it:

```
core  <──  components/*  <──  framework  <──  runtime (and other distributions)
```

| Layer          | Package                | What it is                                                                                                                                                                 |
| -------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core**       | `@tessere/core`        | The interfaces and types every other package shares: listeners, connectors, workflows, the project, expressions, logging, events and the service model. No implementations |
| **Components** | `@tessere/<component>` | Implementations, each its own package: the workflow engine, listeners, connectors, sinks, the logger, the DSL, the expression engines and the CLI                          |
| **Framework**  | `@tessere/framework`   | Loads a distribution, creates components from a service model, and runs them: `ServiceLocator`, `Builder` and `Processor`                                                  |
| **Runtime**    | `@tessere/runtime`     | The Standard Distribution: the framework wired with the standard components, with the `tessere` command                                                                    |

The rules that keep the layers apart:

- `core` depends on no other package.
- Components may depend on `core` and on other components, never on the framework or the runtime.
- The framework depends on `core` and components, but doesn't decide which components a service uses: the distribution's service definition does.
- Code shared between components belongs in `core` or in another component, not in the framework.

`tsc -b` project references reject a dependency cycle between packages, and the madge check in `npm run lint` rejects one within a package.

## From script to running service

`tessere run --script index.tess` goes through these steps. The [tutorial](tutorial.md#3-what-happened) follows one request through them in more detail.

1. **Load the distribution.** `ServiceLocator.create(services.yaml)` reads the service definition, loads the manifest and the module of each component package it lists, checks that every type's class is exported, and creates the shared services. The result is the **service locator**, which can create an instance of any type by name.
2. **Read the script.** `Dsl.process` parses the script and the files it imports, checks them against the manifests, and produces the **service model**: a tree of nodes, one per block, each with its type, kind, id, attributes and children. Expressions, placeholders and references stay marked objects, with a `$__value__` key, because nothing is evaluated yet.
3. **Build.** `Builder.build` turns each node into values, children first. It evaluates the project's `Config`, then every value its manifest marks as evaluated at instantiation. It compiles every value marked as evaluated at run time into an `IResolver`. It hands the values to `ServiceLocator.instantiate`, which checks them against the type's schema, converting strings where the schema expects numbers or booleans, and calls the class as `construct` says. The root node gives the project, an `IProject`.
4. **Start.** `Processor.start` starts each of the project's listeners with a workflow resolver, which runs a workflow by id, and the project's config.
5. **Stop.** On `SIGINT` or `SIGTERM`, `Processor.stop` stops the listeners, each of which lets the requests in progress finish. `ServiceLocator.close` then flushes the shared services that hold anything back, such as the logger.

| Step    | Package              | Code                                                                                       |
| ------- | -------------------- | ------------------------------------------------------------------------------------------ |
| Command | `@tessere/runtime`   | [bin.ts](../packages/runtime/src/bin.ts), [Runtime.ts](../packages/runtime/src/Runtime.ts) |
| Load    | `@tessere/framework` | [ServiceLocator.ts](../packages/framework/src/ServiceLocator.ts)                           |
| Read    | `@tessere/dsl`       | [Dsl.ts](../packages/components/dsl/src/Dsl.ts)                                            |
| Build   | `@tessere/framework` | [Builder.ts](../packages/framework/src/Builder.ts)                                         |
| Run     | `@tessere/framework` | [Processor.ts](../packages/framework/src/Processor.ts)                                     |

`tessere test` uses the same steps, with a test file attached. `TestFileFinder` picks the test files of the path it is given, and finds the script of each: the main files nearest to the test file, which `Dsl.isMainFile` tells by their first block, that hold the file it tests, `quote.tess` for `quote.test.tess`, by importing it or being it, which `Dsl.files` says ([TestFiles.ts](../packages/runtime/src/TestFiles.ts)). `Dsl.process` checks the script with each test file's `TestSuite` as a block of its root, given by the `attach` option, so that the test file's references and expressions are checked against the script's definitions and `Config`. `planTests` of `@tessere/test` works out, for each test, the nodes to build in place of the script's: its mocks, and a mock that refuses every call for each other connector and model. `Builder.session` builds only what the test reaches, with those substitutes and the test's `fixtures` given by name, which the expressions of the test file read wherever its manifest's `instantiationScope` or `scope` names them, and `listenerContext` gives the test what a listener would be started with, without starting any. The test runs its call, and checks what it gave, then how the mocks were used ([Runtime.ts](../packages/runtime/src/Runtime.ts), [the draft proposal](proposals/testing.md)).

Two halves make up the **service wiring** the script is checked against and built from:

- The **manifests**, one per component package, declare the types the package provides, and how each is built. A component's author writes it.
- The **service definition**, `services.yaml`, one per distribution, lists the packages and declares the shared services. The distribution maintainer writes it.

## Working in the repository

The repository is a TypeScript monorepo of separately published npm packages. The root [README](../README.md) describes its layout, setup and commands, and [AGENTS.md](../AGENTS.md) the rules automated tools follow in it. In short:

```bash
nvm use
npm install
npm run build          # type-checks and builds every package, in dependency order
npm run format         # Prettier, before checking
npm run lint           # ESLint with type information, Prettier's check, circular imports
npm test               # builds, then runs Jest on src/**/*.test.ts
npm run test:packages  # packs every package and checks the tarballs
```

Each command takes package names to act on fewer packages, such as `npm test workflow framework`. Packages import each other through their `dist/`, so rebuild after changing one before you check another. After deleting or renaming source files, run `npm run clean` first, since `tsc -b` doesn't remove stale output. The pre-commit hook runs `lint`, `test` and `test:packages`, as CI does.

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
└── src/
    ├── index.ts
    └── index.test.ts
```

To add it:

1. Copy `package.json`, `tsconfig.json`, `README.md` and `LICENSE` from an existing component, and update `name`, `description`, `keywords`, `homepage` and `repository.directory`. Keep `manifest.yaml` in `files`, and test files out of it.
2. Add the package to the `references` of the root `tsconfig.json`, then run `npm install` to link it.
3. For each package it imports, such as `@tessere/core`, add a dependency with `npm install @tessere/core -w @tessere/connector-sms`, and a `references` entry in its `tsconfig.json`. Use `dependencies`, not `devDependencies`, even for type-only imports, since the published declarations import them.

A component outside this repository is an ordinary npm package with the same `package.json` field and manifest.

### The manifest

`manifest.yaml` declares each type the package provides: its kind, the export that implements it, a JSON Schema for its blocks, how an instance is built, and the events it emits. It is data only, so tools read it without running the component (CORE-016, CORE-017). The [manifest SPEC](../packages/components/manifest/SPEC.md) is the full reference.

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
        description: { type: string }
        Config:
          type: object
          properties:
            apiUrl: { type: string, format: uri, x-tessere: { expression: instantiation } }
            apiKey: { type: string, x-tessere: { expression: instantiation } }
          required: [apiUrl, apiKey]
          additionalProperties: false
      required: [Config]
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
      args: [$id, description, Config, $events]
```

| Key           | What it says                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `kind`        | The kind of component, which decides where a block of this type can go (CORE-019)                  |
| `export`      | The name of the package export that implements the type                                            |
| `description` | One sentence, which tools show                                                                     |
| `id`          | Whether a block of this type takes an id: `required`, `optional` or `none`                         |
| `schema`      | A JSON Schema for the block, in the profile of CORE-029                                            |
| `events`      | The events its instances emit (CORE-039)                                                           |
| `construct`   | The constructor's arguments, `args`, and methods to call after it, `calls` (CORE-020)              |
| `types`       | Nested types, visible only inside blocks of this type, such as `HttpListener`'s `Route` (CORE-021) |

The kinds are `project`, `config`, `connector`, `listener`, `route`, `handler`, `call`, `validator`, `responder`, `workflow`, `step`, `sink`, `logger`, `model` and `agent`. Core defines them, so a new kind is a change to Core.

#### The schema

The schema describes a block as an object, and each of its properties is one entry of the block. The property's name decides how the entry is written in a script (CORE-028):

| Property                                                | Written as                       | Example                                    |
| ------------------------------------------------------- | -------------------------------- | ------------------------------------------ |
| Lower-case name, any schema                             | An attribute                     | `timeout = 30_000`                         |
| Upper-case name, `type: object`                         | A data child, holding attributes | `Config`, with `port = 8080` below it      |
| Upper-case name, `x-tessere.component`                  | A component child                | `Handler`, with its entries below it       |
| Upper-case name, `type: array` of `x-tessere.component` | A collection of components       | `Routes`, with `Route(a)` below it         |
| The same, with `x-tessere.inline`                       | The blocks it holds              | `HttpListener(api)`, directly in `Project` |

`x-tessere` says how a value may be written (CORE-018):

| Option         | Value                                                       | Meaning                                                                                                                                                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `component`    | `{ kind: <kind> }` or `{ type: <Type> }`, or a list of them | The value is a block of that kind or type                                                                                                                                                                                                                                                                      |
| `reference`    | A kind, such as `connector`                                 | The value is a reference, `@id`, to a block of that kind                                                                                                                                                                                                                                                       |
| `expression`   | `instantiation` or `runtime`                                | The value, and any value inside it, may be an expression or a template, evaluated at that time                                                                                                                                                                                                                 |
| `scope`        | A list of names, such as `[request]`                        | Names in scope for run-time expressions anywhere inside the value, besides `config` and those of enclosing properties                                                                                                                                                                                          |
| `placeholders` | `true`                                                      | The value may be a placeholder, such as `%env(NAME)%`. Only `Config` uses it, so that a script reads its environment in one place                                                                                                                                                                              |
| `keysOf`       | `{ reference, schema, partial? }`                           | The keys of this object must be parameters of the schema block, such as `Params`, of the definition a reference points to; with `partial`, they needn't include the required ones                                                                                                                              |
| `schema`       | `true`, or `{ rules?, optional? }`                          | The child, or each block of the collection, is written in the schema language of scripts, such as a workflow's `Params`; `rules` lets it give `Rules`, `optional` no schema at all                                                                                                                             |
| `schemas`      | `{ <name>: { child, of? } }`                                | Inside the block or property, the name has the shape of a schema block, such as `params` of `Params`, so that what an expression reads of it is checked                                                                                                                                                        |
| `inline`       | `true`, on a collection                                     | The collection's blocks are written directly in the block that holds it, without the collection's name. Only the project uses it, for its definitions, such as its listeners, since their types say what they are                                                                                              |
| `exactlyOne`   | A list of entry names, on a type's schema                   | A block gives exactly one of these entries                                                                                                                                                                                                                                                                     |
| `atMostOne`    | A list of entry names, on a type's schema                   | A block gives one of these entries or none, such as a handler's `Workflow` or `Agent`                                                                                                                                                                                                                          |
| `firstMatch`   | `{ attribute, per? }`, on a collection                      | The blocks are tried in order and the first whose `attribute` holds is used, such as a handler's responders; `tessere validate` warns about a block that one above it, without the attribute, always takes first. With `per`, blocks compete only for what that attribute takes, such as the events of an `on` |
| `events`       | `true`                                                      | The value names events, with `*` for a word; each must match an event a type declares                                                                                                                                                                                                                          |
| `reservedIds`  | A list of ids, on a type's schema                           | Ids a block of the type can't have, such as the names a stream uses itself                                                                                                                                                                                                                                     |
| `public`       | `true`, on a property of an event's `data`                  | The field is safe to show to a client that follows a run                                                                                                                                                                                                                                                       |

A manifest's schemas use a profile of JSON Schema 2020-12 (CORE-029): `type`, `properties`, `required`, `additionalProperties`, `items`, `minItems`, `maxItems`, `enum`, `const`, `default`, `format`, `pattern`, `minimum`, `maximum`, `minLength`, `maxLength`, `title`, `description`, `examples`, and `$defs` with `$ref` at the top level. Combinators and conditionals, such as `oneOf` and `if`, are not allowed: the DSL checks schemas itself, at a precise place in the script, and this profile keeps every rule one it can explain.

A manifest can also add formats to the schema language of scripts, under `formats` at its top level, each a `pattern` or the `export` of a function that checks a value. A component whose blocks check values against a script's schemas, as a workflow does, names `$formats` among its `construct.args` to receive them, and checks values with `@tessere/schema` ([SPEC](../packages/components/schema/SPEC.md)).

Choose the timing of each expression carefully:

- **`instantiation`** for settings: an address, a port, a header sent with every call. The framework evaluates the value before it creates the component, and the component receives the value.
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

/** Sends text messages through an SMS API. The script type `SmsConnector`. */
export class SmsConnector implements IConnector {
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: SmsConfig,
    private readonly events: IEventEmitter<'message.sent'>,
  ) {}

  getId(): string {
    return this.id;
  }

  getDescription(): string {
    return this.description ?? '';
  }

  getType(): string {
    return 'SMS';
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

| Entry                             | Gives                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| A property name, such as `Config` | The property's value, or `undefined` if the block doesn't give it and it has no default        |
| `$id`                             | The block's id                                                                                 |
| `$target`                         | For a block whose id is a reference, `Type(@id)`, the instance of the definition it refers to  |
| `$attributes`                     | All of the block's attributes as one object, for a type whose keys are open-ended, as `Config` |
| `$events`                         | The instance's event emitter ([Events](#events))                                               |
| `@Name`                           | The shared service of that name, from the service definition                                   |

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
4. **Emit** with `this.events.emit(name, data)`. `emit` returns at once and never fails because of a subscriber. It throws only for an event the type doesn't declare, which is a mistake your tests should find (LOG-024).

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

### The system log

A component writes to the system log through the shared logger, which it receives by naming `'@Logger'` in `construct.args`. `ILogger` has a method for each level, `trace` to `fatal`, which takes a message and optional details, or a `LogFactory` for them:

```ts
this.logger.error('The HTTP listener cannot listen', { listener: this.id, port, error: messageOf(error) });
```

Never write to the console (CORE-005). The logger delivers records after the call returns, so logging never holds up the code that logs (LOG-008).

### Execution context

Everything that handles one incoming event runs in an **execution**, which the framework keeps with `AsyncLocalStorage` and is the only one to start ([SPEC, Execution context](../SPEC.md#execution-context)). An execution holds the values expressions read: `config`; `session`, whose `id` the framework makes and beside which sit the attributes the listener's `Session` block gives (EXC-004); `workflow` and `vars`, which the listener sets as it goes; and the event's own values, such as `request`. Tessere defines no session attribute of its own, not even a correlation id: the script decides what a session holds. The logger ties every record to its session, workflow and step this way (LOG-006), so a component never passes them around.

A component reads the execution through `IExecutionContext`, which it receives by naming `$context` in `construct.args`: `session()` is the session, `values()` the execution's values, `scope()` the workflow and step running, and `get(key)` a value set for the code running now. Two kinds of component do more than read it:

- **A listener** starts each event's execution with the `execute` the `Processor` gives it in its `ListenerContext`, and handles the event inside it. It doesn't hold the store, so it can't start an execution any other way. The framework evaluates the session mapping in the new execution, and tells the listener if it failed; the listener sets its own values, such as `workflow`, through the execution it is given:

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

Throw an error that extends `DomainError`, with a stable `code`, for a failure that is expected, such as another system refusing a request, so that workflows can tell it apart from a bug (CORE-004). A workflow parameter that is not valid is a `WorkflowParamsError`, which listeners turn into a rejection of the event (LSN-009).

### Testing

Tests are Jest files next to the code, `src/**/*.test.ts`, run by `npm test`. ES module tests import `jest` from `@jest/globals`. The packages' tests show the common patterns:

- **An execution context** on `AsyncLocalStorage`, as the framework's `ExecutionContextStore`, which components can't import, and **a recording emitter** that keeps each event with the execution context it was emitted in: see [workflow's tests](../packages/components/workflow/src/index.test.ts).
- **A memory sink**, which keeps each batch it is given: see [logger's tests](../packages/components/logger/src/index.test.ts).
- **Creating a type through the service locator**, to test the manifest and the class together: see [framework's tests](../packages/framework/src/ServiceLocator.test.ts).
- **Running a script end to end** with the runtime: see [runtime's tests](../packages/runtime/src/Runtime.test.ts).

### Documentation

- `README.md`: how to use the package, for script authors, or for engineers if it provides no types.
- `SPEC.md`: what the package must do, as requirements, and a Status section that says what is implemented. Every component has one (NFR-011); see [packages/components/SPEC.md](../packages/components/SPEC.md).
- `manifest.yaml`: a `description` for each type, and comments for anything a schema can't say.
- A component of the Standard Distribution also lists its events in the [logger SPEC, section 6.4](../packages/components/logger/SPEC.md#64-events-of-the-standard-components), and its blocks in the [Reference](reference.md#blocks).

## Core contracts

`@tessere/core` defines what the other packages share. Its [SPEC](../packages/core/SPEC.md) has the requirements.

| Contract            | Methods                                                                                               | Implemented by                                                   | Used by                              |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------ |
| `IListener`         | `getId`, `getDescription`, `getType`, `getConfig`, `start(context)`, `stop()`                         | Listeners, such as `HttpListener`                                | `Processor`                          |
| `IConnector`        | `getId`, `getDescription`, `getType`, `getConfig`, `do(request)`, and `close()` if it holds something | Connectors, such as `HttpConnector`                              | `ConnectorStep`                      |
| `IToolProvider`     | `listTools(signal)`, `callTool(name, args, signal)`                                                   | Connectors whose system offers tools, such as `McpConnector`     | Agents, through `Connector(@id)`     |
| `IWorkflow`         | `getId`, `getDescription`, `getSignature`, `run(params, config)`                                      | `Workflow`, `Agent`                                              | The workflow resolver, agents' tools |
| `IProject`          | `getTitle`, `getConfig`, `getListeners`, `getConnectors`, `getWorkflows`, `getWorkflow(id)`           | The root type, `Project`                                         | `Processor`                          |
| `WorkflowResolver`  | `(workflowId, params) => Promise<result>`                                                             | `Processor`                                                      | Listeners                            |
| `IResolver`         | `resolve(context)`                                                                                    | Expression engines, and the builder for plain values             | Components with run-time values      |
| `IExpressionEngine` | `scan`, `check(source)`, `compile(source, scope)`                                                     | `@tessere/expression-javascript`, `@tessere/expression-mustache` | The DSL and the builder              |
| `ILogger`           | `trace`, `debug`, `info`, `warn`, `error`, `fatal`                                                    | `Logger` in `@tessere/logger`                                    | Every component, for the system log  |
| `IExecutionContext` | `session()`, `values()`, `scope()`, `get(key)`, `within(scope, fn)`, `withValue(key, value, fn)`      | `ExecutionContextStore` in `@tessere/framework`                  | The workflow, the logger             |
| `ExecutionStarter`  | `(input, fn) => result`, where `fn` receives the `Execution`                                          | `Processor`                                                      | Listeners                            |
| `ILogSink`          | `write(records)`, `flush()`                                                                           | Sinks, such as `ConsoleSink`                                     | The logger                           |
| `IEventEmitter`     | `emit(name, data)`                                                                                    | The framework, one per instance                                  | Components that declare events       |
| `IEventSubscriber`  | `receive(event)`                                                                                      | `Logger`, and any subscriber a distribution adds                 | The framework                        |
| `DomainError`       | An `Error` subclass with a stable `code`                                                              | Components' expected errors                                      | Workflows, listeners                 |

Kinds whose shape depends on the component that holds them, `route`, `handler`, `call`, `validator` and `responder`, have no Core interface (CORE-019), and the framework doesn't run them: the listener does. `@tessere/listener-http` has its own `Route`, `Handler` and `WorkflowCall` classes, and declares `IHttpResponder` in [Http.ts](../packages/components/listener-http/src/Http.ts), which `HttpResponder` implements. `Handler` from `@tessere/project` is a simpler handler, one workflow per route, which the placeholders of other listeners still use. `@tessere/listener-openapi` doesn't have handlers of its own: an `OpenApiListener` builds an `HttpListener`, with a route for each operation of its document and a check of each, which the HTTP listener runs around the route's handlers, and its manifest copies the HTTP listener's nested types, whose classes it exports, since manifests can't refer to each other's ([the draft proposal](proposals/openapi-listener.md)). Steps are the workflow component's own: `IStep`, `StepContext` and `StepOutcome` are in [`@tessere/workflow`](../packages/components/workflow/src/Context.ts).

## Kinds of component

### Listeners

A listener receives events from outside, such as HTTP requests or Kafka messages, and starts workflows. It implements `IListener`:

- `start(context)` resolves once the listener is ready to receive events, and rejects if it can't start, such as when its port is in use. The `ListenerContext` holds `workflowResolver`, which runs a workflow by its id; `config`, the project's config, which every expression the listener evaluates reads as `config`; and `execute`.
- `stop()` stops accepting events, and resolves once the events in progress have finished, within a timeout of the listener's.

For each event, a listener:

1. handles the event in an execution it starts with `execute`, with the event's values and its `Session` mapping, which the framework evaluates ([Execution context](#execution-context)). A mapping that fails doesn't fail the event: its session has only its id, and the listener emits an event that says so;
2. finds the route that matches the event, and rejects an event that matches none;
3. maps the event to a workflow's parameters, with the execution's values in scope, such as `request`;
4. runs the workflow through `workflowResolver`, sets its result on the execution as `workflow`, and rejects the event if the workflow throws a `WorkflowParamsError`;
5. turns the result into the protocol's response, through responders. The HTTP listener repeats steps 3 to 5 for each of a route's handlers, until one of a handler's responders answers;
6. emits exactly one event that says how the event ended, such as `request.completed` or `request.failed`, and reports to the system log only a fault that the script didn't cause.

A listener whose events nobody waits for skips step 5, and its event of step 6 is all there is of the outcome. `ScheduleListener` is one: its events are the times its schedules are due, which it waits for itself, each handled in an execution with `schedule` as its value. Since nothing outside holds the process open for it, `tessere run` keeps the process alive until it is stopped. `FilesystemListener` is another: its events are the changes to files that its watchers match, filtered where the watcher sees them, so that a change no watcher matches is not an event at all. It keeps the changes to one file in order, and bounds how many it handles at once ([the draft proposal](proposals/filesystem.md)).

What a route, a handler or a responder is depends on the protocol, so the listener's package declares those types and their interfaces. It can reuse `Handler` from `@tessere/project` if its handlers need nothing else.

A listener that tests can send events implements Core's `IInjectable`: `inject(context, event)` handles one event as `start` would have it handle one it receives, with the same `ListenerContext`, in an execution of its own, but without being started: no port, timer or watcher, and nothing kept on the instance that `start` would refuse, since a test builds the listener and never starts it. It resolves with what the listener would have sent, or, for a listener nobody waits for, how the run ended, and rejects an event it can't take. Declare both shapes in the type's manifest, as `inject`, beside its `schema`: `event`, which `tessere test` checks a test's event against, and `reply`. Keep what the constructor does free of the outside world, such as opening a directory, and do it in `start`. Don't return a type of a third-party library from `inject`, whose declarations may need Node's types; declare the reply as a type of your own. The HTTP listener builds the same Fastify server as `start` and sends the event with Fastify's `inject`; the schedule listener handles the time as when it is due; the filesystem listener matches the change to a watcher as for a change it sees; the MCP listener runs the tool's call in an execution, as a `tools/call` request does ([the draft proposal](proposals/testing.md)).

A listener that lets a client follow a run (RSP-004) runs the workflow with a progress channel, set under Core's `PROGRESS` key with the `withValue` of its `$context`, around its call of `workflowResolver`. Workflows and agents report their start and an agent's text to it, and the framework's emitter offers it every event emitted during the run. Extend Core's `ProgressChannel`, which decides from the script's `ProgressOptions` what reaches the client, in which form and in which order; implement `opened`, which a run's start calls, `send`, which delivers one item in the protocol, and `formFailed`. Wait for `drained()` before sending the response, and call `cancel()` when the client goes away. Declare the `Stream`-like block and its `Event` blocks as nested types of kind `stream` and `stream-event`, exported as Core's `ProgressOptions` and `ProgressEventForm`. The HTTP listener's `EventStream` and the MCP listener's progress channel are the examples.

### Connectors

A connector implements `IConnector`, and makes one call to another system for each `do(request)`. Declare the request and response types it uses, even though `IConnector` types them as `unknown` (CORE-007), and document them for script authors, since a `ConnectorStep`'s `options` are the request and its stored value is the response.

Declare the request in the type's manifest too, as `request`, beside its `schema`: an object schema of what a step's `options` hold. The framework refuses a connector type without one when it loads a distribution, and `tessere validate` checks every step's `options` against it, with the request's own `x-tessere` options for where an expression may be written: give `expression: runtime` to each field a run may compute, and leave it out of a field that must be fixed in the script, such as the Postgres connector's `sql`. A field may refer to a block nested in the connector, with `reference` and `within: connector`, as the Postgres connector's `query` refers to one of its `Queries`; the step then receives that block's instance. `exactlyOne` and `atMostOne` work on the request's keys. The connector still checks what `do` receives, since it gets the request only when the step runs. This is a draft, from [the proposal for the Postgres connector](proposals/postgres.md#9-declared-requests). Emit an event for each call, and one for a call that fails for good, without secrets in the data. A connector is created once and shared by every step that refers to it, so it must not keep state between calls that one call could see from another. A connector that holds something between calls, such as a connection or a session, implements `close()`, which the framework calls when the service stops (CONN-005).

Declare the response too, as `response`: an object schema of what `do` gives, which a step stores. A test's mock of the connector is checked against it, so that a mock can't give what the connector never would; give a default to what a mock may leave out, such as the HTTP connector's `headers`, and none to what follows from another field, such as Postgres's `row`, which is the first of `rows` ([the draft proposal](proposals/testing.md)).

A connector whose system offers tools, such as an MCP server, can also implement Core's `IToolProvider`, so that agents offer them to their models with `Connector(@id)`: `listTools(signal)` gives each tool's name, description and input schema in JSON Schema, and `callTool(name, args, signal)` gives its result as text for a model, with `isError` when the tool reports a failure. The agent knows nothing of the protocol, and checks with `isToolProvider` that the connector is one. Pass the `signal` on, so that a run that stops stops its calls. `McpConnector` is the example ([the draft proposal](proposals/mcp-connector.md)).

A connector whose requests carry paths, names or other values that can come from data must not let them reach further than the script meant. `FilesystemConnector` is the example: every path goes through its `Sandbox`, which refuses paths that leave its root by name or through a link, and its errors and events name paths relative to the root, never the host's ([the draft proposal](proposals/filesystem.md)). A component that needs the same rules, such as `FilesystemListener`, uses the `Sandbox` that `@tessere/connector-filesystem` exports, rather than its own. `PostgresConnector` is the other example: the text of its SQL is fixed when the script is written, since its request declares `sql` without an expression, and every value goes to the database as a parameter, apart from the SQL. Its errors and events leave out Postgres's detail and context, and the quoted values of a type error, which can hold data ([the draft proposal](proposals/postgres.md)). `MysqlConnector` follows it, and also refuses, before anything is sent, every statement but those that read and write rows, since MySQL prepares statements that change tables and commit on their own ([its proposal](proposals/mysql.md)). `MongodbConnector` has no text to fix, so it fixes the documents of each operation, its filter, update or pipeline, which its request declares without an expression. It reads each document as MongoDB does, and sends a parameter so that MongoDB can only read it as a value: a value with a key that starts with `$` is refused, a parameter in an aggregation expression is sent inside `$literal`, and a parameter can't stand where MongoDB reads names or conditions. Its errors leave out the documents and quoted values of MongoDB's messages ([its proposal](proposals/mongodb.md)).

### Steps

A step type implements `IStep` from `@tessere/workflow`, and is of kind `step`, so that a workflow's `Steps` accept it:

- `run(context, runner)` receives `config`, `params` and `state`, and returns what the step did: `{ kind: 'value', value }`, which the workflow stores under the step's id; `{ kind: 'halt', result }`, which ends the workflow; or `{ kind: 'none' }`, which leaves the state and the result as they were. A step that holds steps runs them with `runner`, so that they run as the workflow's own.
- `getLogLevel()` returns the level its `logLevel` attribute sets, if any, `getCondition()` the resolver of its `condition`, and `getResult()` the schema of its `Result`, which the runner checks the step's value against. Extending `AbstractStep` gives all three: a step type passes them to `super` in its options, with its `description`, and declares the attributes in its manifest. `Result` is only for a step type that stores a value.
- `getSteps()` returns the steps a step holds, such as a `BundleStep`'s, so that the workflow checks their `Result` schemas when it is built. A step that holds none doesn't implement it.
- `storesValue()` returns `false` for a step type that never produces a value, such as `LogStep`, so that a skipped step of that type stores nothing rather than `null`. `AbstractStep` returns `true`.

The step runner evaluates a step's condition, and skips the step when it gives `false`, with `{ kind: 'skipped' }`, so a step type writes no code for it. The workflow emits `step.started`, `step.completed`, `step.failed` and `step.skipped` for every step, so a step type emits only events of its own, such as `LogStep`'s `outcome.logged`.

### Log sinks

A sink delivers log records to one destination, such as a file or a log platform. It implements `ILogSink` and is of kind `sink`, so a script's `Logger` can list it in its `Sinks`, and a distribution can make it a shared service for the system log:

- `write(records)` receives one batch of records, and rejects its promise if the delivery fails (LOG-019). Whether it keeps a failed batch and retries is up to the sink, as its destination needs (LOG-011).
- `flush()` delivers anything it still holds, before the process exits (LOG-012).

A sink must never write to the logger it delivers for. By convention, a sink takes no id, and has an `enabled` attribute, evaluated at instantiation, so that a script can turn it on or off per environment. `LogRecord`, in Core, is what a sink receives; the [logger SPEC, section 2](../packages/components/logger/SPEC.md#2-log-records) describes its fields.

### Expression engines

An expression engine implements `IExpressionEngine`. It is not a type of block: a distribution creates it as a shared service and registers it under an indicator ([The service definition](#the-service-definition)).

- `scan` says how the DSL finds the end of an expression: `code` skips strings, comments and balanced braces, as for JavaScript; `text` counts only `{{` and `}}`, as for Mustache.
- `check(source)` reports errors and warnings without evaluating the expression, the dotted paths it reads, such as `config.port`, and whether its result can differ between runs.
- `compile(source, scope)` compiles the expression once, for the names in `scope`, and returns an `IResolver`.

The DSL and the builder use the same engines, so a script that validates also compiles (CORE-035).

### Models

A model type calls an LLM provider for agents and prompt steps. It is of kind `model`, so a script writes it directly in `Project`, as one of the project's models, and it implements `IModel` from `@tessere/agent`, usually by extending `AbstractModel`, which emits `call.completed` and `call.failed` for it:

```ts
export class MistralModel extends AbstractModel {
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

Stream the reply from the provider, and call `request.onText` with each piece of its text as it arrives, so that a client can follow the run (MDL-007); a long reply then doesn't run into an HTTP timeout either. Mark the public fields of your `call.completed`, as the existing model types do.

The [agent SPEC, section 3](../packages/components/agent/SPEC.md#3-models) lists what every model type does: send the conversation unchanged, send back a reply it made in the provider's own form (`native`), never force a tool call, convert schemas with `toStrict` and `toStructuredOutput`, and use the same names for the same settings. Its manifest declares `call.completed` and `call.failed` as `AnthropicModel`'s does. Test it against a local stand-in for the provider's API, through the SDK's `baseURL`, as `@tessere/model-anthropic` does. Supporting another provider changes nothing else: not the DSL, not the agents.

### Event subscribers

An event subscriber implements `IEventSubscriber`: `receive(event)` is called for every event emitted in the service, synchronously, in the async context of the code that emitted it. A distribution names its subscribers in its service definition. A subscriber that throws doesn't affect the component or the other subscribers. The logger is one; another could keep an audit trail, without any component changing.

## Building a distribution

A distribution is Tessere packaged for an organization: the framework, a chosen set of components, the DSL and the CLI, published as an npm package that provides the `tessere` command. The Standard Distribution, `@tessere/runtime`, is one. To offer other components, such as a connector to an in-house system, you build your own: Tessere has no plugins, and a distribution only runs the components built into it (RT-008).

### The service definition

A distribution's `services.yaml` is its half of the service wiring. This is the Standard Distribution's, [packages/runtime/services.yaml](../packages/runtime/services.yaml):

```yaml
# The type of a script's root block.
root: Project

# The packages whose types scripts can use.
components:
  - '@tessere/project'
  - '@tessere/config'
  - '@tessere/workflow'
  - '@tessere/listener-http'
  - '@tessere/connector-http'
  - '@tessere/validator-jsonschema'
  - '@tessere/logger'
  - '@tessere/sink-console'

# Shared services: created once, and injected wherever a manifest names them.
services:
  SystemConsole:
    class: '@tessere/sink-console#ConsoleSink'
    args: ['Writes the system log to stdout.', true, 'stdout', '%env(LOG_FORMAT)%']
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole']]
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
  MustacheExpressions:
    class: '@tessere/expression-mustache#ExpressionEngine'

# The expression engines, by the indicator that selects them.
expressions:
  default: js
  engines:
    js: '@JavaScriptExpressions'
    mus: '@MustacheExpressions'

# The shared services that receive the events components emit.
events:
  subscribers: ['@Logger']
```

| Key           | What it holds                                                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root`        | The type of a script's root block (CORE-023)                                                                                                                                                                                                                                  |
| `components`  | The component packages. The distribution's top-level types are those of all their manifests, and two packages that provide the same type name are an error. An entry `{ package, exclude: [Type] }` leaves types out (CORE-022)                                               |
| `services`    | Shared services: each a `class`, written as `<package>#<export>`, and its constructor `args`, in which `@Name` is another shared service, `%env(NAME)%` an environment variable and `$context` the service's execution context. An argument can be a list of these (CORE-024) |
| `expressions` | The expression engines, each a shared service under an indicator, and the indicator of the default (CORE-035)                                                                                                                                                                 |
| `events`      | `subscribers`: the shared services that receive every event, each an `IEventSubscriber` (CORE-041)                                                                                                                                                                            |

When the definition is loaded, the service locator checks that each manifest's types are exported by their package, that every shared service a manifest names exists, and that each type's event declarations are valid. A mistake in the definition fails at load time, naming what is wrong.

> **Not available yet.** Renaming a type with `rename` (CORE-022), and arguments that are objects, which the draft of layouts needs ([logger SPEC, section 8](../packages/components/logger/SPEC.md#8-layouts)).

### The system log

The system log is the distribution's to configure: a script can't change it (LOG-020). In the definition above:

- `SystemConsole` is the system log's sink. It writes to stdout in the format `LOG_FORMAT` names, `auto` when it is not set: for reading on a terminal, and JSON lines elsewhere (RT-016). Add others, such as a sink for your log platform, to the list in the logger's arguments.
- `Logger` takes the system log's level, here from `LOG_LEVEL`, `$context`, the service's execution context, which the framework provides, and the sinks.
- Naming `@Logger` among the event subscribers writes the app log. Until a script configures its own, the app log goes to the system log's sinks, from its level (LOG-027).

> **Not available yet.** Layouts, which shape what each sink writes into an organization's logging standard. [examples/extended/services.yaml](../examples/extended/services.yaml) shows the draft.

### Packaging a distribution

A distribution is an npm package that depends on `@tessere/runtime`, or on `@tessere/framework`, and on the components it includes, and holds its `services.yaml`. `Runtime`, from `@tessere/runtime`, runs scripts against any service definition:

```ts
import { Runtime } from '@tessere/runtime';

const runtime = await Runtime.create(fileURLToPath(new URL('../services.yaml', import.meta.url)));
const { diagnostics, project } = await runtime.start('index.tess');
```

The Standard Distribution's command line, in [bin.ts](../packages/runtime/src/bin.ts), is built this way, with `@tessere/cli`. Until a distribution can reuse it, a distribution provides its own `bin`, written the same way.

To check the distribution, validate scripts against it, as [StandardDistribution.test.ts](../packages/runtime/src/StandardDistribution.test.ts) does, and run them end to end, as [Runtime.test.ts](../packages/runtime/src/Runtime.test.ts) does. The scripts are the tests' own, never the examples (NFR-018); the `examples` step of `npm run lint` validates those, each against its distribution.

> **Not available yet.** A template for building a distribution (DIST-002); building one on the runtime's command line and wiring, adding or removing components (DIST-006); a Docker image of each distribution (RT-001); and a distribution's name and version, which scripts declare compatibility with (DIST-004).

## Using the framework as a library

`@tessere/framework` runs services from your own code, as the runtime does, with or without a script:

```ts
import { Builder, Processor, ServiceLocator } from '@tessere/framework';

// The distribution: its components and shared services.
const locator = await ServiceLocator.create('./services.yaml');

// The components a service model describes, such as one @tessere/dsl made from a script.
const project = await new Builder(locator).build(model);

// Start the listeners, and stop them again.
const processor = new Processor(project, logger);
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

The [framework's README](../packages/framework/README.md) has the details.

> **Not available yet.** A typed API for wiring components in TypeScript (FW-010): for now, a library user builds a service model, or the instances, by hand.

## Conventions

- **Specifications first.** A change in behavior starts in the relevant `SPEC.md`, whose requirements have stable ids and say MUST, SHOULD or MAY. Each package's Status section says what is implemented. The conventions are in [About this document](../SPEC.md#about-this-document).
- **Modules.** Packages are ES modules. Relative imports omit the extension (`'./x'`), and type-only imports use `import type`, since `verbatimModuleSyntax` is on.
- **Names.** An `interface` declares a contract, has at least one method, and its name starts with `I`, such as `IListener`. A shape that only describes data is a `type`, without the prefix, such as `LogRecord`. A class has no prefix (NFR-012).
- **Comments.** `/** */` for the exported API, in prose; `//` for everything else.
- **Logging.** Components never write to the console: the system log goes through `ILogger`, and the app log through events.
- **Checks.** Run `npm run format`, then `npm run lint`, `npm test` and `npm run test:packages`, as the pre-commit hook and CI do.
