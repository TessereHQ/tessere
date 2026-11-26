# Tessere tutorial

This tutorial runs a small Tessere service, follows a request through the code, and then builds a slightly larger service step by step. It covers what works today: an HTTP listener whose routes run handlers that start workflows made of data and halt steps ([section 7](#7-what-doesnt-work-yet) lists what doesn't).

## 1. Set up

From the repository root, select the Node version in `.nvmrc`, install the dependencies and build every package:

```bash
source "$HOME/.nvm/nvm.sh" --no-use && nvm use
npm install
npm run build
```

The `tessere` command is the [`tessere`](../tessere) script in the repository root, which runs `packages/runtime/dist/bin.js` with Node. The commands in this tutorial call it as `./tessere` from the repository root.

Run `npm run build` again after changing any TypeScript, since packages use each other's `dist/` folders. Scripts (`.tess` files) need no build.

## 2. Run your first service

[`examples/hello/index.tess`](../examples/hello/index.tess) is the smallest service that does something: `POST /hello` starts a workflow that builds a greeting, and a responder turns the workflow's result into the response.

Start it:

```bash
./tessere run --script examples/hello/index.tess
```

In another terminal, call it:

```bash
curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"message":"Hello, Ada!"}

curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{}'
# 400: the workflow requires a name

curl localhost:8080/nope
# 404: no route matches
```

The service writes its log to stdout, one record per line ([Logs](#5-logs)). Stop it with Ctrl+C: requests in progress finish first, then the log is flushed.

To check a script without running it, use `./tessere validate --script <file>`. It prints each problem with its line and column, and exits with 1 if there are errors.

## 3. What happened

These packages did the work, in this order:

```
tessere run --script index.tess
│
├─ bin.ts             The Standard Distribution's command: hands the distribution,
│                     its name, version and services.yaml, to the framework's.
├─ main               Parses the command line and loads .env.
│
├─ Runtime.create     Sets up the service locator from packages/runtime/services.yaml:
│                     the component packages, their manifests and the shared services.
│
└─ Runtime.start      Logs which distribution, and which version, runs the service.
   ├─ Dsl.process       Parses the script and checks it against the manifests.
   │                    The result is a service model: a tree of blocks.
   ├─ Builder.build     Turns each block into values, and has the service locator
   │                    check them and create the instance. The root block gives a Project.
   └─ Processor.start   Starts the project's listeners.
                        The HTTP listener opens port 8080.
```

| Step               | Package              | File                                                                                         |
| ------------------ | -------------------- | -------------------------------------------------------------------------------------------- |
| Distribution       | `@tessere/runtime`   | [bin.ts](../packages/runtime/src/bin.ts), [services.yaml](../packages/runtime/services.yaml) |
| Command line       | `@tessere/framework` | [Cli.ts](../packages/framework/src/Cli.ts)                                                   |
| Runtime            | `@tessere/framework` | [Runtime.ts](../packages/framework/src/Runtime.ts)                                           |
| Service locator    | `@tessere/framework` | [ServiceLocator.ts](../packages/framework/src/ServiceLocator.ts)                             |
| Parse and validate | `@tessere/dsl`       | [Dsl.ts](../packages/components/dsl/src/Dsl.ts)                                              |
| Build              | `@tessere/framework` | [Builder.ts](../packages/framework/src/Builder.ts)                                           |
| Run                | `@tessere/framework` | [Processor.ts](../packages/framework/src/Processor.ts)                                       |

### 3.1 The distribution: `services.yaml`

Before it reads your script, the runtime needs to know which block types exist and which classes implement them. That is the distribution's job, and the distribution is the first thing `Runtime.create` takes: its name, its version and its service definition. The Standard Distribution's [bin.ts](../packages/runtime/src/bin.ts) gives the framework's `tessere` command its own, whose service definition is [`packages/runtime/services.yaml`](../packages/runtime/services.yaml), and the command passes it on as `Runtime.create(distribution)`. A different distribution gives its own instead.

`services.yaml` has four parts:

- **`components`**: the packages whose types scripts can use, such as `@tessere/listener-http`. Each package names its manifest in its `package.json`, under `tessere.manifest`.
- **`services`**: shared services, created once and passed to every component that asks for them, such as `Logger`. An argument written `%env(LOG_LEVEL)%` is read from the environment.
- **`expressions`**: the expression engines. `{{ ... }}` uses the default, JavaScript; `(mus){{ ... }}` uses Mustache.
- **`events`**: the shared services that receive the events components emit, such as a request that was answered. The logger is one: it writes them to the app log ([section 5](#5-logs)).

`ServiceLocator.create` reads the file, loads each package's manifest and module, checks that every type's class is exported, and creates the shared services. The result is the **service locator**: it creates an instance of any type by name, as the type's manifest says.

### 3.2 Manifests: what a block means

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
      args: [$id, description, Config, Session, '@Logger', $events]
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

### 3.3 The service model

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
  source: { file: 'examples/hello/index.tess', line: 20, column: 8 },
}
```

Expressions, references and placeholders are kept as marked objects (`{ $__value__: 'expression', ... }`). The DSL checks them, but nothing is evaluated yet.

### 3.4 The builder and the service locator: from model to instances

Neither knows any component. The builder turns each node into values: the block's id, its attributes, and its child blocks, which it builds first. It passes them to the service locator's `instantiate`, which checks them against the type's schema and calls the class with the arguments `construct` lists. For the route above:

| `construct` argument  | Comes from                            | Value                |
| --------------------- | ------------------------------------- | -------------------- |
| `$id`                 | the block's id                        | `'hello'`            |
| `method`, `path`      | attributes                            | `'POST'`, `'/hello'` |
| `Handlers`            | a child list, each built first        | `[Handler]`          |
| `@Logger` (elsewhere) | a shared service from `services.yaml` | the system logger    |
| `$events` (elsewhere) | the service locator                   | the block's emitter  |

So the route is built as `new Route('hello', 'POST', '/hello', [handler])`, and the handler, before it, as `new Handler(undefined, call, undefined, [responder])`, where `call` is `new WorkflowCall('greet', params)`: the id of the workflow it calls, and its parameters.

Before that, the service locator checks the values against the schema, so a component always gets what its manifest declares. A string where the schema expects a number, an integer or a boolean is converted first, if it is written exactly as that value, such as `"8080"` from an environment variable. Anything else that doesn't fit stops the start, naming the block, the property and the value:

```
Cannot build HttpListener 'api' at index.tess:19:5: Config.port must be an integer, not 'abc'
```

The builder evaluates values in two ways:

- **When the service starts.** The project's `Config` block is evaluated first, top to bottom, so that every other value can read `config`. `%env(NAME)%` and `%secret(NAME)%` are read from the environment at this point.
- **For each request.** A property the manifest marks `expression: runtime`, such as a workflow call's `params` or a responder's `body`, is compiled once and given to the component as a resolver. The component calls `resolve(context)` for each request, with names such as `request` or `workflow` in the context.

A reference such as `connector = @billing` gives the same instance as the `HttpConnector(billing)` block itself, because each block is built once, and so does an alias such as `Handler(@check-token)`.

The root block, `Project`, gives a [`Project`](../packages/components/project/src/index.ts) instance. It holds the listeners, workflows and config.

### 3.5 Starting

`Processor.start` gets the project's config and starts each listener with three things:

- a **workflow resolver**, a function that runs a workflow by id: `(id, params) => project.getWorkflow(id).run(params, config)`. Listeners never see the project.
- the **config**, for the listener's own expressions.
- **`execute`**, which starts the execution of a request ([3.6](#36-a-request)).

What a listener does with a request is its own: the `Processor` knows nothing about routes, handlers or responders.

The HTTP listener registers each route with Fastify and opens its port.

### 3.6 A request

A `POST /hello` request runs through [`HttpListener`](../packages/components/listener-http/src/HttpListener.ts):

1. **Start the execution.** The listener calls `execute` with the request. The framework creates the request's execution context, which holds `config`, `request`, the `session`, with an id of its own, `workflow` and `vars`, and evaluates the listener's `Session` block, if it has one. Everything that follows runs in it, so every log record of the request names its session.
2. **Map.** The route's first handler evaluates its workflow call's `params` with those values in scope, which gives `{ name: 'Ada' }`. If the expression fails, the response is a 400.
3. **Run.** The listener calls the workflow resolver with `greet` and the parameters. [`Workflow.run`](../packages/components/workflow/src/index.ts) checks them against the `Params` schema: a missing `name` throws `WorkflowParamsError`, which the listener turns into a 400. Then it runs each step with `config`, `params` and `state` in scope. Its result is the value of the last step, `{ message: 'Hello, Ada!' }`, checked against the `Result` schema. The listener sets it on the execution as `workflow`.
4. **Respond.** The first of the handler's responders whose `condition` holds builds the response, reading `workflow`. A responder without a condition always matches. If none matched, the next handler would run.

A workflow that throws gives a 500, and so does a request that no handler answers. However the request ends, the listener emits one event that says how, such as `request.completed` or `request.rejected` ([section 5](#5-logs)).

### 3.7 Stopping

On Ctrl+C or SIGTERM, the `tessere` command stops the service. `Processor.stop` stops each listener, which lets requests in progress finish (by default within 10 seconds). Then the distribution flushes the logger.

## 4. Write your own script

This section builds a second script, [`docs/index.tess`](index.tess), a piece at a time. Unlike the hello service, it takes the name from the path: it greets by name on `GET /greet/{name}`, can shout, and refuses strangers.

### 4.1 Blocks, attributes and lists

A script is made of blocks. A block's type starts with a capital letter, and its id, if it has one, goes in parentheses: `Workflow(greet)`. What a block holds is on the lines below it, indented by two more spaces: there are no braces. There, `name = value` sets an attribute, and a capitalized name is a child block, such as `Config`, or a collection of them, such as `Steps`, with its blocks indented below it. The manifest says which are allowed. `tessere validate` names what the block accepts when you get one wrong, and says how far a line should be indented when it isn't.

Start with the project, its config and a listener. The listener goes directly in `Project`, and so will the workflow: their types, `HttpListener` and `Workflow`, say what they are.

```text
Project
  title = "Tutorial"

  Config
    greeting = %env(GREETING, "Hello")%

  HttpListener(api)
    Config
      port = 8080
    // next section

  // The workflow, section 4.4
```

`%env(GREETING, "Hello")%` reads an environment variable when the service starts, and gives `"Hello"` if it is not set. Without a default, as in `%env(GREETING)%`, the start fails if the variable is not set, which is what you want for a value the service can't do without. A variable that is set but empty is a value, so `GREETING=` gives an empty greeting. The default is always a string, like the environment variables themselves. Only the project's `Config` may read the environment. Other blocks read `config.greeting` instead, so the values a service depends on are in one place. `%secret(NAME)%` works the same way and also reads an environment variable for now, but it can't have a default: that would put the secret in the script.

A block's own configuration can read the project's config too, wherever its manifest allows an expression. To take the listener's port from the environment:

```text
Config
  greeting = %env(GREETING, "Hello")%
  port = %env(PORT, "8080")%
…
HttpListener(api)
  Config
    port = {{ Number(config.port) }}
  …
```

Environment variables are always strings, so convert one where the block expects a number. These expressions are evaluated once, when the service starts. Only `config` is in scope, because there is no request yet.

### 4.2 A route and its handlers

```text
Route(greet)
  method = "GET"
  path = "/greet/{name}"

  Handlers
    Handler
      Workflow(@greet)
        params
          name = {{ request.params.name }}
          shout = {{ request.query.shout === "true" }}

      Responders
        // section 4.5
```

`{name}` in the path is a path parameter, available as `request.params.name`. The request also has `query`, `headers`, `body`, `method` and `path`.

A route runs its handlers in order, until one answers. Here there is one. `Workflow(@greet)` calls the workflow with the id `greet`, with the parameters `params` gives: it is a call, not the workflow itself. Ids are unique in a script, so the reference needs no type.

`{{ ... }}` is an expression. By default it is JavaScript, limited to a safe subset of the language: a single expression, or statements with a `return`. The names an expression can read depend on where it is:

| Where                                   | Names in scope                                     |
| --------------------------------------- | -------------------------------------------------- |
| The project's `Config`                  | `config` (the keys above it)                       |
| A listener's `Session`                  | `config`, `request`                                |
| A route's handlers and their responders | `config`, `request`, `session`, `workflow`, `vars` |
| A workflow's `Steps` and `Result`       | `config`, `params`, `state`                        |

`workflow` is the result of the last workflow a handler ran, and `vars` what handlers stored for the ones after them. An expression that uses a name not in scope is an error when you validate.

### 4.3 A workflow's parameters and result

```text
Workflow(greet)
  description = "Greets someone by name."

  Params
    name: string
    shout: boolean = false

  Result
    message: string
    refused: boolean

  Steps
    // next section
```

`Params` and `Result` are each a schema: here an object, with a line for each of its properties, its name, a colon and its type. A property must be given unless a `?` follows its name, as in `note?: string`, or it has a default, written after its type, which fills it in when it is not given, as `shout` does. The workflow checks its parameters against `Params` before it runs any step. A missing, mistyped or unknown parameter is rejected, and the HTTP listener answers 400. The result is checked the same way when the workflow ends. A wrong result is a bug in the script, so it gives a 500. The [Reference](reference.md#schemas) lists everything a schema can say.

### 4.4 Steps and state

```text
Steps
  HaltStep(stranger)
    condition = {{ params.name === "stranger" }}
    resolver = {{
      return { message: "I don't talk to strangers", refused: true }
    }}
  DataStep(text)
    resolver = {{ `${config.greeting}, ${params.name}!` }}
  DataStep(reply)
    resolver = {{
      return {
        message: params.shout ? state.text.toUpperCase() : state.text,
        refused: false
      }
    }}
```

The steps run in order:

- A **`DataStep`** computes a value. The workflow stores it in the state under the step's id, so later steps read it as `state.<id>`. Here `reply` reads `state.text`.
- A **`HaltStep`** ends the workflow when its `condition` holds, with what its `resolver` returns as the result. Otherwise it is skipped, stores `null`, and the workflow continues. Any step can take a `condition`.

The workflow's result is the value of the last step that ran: `reply`'s object, or the halt step's. `Result` could also build it from `params` and `state` with a `resolver`.

### 4.5 Responders

```text
Responders
  Responder(refused)
    condition = {{ workflow.refused }}
    statusCode = 403
    body
      message = {{ workflow.message }}
  Responder(greeting)
    body
      message = {{ workflow.message }}
```

When the workflow has run, the handler tries its responders, and the first whose `condition` holds sends the response, so put the most specific one first. `workflow` is the workflow's result. `statusCode` defaults to 200. A `body` that is an object or a list is sent as JSON, and a string as text. `headers` takes an object of header names and values, such as `x-greeting = "yes"` below it. If no responder matched, the route's next handler would run.

### 4.6 Run it

Stop the hello service first, since both use port 8080. Then validate and start the tutorial script:

```bash
./tessere validate --script docs/index.tess
./tessere run --script docs/index.tess
```

```bash
curl localhost:8080/greet/Ada                  # {"message":"Hello, Ada!"}
curl 'localhost:8080/greet/Ada?shout=true'     # {"message":"HELLO, ADA!"}
curl -i localhost:8080/greet/stranger          # 403 {"message":"I don't talk to strangers"}
```

Now start it again with `GREETING=Hi ./tessere run --script docs/index.tess`, and the greeting becomes `Hi, Ada!`. Instead of setting `GREETING` on the command line, you can put it in a `.env` file in the folder you run `tessere` from:

```
GREETING=Hi
```

Variables already set in the environment take precedence over `.env`. The repository's `.gitignore` excludes `.env`.

### 4.7 When something is wrong

`tessere validate` reports every problem it finds, with the place and the alternatives:

```
index.tess:30:24: error DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'gret'. Available: greet
index.tess:42:15: error DSL_UNKNOWN_ATTRIBUTE: HttpResponder has no 'statuscode'. Available: condition, statusCode, headers, body
```

`tessere run` validates first and refuses to start a script with errors. A problem that only shows when the service starts names the block and its place too. For example, with `greeting = %env(GREETING)%`, without a default, and `GREETING` not set:

```
Cannot evaluate config.greeting in Config at docs/index.tess:13:3: The environment variable 'GREETING', read at docs/index.tess:15:16, is not set
```

The first place is the `Config` block, the second the `%env(GREETING)%` itself.

## 5. Logs

The service writes one record per line to stdout. In a terminal, each line is for reading, in color: the time, the level, the stream and the message, then where the record comes from, and the details as JSON:

```
2026-11-24T03:10:52.874Z INFO  system The service is starting {"distribution":"@tessere/runtime","version":"0.1.0","script":"docs/index.tess"}
2026-11-24T03:10:53.021Z INFO  system The service started {"project":"Tutorial","listeners":["api"]}
2026-11-24T03:10:53.064Z INFO  app    The request was answered (component=api session.id=faa9…) {"name":"request.completed",…}
```

When the output goes to a file, a pipe or a container's log, each record is one JSON object instead, for the programs that collect logs: `timestamp`, `level`, `stream`, `message` and `event` (the details), then where the record comes from: `component`, the block that reported it, `session`, the request it belongs to, and `workflow`, the workflow and the step that was running. `LOG_FORMAT=json` writes JSON in a terminal too, and `LOG_FORMAT=pretty` lines for reading wherever the log goes.

There are two streams, told apart by `stream`:

- The **system log** is for the people who run the service: a listener starting, a port in use. Where it goes is set in `services.yaml`, not in the script.
- The **app log** is for you, the author: what happens to your application. Components report it as **events**, such as `request.completed`, and the logger writes them as records.

Until a script sets up its app log, both streams share the console and one level, set with `LOG_LEVEL` (`trace`, `debug`, `info`, `warn`, `error`, `fatal`; the default is `info`). At `info`, each request gives one record, here as JSON:

```json
{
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
      "duration": 2.6
    }
  },
  "component": "api",
  "session": { "id": "…" }
}
```

At `debug`, the workflow also reports each step it starts and completes, with what the step produced:

```bash
LOG_LEVEL=debug ./tessere run --script docs/index.tess
```

The script can do more:

- **A level for one workflow or step.** `logLevel = "debug"` on a `Workflow` or a step shows everything it does, including the calls its connectors make, while the rest of the service stays at `info`.
- **A record of your own.** A `LogStep` writes one record with your level, message and data, if its `condition` holds:

  ```text
  LogStep(greeted)
    level = "info"
    message = "Greeted someone"
    data = {{ params.name }}
  ```

  It doesn't change the state or the workflow's result.

- **An app log of its own.** A `Logger` block that says from which level the app log is written, and in its `Sinks` collection, where to. What it leaves out stays as the system log's:

  ```text
  Logger
    level = "debug"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"
  ```

The system log keeps its own level and sinks: a script can't change them.

## 6. Use it from code

The runtime engine is also a library, in `@tessere/framework`. This is what `tessere run` does:

```ts
import { once } from 'node:events';
import { Runtime } from '@tessere/framework';
// The Standard Distribution: its name, its version and its service
// definition, which ships with the runtime package.
import { distribution } from '@tessere/runtime';

const runtime = await Runtime.create(distribution);
const { diagnostics, project } = await runtime.start('examples/hello/index.tess');
for (const diagnostic of diagnostics) console.error(String(diagnostic));

if (project !== null) {
  await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]); // Ctrl+C or SIGTERM
}
// Stops the service, if it started, and flushes the log.
await runtime.close();
```

`runtime.validate(path)` only checks the script. Your own distribution is a package like `@tessere/runtime`, with the components you choose; [Building a distribution](distro.md) shows how to build one. To put the pieces together yourself, use `ServiceLocator`, `Builder` and `Processor` from `@tessere/framework`; see its [README](../packages/framework/README.md).

## 7. What doesn't work yet

## 8. Where to look next

| To understand                               | Read                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| How to write scripts and run the services   | The [User Guide](user-guide.md)                                                                                     |
| Which blocks exist, and every attribute     | The [Reference](reference.md)                                                                                       |
| What a service logs, in a service that runs | [`examples/logging`](../examples/logging)                                                                           |
| Bundles, sub-workflows and delays, at work  | [`examples/tea-shop`](../examples/tea-shop)                                                                         |
| A larger script with every feature          | [`examples/extended/index.tess`](../examples/extended/index.tess) (it validates, but uses parts that don't run yet) |
| How Tessere is built, and how to extend it  | [Internals](internals.md)                                                                                           |
| The whole design                            | [`SPEC.md`](../SPEC.md)                                                                                             |
