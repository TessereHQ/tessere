# Tessere User Guide

This guide is for people who write Tessere scripts and run the services they describe. It explains what Tessere is, how to run a service, and how each part of a script works. For a hands-on start, follow the [tutorial](tutorial.md) first. For every block, attribute and command in detail, see the [Reference](reference.md).

> Tessere is in early development. This guide describes what works today in the Standard Distribution, and marks what is planned as **Not available yet**.

## Contents

- [What Tessere is](#what-tessere-is)
- [Installing Tessere](#installing-tessere)
- [Running a service](#running-a-service)
- [Writing scripts](#writing-scripts)
- [Configuration](#configuration)
- [Expressions](#expressions)
- [Receiving requests](#receiving-requests)
- [Workflows](#workflows)
- [Calling other systems](#calling-other-systems)
- [Logging](#logging)
- [Running in production](#running-in-production)
- [Testing and debugging](#testing-and-debugging)
- [Troubleshooting](#troubleshooting)
- [Where to go next](#where-to-go-next)

## What Tessere is

Tessere is a runtime for microservices. You describe a service in a script: which requests it listens for, which workflow each request starts, which other systems the workflow calls, and how its result becomes a response. Tessere checks the script and runs it. You don't write application code: the building blocks are components, which software engineers build and your distribution offers.

### How a request flows

1. A **listener** receives the request, such as an HTTP request on a port.
2. One of the listener's **routes** matches it, for example by method and path.
3. The route's **handler** picks a **workflow** and builds the workflow's **parameters** from the request.
4. The workflow runs its **steps** in order. A step computes a value, calls another system through a **connector**, ends the workflow early, or writes a log record. The values of the steps are kept in the workflow's **state**, so later steps can use them.
5. The workflow's **result** goes back to the route, whose first matching **responder** turns it into the response.

A workflow knows nothing about HTTP: it takes parameters and returns a result, so another kind of listener could start the same workflow.

### Scripts and blocks

A script is a text file, by convention `index.tess`, made of nested **blocks**:

```hcl
Project {
  title = "Hello"

  Listeners [
    HttpListener(api) { ... }
  ]

  Workflows [
    Workflow(greet) { ... }
  ]
}
```

Each block has a **type**, such as `HttpListener`, which a component provides. The component also declares what the type accepts: its attributes, the blocks it can hold, and where expressions may appear. That is how `tessere validate` can check a whole script before anything runs.

### Distributions

The types a script can use come from its **distribution**: Tessere packaged with a chosen set of components. The **Standard Distribution**, the npm package `@tessere/runtime`, provides the `tessere` command and these blocks:

| Package                         | Blocks                                                                  |
| ------------------------------- | ----------------------------------------------------------------------- |
| `@tessere/project`              | `Project`, `Handler`                                                    |
| `@tessere/config`               | `Config`                                                                |
| `@tessere/listener-http`        | `HttpListener`, `Route`, `HttpResponder`                                |
| `@tessere/validator-jsonschema` | `JsonSchemaValidator`                                                   |
| `@tessere/workflow`             | `Workflow`, `Field`, `DataStep`, `HaltStep`, `ConnectorStep`, `LogStep` |
| `@tessere/connector-http`       | `HttpConnector`                                                         |
| `@tessere/logger`               | `Logger`                                                                |
| `@tessere/sink-console`         | `ConsoleSink`                                                           |

An organization that needs other components, such as a connector to its own systems, builds a distribution of its own ([Internals](internals.md#building-a-distribution)). Scripts are written the same way for every distribution, but a script can only use the blocks its distribution offers.

## Installing Tessere

Tessere needs Node.js 24 or later. Install the Standard Distribution globally:

```bash
npm install -g @tessere/runtime
```

Running `tessere` without arguments lists its commands. To work from a checkout of the Tessere repository instead, follow [Set up](tutorial.md#1-set-up) in the tutorial.

> **Not available yet.** A Docker image of the runtime, to run `tessere` without installing Node.js and to build service images from, is planned.

## Running a service

Two commands do the work:

```bash
tessere validate --script index.tess    # check a script
tessere run --script index.tess         # check it, then start the service
```

`--script`, or `-s`, names the script's main file.

- **`tessere validate`** reads the script and every file it imports, and checks them against the distribution's components. It prints each problem with its file, line and column, and exits with 1 if any is an error, so you can run it in CI. Warnings are printed, but don't fail the check.
- **`tessere run`** validates first, and doesn't start a script with errors. Then it reads the configuration, creates the blocks and starts the listeners. The service runs until it receives Ctrl+C (`SIGINT`) or `SIGTERM`. Then its listeners stop accepting requests, requests in progress get time to finish, 10 seconds (`drainTimeout = 10000`) by default, and the logs are flushed.

Two options work with every command: `--quiet` (`-q`) shows only errors, and `--nocolor` (`-c`) turns colors off.

### Environment variables

A script reads environment variables in its `Config` block ([Configuration](#configuration)). For local development, you can put them in a file named `.env` in the folder you run `tessere` from:

```
PORT=8081
GREETING=Hi
```

Variables that are already set in the environment take precedence over `.env`. Keep `.env` out of version control, since it often holds secrets.

The distribution reads some variables of its own. The Standard Distribution reads `LOG_LEVEL`, the level of its system log ([Logging](#logging)).

## Writing scripts

### Blocks

A block has a type, an id in parentheses if its type takes one, and a body in braces:

```hcl
Workflow(greet) {
  description = "Greets someone by name."

  Params [
    Field(name) {
      type = "string"
    }
  ]

  Steps [
    DataStep(message) {
      source = {{ `Hello, ${params.name}!` }}
    }
  ]
}
```

Inside a block, each entry goes on a line of its own:

- `name = value` sets an **attribute**. Attribute names start with a lower-case letter or `_`.
- A capitalized name with braces is a **child block**, such as `Config { ... }` or `Handler { ... }`.
- A capitalized name with brackets is a **collection** of blocks, such as `Routes [ ... ]` or `Steps [ ... ]`.

The block's type decides whether it takes an id, which attributes it accepts, which of them are required, and which blocks each collection accepts. The [Reference](reference.md#blocks) lists them for every block, and `tessere validate` names what a block accepts when you get one wrong:

```
index.tess:42:15: error DSL_UNKNOWN_ATTRIBUTE: HttpResponder has no 'statuscode'. Available: condition, statusCode, headers, body
```

The root block of every script is a `Project`.

### Ids

An id names a block, such as `greet` in `Workflow(greet)`. It starts with a letter or `_`, followed by letters, digits, `_` or `-`. Ids must be unique within a collection.

Expressions read a step's value by its id, as `state.<id>`, so use `_` rather than `-` in step ids: `state.order_total` works, while `state.order-total` would be read as a subtraction.

### Values

| Value       | Examples                                     |
| ----------- | -------------------------------------------- |
| String      | `"text"`, `'text'`                           |
| Number      | `8080`, `-1.5`, `1e3`, `0x1F`                |
| Boolean     | `true`, `false`                              |
| Null        | `null`                                       |
| List        | `["a", "b"]`                                 |
| Object      | `{ key = value }`, one pair per line         |
| Reference   | `@greet`                                     |
| Placeholder | `%env(PORT, "8080")%`, `%secret(API_TOKEN)%` |
| Expression  | `{{ params.name }}`                          |
| Template    | `"Bearer {{ config.api_token }}"`            |

Items in a list are separated by commas, without a comma after the last. An object is written like a block's body, with one `key = value` per line:

```hcl
body = {
  message = {{ result.message }}
  tags = ["new", "priority"]
}
```

A key can contain `-`, as in `Content-Type`. Quote a key that holds anything else, such as `"@timestamp"` or `"application/json"`.

### Comments

`// ...` comments out the rest of a line, and `/* ... */` any text, across lines.

### References

`@id` refers to a block in one of the project's collections. In a handler, `workflow = @greet` refers to `Workflow(greet)`. In a step, `connector = @billing` refers to `HttpConnector(billing)`. The attribute decides what a reference must point to: a handler's `workflow` must refer to a workflow. A reference gives the block itself, not a copy.

### Splitting a script into files

A collection can import blocks from another file:

```hcl
Responders [
  HttpResponder(ok) {
    body = {{ result }}
  }
  import "./server-error.responder.tess"
]
```

The imported file's blocks are inserted at that position and checked as if they were written there. Each import inserts its own copy, so several routes can share a responder. An import path is relative to the file that imports it. An imported file holds one or more blocks, and may import other files, but not in a cycle.

### What validation checks

Before anything runs, `tessere validate` checks:

- that every block's type exists in the distribution, and is accepted where it is written;
- every attribute, child block and collection: that it is declared, that the required ones are there, and that values have the right type;
- ids: that they are given where required, unique where they must be, and that references point to a block of the right kind;
- that expressions, placeholders and references appear only where they are allowed, and that expressions read only names in scope there;
- that every key of `config` an expression reads is defined;
- what is inside each expression, as its engine sees it.

Some problems can only show when the service starts, such as an environment variable that isn't set, or a value from one that doesn't fit ([Troubleshooting](#troubleshooting)).

## Configuration

The project's `Config` block holds the values a service depends on, such as ports, addresses and tokens. It is the only block that can read environment variables and secrets. Every other block reads `config`, so the values a service depends on are in one place:

```hcl
Config {
  port = %env(PORT, "8080")%
  api_url = %env(API_URL)%
  api_token = %secret(API_TOKEN)%
  region = "eu-west-1"
  auth = "Bearer {{ config.api_token }}"
}
```

- **`%env(NAME)%`** reads the environment variable `NAME` when the service starts. If it isn't set, the service doesn't start, and the error names the variable and where the script reads it. That is what you want for a value the service can't do without.
- **`%env(NAME, "default")%`** gives the default if the variable isn't set. A variable that is set but empty is a value, not a missing one. The default is a string, as environment variables are.
- **`%secret(NAME)%`** reads a secret. For now it reads an environment variable too. It can't have a default, which would put the secret in the script.
- A key can also hold plain data, or an expression or template that reads the keys above it.

The keys are evaluated once, from top to bottom, when the service starts, so a key can only read the keys above it. Elsewhere, an expression can read any key as `config.<key>`. Reading a key that `Config` doesn't define is an error when you validate.

Some blocks have a `Config` child of their own, such as `HttpListener` and `HttpConnector`. It holds that block's settings, and can't read the environment: read the project's config there instead.

```hcl
HttpListener(api) {
  Config {
    port = {{ Number(config.port) }}
  }
}
```

Environment variables are strings. Where a block expects a number or a boolean, a string written exactly as one, such as `"8080"` or `"true"`, is converted when the service starts. Anything else stops the start, with an error such as `Config.port must be an integer, not 'abc'`. To compute with a value, convert it yourself, as with `Number(config.port)` above.

> **Not available yet.** Secrets from other sources than environment variables, such as mounted files or a secrets manager, are planned.

## Expressions

An expression, written between `{{` and `}}`, computes a value:

```hcl
params = {
  name = {{ request.params.name }}
  shout = {{ request.query.shout === "true" }}
}
```

Expressions are JavaScript by default: one expression, whose result is the value, or several statements, whose `return` gives the value:

```hcl
source = {{
  const adults = params.people.filter((person) => person.age >= 18)
  return { count: adults.length, names: adults.map((person) => person.name) }
}}
```

### When expressions are evaluated

An expression can only appear where its block's type allows one, and the type says when it is evaluated:

- **When the service starts**: the project's `Config`, and settings such as a listener's port, a connector's address or a log level. Each is evaluated once, and can only read `config`.
- **For each request or step**: a handler's `params`, a responder's `condition` and `body`, a step's `source`, and so on. These are evaluated every time, with the names of their place in scope.

The [Reference](reference.md#blocks) says which attributes take an expression, and when it is evaluated.

### Names in scope

| Where                                                                   | Names                         |
| ----------------------------------------------------------------------- | ----------------------------- |
| The project's `Config`                                                  | `config`, with the keys above |
| Values evaluated when the service starts, such as a listener's `Config` | `config`                      |
| A route's `Handler`                                                     | `config`, `request`           |
| A route's `Responders`                                                  | `config`, `request`, `result` |
| A workflow's `Steps`                                                    | `config`, `params`, `state`   |

`request` is the incoming request ([The request](#the-request)), `result` is the workflow's result, `params` its parameters, and `state` the values of the steps that have run so far, by step id. An expression that uses any other name is an error when you validate. These names are read-only: an expression can't change them.

### What a JavaScript expression can use

Besides the names in scope, an expression can use `Math`, `JSON`, `Number`, `String`, `Boolean`, `parseInt`, `parseFloat`, and `Object` and `Array` with their data helpers, such as `Object.keys`. It also has `util`:

| Helper                                      | What it does                                                    |
| ------------------------------------------- | --------------------------------------------------------------- |
| `util.lodash`                               | [lodash](https://lodash.com), such as `util.lodash.groupBy`     |
| `util.jsonpath(data, path)`                 | A JSONPath query, which returns a list of matches               |
| `util.date(value)`                          | A [Day.js](https://day.js.org) date in UTC                      |
| `util.base64.encode(text)`, `.decode(text)` | Base64 for strings                                              |
| `util.uuid()`                               | A random UUID, only in values evaluated when the service starts |

An expression can't use `function`, `class`, `new`, `this`, `async`, `import` or `delete`, loops other than `for...of` and `for...in`, or names that aren't in scope, such as `process`. It can only assign to its own local variables. An expression evaluated for each request or step must give the same result for the same input, which is why it can't use `util.uuid()`. The [Reference](reference.md#javascript) has the details.

### Templates

A string with expressions inside it is a template, and always gives a string:

```hcl
Authorization = "Bearer {{ config.api_token }}"
```

Inside a template, use the other kind of quote from the string's own: `"Hello, {{ params.name ?? 'stranger' }}!"`. To write `{{` itself in a string, write `\{{`.

### Mustache

For documents such as HTML or XML, choose the Mustache engine by writing `(mus)` before the braces. A Mustache expression always gives a string:

```hcl
body = (mus){{
  <ul>
    {{#result.items}}<li>{{name}}</li>{{/result.items}}
  </ul>
}}
```

`{{name}}` escapes HTML, and `{{{name}}}` doesn't.

## Receiving requests

A listener receives requests and starts workflows. The Standard Distribution has one listener, `HttpListener`, for HTTP:

```hcl
Listeners [
  HttpListener(api) {
    Config {
      port = {{ Number(config.port) }}
    }

    Routes [
      Route(get-customer) {
        method = "GET"
        path = "/customers/{customerId}"

        Handler {
          workflow = @get-customer
          params = {
            customerId = {{ request.params.customerId }}
          }
        }

        Responders [
          HttpResponder(found) {
            condition = {{ result.found }}
            body = {{ result.customer }}
          }
          HttpResponder(not-found) {
            statusCode = 404
            body = {
              message = "No such customer"
            }
          }
        ]
      }
    ]
  }
]
```

The listener's `Config` sets its `port`, and optionally its `host`, by default `0.0.0.0`, and its `drainTimeout`: how many milliseconds requests in progress get to finish when the service stops, by default 10000 (10 seconds).

### Routes

A route matches a `method`, `GET`, `POST`, `PUT`, `PATCH` or `DELETE`, and a `path`. Write path parameters in braces, as in `/customers/{customerId}` or `/files/{name}.{ext}`. The rest of the path is matched as written.

### The request

The route's `Handler` and `Responders` read the incoming request as `request`:

| `request.` | What it holds                                                                 |
| ---------- | ----------------------------------------------------------------------------- |
| `method`   | The method, such as `"POST"`                                                  |
| `path`     | The path that was requested, without the query string                         |
| `params`   | The path parameters, such as `request.params.customerId`                      |
| `query`    | The query string, such as `request.query.page` for `?page=2`                  |
| `headers`  | The headers, with lower-case names, such as `request.headers["content-type"]` |
| `body`     | The body: parsed JSON, plain text, or `null` when there is none               |

### The handler

The `Handler` names the workflow to start, with `workflow = @id`, and builds its parameters with `params`. Each key of `params` must be one of the workflow's parameters, and every parameter that is required and has no default must be given: `tessere validate` checks both. `params` can also be one expression for the whole object, such as `params = {{ request.body }}`, which validation can't check in the same way.

If `params` can't be evaluated, for example because it reads a field of a body that isn't there, or the workflow rejects the parameters, the listener answers 400.

### Responders

When the workflow has finished, the route tries its `Responders` from top to bottom, and the first one whose `condition` holds sends the response. A responder without a `condition` always matches, so put one last as a fallback. Responders read `config`, `request` and `result`.

A responder sets the response's `statusCode`, 200 by default, its `headers`, and its `body`. A body that is an object or a list is sent as JSON, and a string as plain text.

A responder can live in a file of its own, and be imported into each route that needs it.

### Responses the listener sends itself

The listener answers on its own in these cases, with a body such as `{ "message": "Not Found" }`. The details go to the log, never to the caller:

| Status | When                                                                                                                             |
| ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 404    | No route matches the request                                                                                                     |
| 400    | The body isn't valid JSON, a validator rejects the request, or the handler can't build valid parameters for the workflow from it |
| 500    | The workflow fails, a responder fails, or no responder matches                                                                   |

### Validators

A route can list `Validators`, which check a request before its workflow starts, such as a `JsonSchemaValidator` with a JSON Schema for the body.

> **Not available yet.** Validators are called, but `JsonSchemaValidator` accepts every request. Until it works, check what a workflow needs with its `Params`.

> **Not available yet.** Listeners for other protocols, such as gRPC, GraphQL, Kafka and OpenAPI, are planned. Their packages exist, but don't work yet.

## Workflows

A workflow takes parameters, runs its steps in order and returns a result:

```hcl
Workflow(place-order) {
  description = "Accepts an order if there is enough stock."

  Params [
    Field(item) {
      type = "string"
    }
    Field(quantity) {
      type = "integer"
      required = false
      default = 1
    }
  ]

  Result [
    Field(accepted) {
      type = "boolean"
    }
  ]

  Steps [
    ...
  ]
}
```

### Parameters and result

`Params` declares the parameters, and `Result` the fields of the result, each as a `Field` with a `type`: `string`, `number`, `integer`, `boolean`, `object`, `array` or `email`. A field is required unless it says `required = false`, and `default` gives a value for one that isn't given.

The workflow checks its parameters before it runs any step: a missing one, one of the wrong type, or one it doesn't declare is rejected, and the HTTP listener answers 400. When the workflow ends, it checks its result in the same way. A result that doesn't match is a mistake in the script, so the listener answers 500.

### Steps and state

The steps run one after another. Each step that produces a value stores it in the state under the step's id, so the steps after it read it as `state.<id>`. The workflow's result is the value of the last step that produced one.

> This rule for the result is provisional: how a workflow builds its result is still to be specified.

| Step            | What it does                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `DataStep`      | Computes a value with its `source`                                                                                     |
| `HaltStep`      | Ends the workflow when its `condition` holds, with what its `handler` gives as the result. Otherwise it stores `false` |
| `ConnectorStep` | Calls another system through a connector, and stores the response ([Calling other systems](#calling-other-systems))    |
| `LogStep`       | Writes a record to the app log, and produces no value ([Logging](#logging))                                            |

```hcl
Steps [
  HaltStep(stranger) {
    condition = {{ params.name === "stranger" }}
    handler = {{ ({ message: "I don't talk to strangers", refused: true }) }}
  }
  DataStep(text) {
    source = {{ `${config.greeting}, ${params.name}!` }}
  }
  DataStep(reply) {
    source = {{ ({ message: state.text, refused: false }) }}
  }
]
```

Steps read `config`, `params` and `state`, and nothing about the request that started the workflow: whatever a workflow needs from the request, the handler passes as a parameter.

### When a step fails

If a step fails, for example because its expression throws or its connector can't reach the other system, the workflow stops and fails. The HTTP listener answers 500, and the app log records which step failed, and why.

> **Not available yet.** Branches, loops, handling errors within a workflow, calling one workflow from another, and durable workflows that survive a restart are planned.

## Calling other systems

A connector calls another system on a workflow's behalf. Connectors are declared once, in the project's `Connectors`, and used by any number of `ConnectorStep`s. The Standard Distribution has one, `HttpConnector`:

```hcl
Connectors [
  HttpConnector(warehouse) {
    Config {
      baseUrl = {{ config.warehouse_url }}
      headers = {
        Authorization = "Bearer {{ config.warehouse_token }}"
      }
    }
  }
]
```

`baseUrl` is the address every call starts from, and `headers` are sent with every call. `timeout`, which isn't shown, is how many milliseconds a call may take, 30 seconds by default, which you would write as `timeout = 30_000`: underscores can group the digits of any number. These settings are evaluated when the service starts.

A `ConnectorStep` names the connector, and gives the request in `options`:

```hcl
ConnectorStep(stock) {
  connector = @warehouse
  options = {
    method = "GET"
    path = "/stock/{{ params.item }}"
    query = {
      warehouse = "north"
    }
  }
}
```

The step stores the response under its id: `state.stock.status`, the status code, `state.stock.headers`, and `state.stock.data`, the body, which is parsed if it is JSON. A response with an error status, such as 404, doesn't fail the step, so check the status where it matters:

```hcl
HaltStep(unknown_item) {
  condition = {{ state.stock.status === 404 }}
  handler = {{ ({ accepted: false, message: "No such item" }) }}
}
```

A call that can't be completed, such as to an address that doesn't answer, fails the step, and so the workflow. To try such calls again, give the connector's `Config` a `retryCount`, how many times to try again, and a `retryDelay`, how many milliseconds to wait before each retry:

```hcl
Config {
  baseUrl = {{ config.warehouse_url }}
  retryCount = 2
  retryDelay = 500
}
```

Only calls whose method is safe to repeat are tried again: `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` and `DELETE`. A `POST` or a `PATCH` never is, since repeating one could, for example, place an order twice. A response, whatever its status, is never tried again.

To send a body, give `body` in `options`. An object or a list is sent as JSON, with the header `content-type: application/json`, unless the connector's or the step's `headers` give another content type. A form type, `application/x-www-form-urlencoded`, sends an object as a form. Any other type needs the body to be text, such as XML built with a template.

> **Not available yet.** Connectors for other systems, such as databases and message queues, are planned.

## Logging

A Tessere service writes two logs:

- The **system log** is about the service itself, such as a listener starting or a port in use. It is for the people who run the service, and the distribution sets it up.
- The **app log** is about what your application does, such as each request it answers or a step that failed. It is for you. The blocks of your script report it as **events**, such as `request.completed`, and the logger writes them as records.

As JSON, a record looks like this:

```json
{
  "timestamp": "2026-11-11T09:30:12.418Z",
  "level": "INFO",
  "stream": "app",
  "message": "The request was answered",
  "event": {
    "name": "request.completed",
    "type": "HttpListener",
    "data": { "route": "greet", "method": "GET", "path": "/greet/Ada", "statusCode": 200, "duration": 3.2 }
  },
  "component": "api",
  "session": { "id": "…" }
}
```

`stream` says which log a record belongs to. `component` is the block that reported it, `session.id` ties together the records of one request, and `workflow`, where it applies, names the workflow and the step that was running.

### Levels

Each record has a level: `trace`, `debug`, `info`, `warn`, `error` or `fatal`. A log is written from a minimum level up. In the Standard Distribution, `LOG_LEVEL` sets the system log's level, by default `info`. At `info`, the app log has one record for each request, and records of what went wrong. At `debug`, it also shows each workflow and each step, with what it produced.

The level of each event is fixed by the component that reports it: the Reference lists [every event](reference.md#events) and its level.

### One log by default

Until a script sets up its app log, both logs go to the same place, at the same level: in the Standard Distribution, to stdout, as JSON lines, from `LOG_LEVEL`. A plain `tessere run` shows the engine and the application together, with nothing to set up.

### The Logger block

To give the app log a level and a destination of its own, add a `Logger` block to the project:

```hcl
Logger {
  level = {{ config.app_log_level }}

  Sinks [
    ConsoleSink {
      output = "stderr"
      format = "pretty"
    }
  ]
}
```

`level` is the app log's level, and `Sinks` lists where its records go. A `ConsoleSink` writes them to stdout or stderr, as JSON lines or in a format for reading in a terminal. Leave out `level` to keep the system log's, or `Sinks` to keep its sinks. A script can't change the system log.

### More detail for one workflow or step

`logLevel` on a `Workflow` or a step sets the app log's level while it runs, for everything it does, including the calls its connectors make:

```hcl
ConnectorStep(stock) {
  logLevel = "debug"
  connector = @warehouse
  options = { ... }
}
```

The level replaces the app log's own while the step runs, so its records show whatever the app log's level is. If both the workflow and the step set one, the step's wins.

### Records of your own

A `LogStep` writes one record, with a level, a message and data that you choose. With a `condition`, it writes only when the condition holds:

```hcl
LogStep(order_refused) {
  condition = {{ params.quantity > state.stock }}
  level = "warn"
  message = "An order was refused: not enough stock"
  data = {
    item = {{ params.item }}
    wanted = {{ params.quantity }}
  }
}
```

Its record shows if its level is at or above the level that applies there. A log step produces no value: it leaves the state and the workflow's result as they were.

[examples/logging](../examples/logging) puts all of this together, and shows what each log contains.

> **Not available yet.** Layouts, which shape each record into the fields your organization's logging standard asks for, are planned. A `Logger` block that gives a `layout` doesn't start yet.

## Running in production

What works today:

- **Configuration** comes from environment variables, through the project's `Config`. Give every value that differs between environments a placeholder, and the ones the service can't do without no default.
- **Logs** go to stdout as JSON lines, as containers expect, unless the script's `Logger` sends the app log elsewhere.
- **Stopping**: on `SIGTERM`, the service stops accepting requests, lets those in progress finish within each listener's `drainTimeout`, and flushes its logs.

> **Not available yet.** A Docker image to build service images from, health and readiness endpoints, OpenTelemetry traces and metrics, and secrets managers are planned.

## Testing and debugging

What helps today:

- **`tessere validate`** in CI catches mistakes before a service is deployed.
- **`logLevel = "debug"`** on a workflow or a step shows each step and what it produced.
- **A `LogStep`** records a value or an outcome at the point you choose.
- **The `pretty` format** of the `ConsoleSink` makes the app log easy to read in a terminal.

> **Not available yet.** `tessere test`, which runs tests for a script with its connectors replaced by mocks, and a VS Code extension that stops a workflow at a breakpoint and shows its state, are planned.

## Troubleshooting

| What you see                                                                                             | What to do                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'gret'`                                        | Check the id. The message lists the ids that are available                                                                                 |
| `DSL_UNKNOWN_ATTRIBUTE: HttpResponder has no 'statuscode'`                                               | Check the name and its case. The message lists what the block accepts                                                                      |
| `DSL_UNKNOWN_NAME`                                                                                       | The expression reads a name that isn't in scope there, such as `request` in a step. Pass what a workflow needs as a parameter              |
| `DSL_UNKNOWN_CONFIG_KEY`                                                                                 | Define the key in `Config`. In `Config` itself, define it above the key that reads it                                                      |
| `The environment variable 'X', read at ..., is not set`                                                  | Set the variable, in the environment or in `.env`, or give the placeholder a default                                                       |
| `Config.port must be an integer, not 'abc'`                                                              | A value, often from an environment variable, doesn't fit what the block expects                                                            |
| `The HTTP listener 'api' cannot listen on 0.0.0.0:8080: ... address already in use`                      | Stop the other service on that port, or set another port                                                                                   |
| Requests get 400                                                                                         | The app log's `request.rejected` record says why, in its `reason` and `problems`, such as a parameter that is missing or of the wrong type |
| Requests get 500                                                                                         | The app log's `request.failed` record gives the `reason`: the workflow failed, no responder matched, or something failed unexpectedly      |
| A `call.failed` record with `The body of a request whose content-type is 'application/xml' must be text` | A connector step's body is an object, but its content type is for text. Build the text, such as with a template, or send JSON              |

The Reference lists [every diagnostic code](reference.md#diagnostics).

## Where to go next

- The [Reference](reference.md): every block, attribute, command and event.
- The examples: [hello](../examples/hello/index.tess), the smallest service; the [tutorial's script](index.tess); [logging](../examples/logging); and [extended](../examples/extended/index.tess), which shows every feature, including some that don't run yet.
- [Internals](internals.md), to build components and distributions.
- The [specification](../SPEC.md), for the whole design and what is planned.
