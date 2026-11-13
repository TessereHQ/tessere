# Tessere tutorial

This tutorial runs a small Tessere service, follows a request through the code, and then builds a slightly larger service step by step. It covers what works today: an HTTP listener whose routes start workflows made of data and halt steps. Validators don't work yet ([section 7](#7-what-doesnt-work-yet)).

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

The service writes its log to stdout as JSON lines. Stop it with Ctrl+C: requests in progress finish first, then the log is flushed.

To check a script without running it, use `./tessere validate --script <file>`. It prints each problem with its line and column, and exits with 1 if there are errors.

## 3. What happened

Four packages did the work, in this order:

```
tessere run --script index.tess
│
├─ bin.ts             Parses the command line and loads .env.
│
├─ Runtime.create     Sets up the service locator from packages/runtime/services.yaml:
│                     the component packages, their manifests and the shared services.
│
└─ Runtime.start
   ├─ Dsl.process       Parses the script and checks it against the manifests.
   │                    The result is a service model: a tree of blocks.
   ├─ Builder.build     Turns each block into values, and has the service locator
   │                    check them and create the instance. The root block gives a Project.
   └─ Processor.start   Starts the project's listeners.
                        The HTTP listener opens port 8080.
```

| Step               | Package              | File                                                             |
| ------------------ | -------------------- | ---------------------------------------------------------------- |
| Command line       | `@tessere/runtime`   | [bin.ts](../packages/runtime/src/bin.ts)                         |
| Runtime            | `@tessere/runtime`   | [Runtime.ts](../packages/runtime/src/Runtime.ts)                 |
| Service locator    | `@tessere/framework` | [ServiceLocator.ts](../packages/framework/src/ServiceLocator.ts) |
| Parse and validate | `@tessere/dsl`       | [Dsl.ts](../packages/components/dsl/src/Dsl.ts)                  |
| Build              | `@tessere/framework` | [Builder.ts](../packages/framework/src/Builder.ts)               |
| Run                | `@tessere/framework` | [Processor.ts](../packages/framework/src/Processor.ts)           |

### 3.1 The distribution: `services.yaml`

Before it reads your script, the runtime needs to know which block types exist and which classes implement them. That is the distribution's job, and its service definition is the first thing `Runtime.create` takes. The `tessere` command passes the Standard Distribution's, [`packages/runtime/services.yaml`](../packages/runtime/services.yaml): in [bin.ts](../packages/runtime/src/bin.ts) it is `Runtime.create(STANDARD_SERVICES)`. A different distribution passes its own path instead.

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
      args: [$id, description, Config, '@Logger', '@LogContext', $events]
      calls:
        - method: setRoutes
          args: [Routes]
    types:
      Route: # only valid inside an HttpListener
        ...
        construct:
          args: [$id, method, path, Validators, Handler, Responders]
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
    Handler: { type: 'Handler', attributes: { workflow: <reference to greet>, params: <expression> }, ... },
    Responders: [ { type: 'HttpResponder', id: 'greeting', ... } ],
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
| `Validators`          | a child list; not in the script       | `undefined`          |
| `Handler`             | a child block, built first            | a `Handler` instance |
| `Responders`          | a child list, each built first        | `[HttpResponder]`    |
| `@Logger` (elsewhere) | a shared service from `services.yaml` | the system logger    |
| `$events` (elsewhere) | the service locator                   | the block's emitter  |

So the route is built as `new Route('hello', 'POST', '/hello', undefined, handler, [responder])`.

Before that, the service locator checks the values against the schema, so a component always gets what its manifest declares. A string where the schema expects a number, an integer or a boolean is converted first, if it is written exactly as that value, such as `"8080"` from an environment variable. Anything else that doesn't fit stops the start, naming the block, the property and the value:

```
Cannot build HttpListener 'api' at index.tess:19:5: Config.port must be an integer, not 'abc'
```

The builder evaluates values in two ways:

- **When the service starts.** The project's `Config` block is evaluated first, top to bottom, so that every other value can read `config`. `%env(NAME)%` and `%secret(NAME)%` are read from the environment at this point.
- **For each request.** A property the manifest marks `expression: runtime`, such as the handler's `params` or a responder's `body`, is compiled once and given to the component as a resolver. The component calls `resolve(context)` for each request, with names such as `request` or `result` in the context.

A reference such as `workflow = @greet` gives the same instance as the `Workflow(greet)` block itself, because each block is built once.

The root block, `Project`, gives a [`Project`](../packages/components/project/src/index.ts) instance. It holds the listeners, workflows and config.

### 3.5 Starting

`Processor.start` gets the project's config and starts each listener with two things:

- a **workflow resolver**, a function that runs a workflow by id: `(id, params) => project.getWorkflow(id).run(params, config)`. Listeners never see the project.
- the **config**, for the listener's own expressions.

The HTTP listener registers each route with Fastify and opens its port.

### 3.6 A request

A `POST /hello` request runs through [`HttpListener.handle`](../packages/components/listener-http/src/HttpListener.ts):

1. **Validate.** Each of the route's validators checks the request. There are none here (and validators accept everything for now).
2. **Map.** The `Handler` evaluates `params` with `config` and `request` in scope, which gives `{ name: 'Ada' }`. If the expression fails, the response is a 400.
3. **Run.** The listener calls the workflow resolver with `greet` and the parameters. [`Workflow.run`](../packages/components/workflow/src/index.ts) checks them against `Params`: a missing `name` throws `WorkflowParamsError`, which the listener turns into a 400. Then it runs each step with `config`, `params` and `state` in scope. Its result is the value of the last step, `{ message: 'Hello, Ada!' }`, checked against `Result`.
4. **Respond.** The first responder whose `condition` holds builds the response, with `config`, `request` and `result` in scope. A responder without a condition always matches.

A workflow that throws gives a 500. A result that no responder matches also gives a 500. However the request ends, the listener emits one event that says how, such as `request.completed` or `request.rejected` ([section 5](#5-logs)).

### 3.7 Stopping

On Ctrl+C or SIGTERM, `bin.ts` stops the service. `Processor.stop` stops each listener, which lets requests in progress finish (by default within 10 seconds). Then the distribution flushes the logger.

## 4. Write your own script

This section builds a second script, [`docs/index.tess`](index.tess), a piece at a time. Unlike the hello service, it takes the name from the path: it greets by name on `GET /greet/{name}`, can shout, and refuses strangers.

### 4.1 Blocks, attributes and lists

A script is made of blocks. A block's type starts with a capital letter, and its id, if it has one, goes in parentheses: `Workflow(greet) { ... }`. Inside, `name = value` sets an attribute, and a capitalized name is a child block (`Config { ... }`) or a list of them (`Routes [ ... ]`). The manifest says which are allowed. `tessere validate` names what the block accepts when you get one wrong.

Start with the project, its config and a listener:

```hcl
Project {
  title = "Tutorial"

  Config {
    greeting = %env(GREETING, "Hello")%
  }

  Listeners [
    HttpListener(api) {
      Config {
        port = 8080
      }
      Routes [
        // next section
      ]
    }
  ]

  Workflows [
    // section 4.4
  ]
}
```

`%env(GREETING, "Hello")%` reads an environment variable when the service starts, and gives `"Hello"` if it is not set. Without a default, as in `%env(GREETING)%`, the start fails if the variable is not set, which is what you want for a value the service can't do without. A variable that is set but empty is a value, so `GREETING=` gives an empty greeting. The default is always a string, like the environment variables themselves. Only the project's `Config` may read the environment. Other blocks read `config.greeting` instead, so the values a service depends on are in one place. `%secret(NAME)%` works the same way and also reads an environment variable for now, but it can't have a default: that would put the secret in the script.

A block's own configuration can read the project's config too, wherever its manifest allows an expression. To take the listener's port from the environment:

```hcl
Config {
  greeting = %env(GREETING, "Hello")%
  port = %env(PORT, "8080")%
}
...
HttpListener(api) {
  Config {
    port = {{ Number(config.port) }}
  }
  ...
}
```

Environment variables are always strings, so convert one where the block expects a number. These expressions are evaluated once, when the service starts. Only `config` is in scope, because there is no request yet.

### 4.2 A route and its handler

```hcl
Route(greet) {
  method = "GET"
  path = "/greet/{name}"

  Handler {
    workflow = @greet
    params = {
      name = {{ request.params.name }}
      shout = {{ request.query.shout === "true" }}
    }
  }

  Responders [
    // section 4.6
  ]
}
```

`{name}` in the path is a path parameter, available as `request.params.name`. The request also has `query`, `headers`, `body`, `method` and `path`.

`@greet` is a reference to the block with the id `greet`. Ids are unique in a script, so the reference needs no type.

`{{ ... }}` is an expression. By default it is JavaScript, limited to a safe subset of the language: a single expression, or statements with a `return`. The names an expression can read depend on where it is:

| Where                  | Names in scope                |
| ---------------------- | ----------------------------- |
| The project's `Config` | `config` (the keys above it)  |
| A route's `Handler`    | `config`, `request`           |
| A route's `Responders` | `config`, `request`, `result` |
| A workflow's `Steps`   | `config`, `params`, `state`   |

An expression that uses a name not in scope is an error when you validate.

### 4.3 A workflow's parameters and result

```hcl
Workflow(greet) {
  description = "Greets someone by name."

  Params [
    Field(name) {
      type = "string"
    }
    Field(shout) {
      type = "boolean"
      required = false
      default = false
    }
  ]

  Result [
    Field(message) {
      type = "string"
    }
    Field(refused) {
      type = "boolean"
    }
  ]

  Steps [
    // next section
  ]
}
```

The workflow checks its parameters before it runs any step. A missing or mistyped parameter, or one it doesn't declare, is rejected, and the HTTP listener answers 400. `default` fills in a parameter that is not given. `Result` is checked the same way when the workflow ends. A wrong result is a bug in the script, so it gives a 500.

### 4.4 Steps and state

```hcl
Steps [
  HaltStep(stranger) {
    condition = {{ params.name === "stranger" }}
    handler = {{
      return { message: "I don't talk to strangers", refused: true }
    }}
  }
  DataStep(text) {
    source = {{ `${config.greeting}, ${params.name}!` }}
  }
  DataStep(reply) {
    source = {{
      return {
        message: params.shout ? state.text.toUpperCase() : state.text,
        refused: false
      }
    }}
  }
]
```

The steps run in order:

- A **`DataStep`** computes a value. The workflow stores it in the state under the step's id, so later steps read it as `state.<id>`. Here `reply` reads `state.text`.
- A **`HaltStep`** ends the workflow when its `condition` holds, with what `handler` returns as the result. Otherwise it stores `false` and the workflow continues.

The workflow's result is the value of the last step that ran: `reply`'s object, or the halt step's.

### 4.5 Responders

```hcl
Responders [
  HttpResponder(refused) {
    condition = {{ result.refused }}
    statusCode = 403
    body = {
      message = {{ result.message }}
    }
  }
  HttpResponder(greeting) {
    body = {
      message = {{ result.message }}
    }
  }
]
```

The first responder whose `condition` holds sends the response, so put the most specific one first. `statusCode` defaults to 200. A `body` that is an object or a list is sent as JSON, and a string as text. `headers` takes an object of header names and values, such as `headers = { x-greeting = "yes" }`.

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

The service writes one JSON object per line to stdout: `timestamp`, `level`, `stream`, `message` and `event` (the details), then where the record comes from: `component`, the block that reported it, `session`, the request it belongs to, and `workflow`, the workflow and the step that was running. There are two streams, told apart by `stream`:

- The **system log** is for the people who run the service: a listener starting, a port in use. Where it goes is set in `services.yaml`, not in the script.
- The **app log** is for you, the author: what happens to your application. Components report it as **events**, such as `request.completed`, and the logger writes them as records.

Until a script sets up its app log, both streams share the console and one level, set with `LOG_LEVEL` (`trace`, `debug`, `info`, `warn`, `error`, `fatal`; the default is `info`). At `info`, each request gives one record:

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

  ```hcl
  LogStep(greeted) {
    level = "info"
    message = "Greeted someone"
    data = {{ params.name }}
  }
  ```

  It doesn't change the state or the workflow's result.

- **An app log of its own.** A `Logger` block that says from which level the app log is written, and in its `Sinks` collection, where to. What it leaves out stays as the system log's:

  ```hcl
  Logger {
    level = "debug"

    Sinks [
      ConsoleSink {
        output = "stderr"
        format = "pretty"
      }
    ]
  }
  ```

The system log keeps its own level and sinks: a script can't change them.

## 6. Use it from code

The runtime is also a library. This is what `tessere run` does:

```ts
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Runtime } from '@tessere/runtime';

// The Standard Distribution's service definition, which ships with the
// runtime package.
const services = fileURLToPath(import.meta.resolve('@tessere/runtime/services.yaml'));
const runtime = await Runtime.create(services);
const { diagnostics, project } = await runtime.start('examples/hello/index.tess');
for (const diagnostic of diagnostics) console.error(String(diagnostic));

if (project !== null) {
  await Promise.race([once(process, 'SIGINT'), once(process, 'SIGTERM')]); // Ctrl+C or SIGTERM
}
// Stops the service, if it started, and flushes the log.
await runtime.close();
```

`runtime.validate(path)` only checks the script. To put the pieces together yourself, for example with your own distribution, use `ServiceLocator`, `Builder` and `Processor` from `@tessere/framework`; see its [README](../packages/framework/README.md).

## 7. What doesn't work yet

- **Layouts.** Records are written in the shape Tessere builds them. A `Logger` block's `layout`, which says what each record holds, is planned: the service doesn't start with one yet.
- **Validators.** `JsonSchemaValidator` accepts every request.
- **Workflow results** are the value of the last step. This is provisional until the spec says how a workflow builds its result.

## 8. Where to look next

| To understand                               | Read                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| How to write scripts and run the services   | The [User Guide](user-guide.md)                                                                                     |
| Which blocks exist, and every attribute     | The [Reference](reference.md)                                                                                       |
| What a service logs, in a service that runs | [`examples/logging`](../examples/logging)                                                                           |
| A larger script with every feature          | [`examples/extended/index.tess`](../examples/extended/index.tess) (it validates, but uses parts that don't run yet) |
| How Tessere is built, and how to extend it  | [Internals](internals.md)                                                                                           |
| The whole design                            | [`SPEC.md`](../SPEC.md)                                                                                             |
