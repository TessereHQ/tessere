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
- [Running workflows on a schedule](#running-workflows-on-a-schedule)
- [Working with files](#working-with-files)
- [Workflows](#workflows)
- [Calling other systems](#calling-other-systems)
- [Agents](#agents)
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

| Package                   | Blocks                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@tessere/project`        | `Project`                                                                                                 |
| `@tessere/config`         | `Config`                                                                                                  |
| `@tessere/listener-http`  | `HttpListener`, `Route`, `Handler`, `Responder`, `HttpResponder`                                          |
| `@tessere/workflow`       | `Workflow`, `DataStep`, `HaltStep`, `DelayStep`, `ConnectorStep`, `LogStep`, `WorkflowStep`, `BundleStep` |
| `@tessere/connector-http` | `HttpConnector`                                                                                           |
| `@tessere/logger`         | `Logger`                                                                                                  |
| `@tessere/sink-console`   | `ConsoleSink`                                                                                             |

An organization that needs other components, such as a connector to its own systems, builds a distribution of its own ([Internals](internals.md#building-a-distribution)). Scripts are written the same way for every distribution, but a script can only use the blocks its distribution offers.

## Installing Tessere

Tessere needs Node.js 24 or later. Install the Standard Distribution globally:

```bash
npm install -g @tessere/runtime
```

Running `tessere` without arguments lists its commands. To work from a checkout of the Tessere repository instead, follow [Set up](tutorial.md#1-set-up) in the tutorial.

> **Not available yet.** A Docker image of the runtime, to run `tessere` without installing Node.js and to build service images from, is planned.

## Running a service

Three commands do the work:

```bash
tessere validate --script index.tess                 # check a script
tessere run --script index.tess                      # check it, then start the service
tessere bundle --script index.tess --target dist     # check it, then write it as one file
```

`--script`, or `-s`, names the script's main file. `--root`, or `-r`, names the [project root](#project-layout-and-bundling) when it isn't the directory of the main file.

- **`tessere validate`** reads the script and every file it imports, and checks them against the distribution's components. It prints each problem with its file, line and column, and exits with 1 if any is an error, so you can run it in CI. Warnings are printed, but don't fail the check.
- **`tessere run`** validates first, and doesn't start a script with errors. Then it reads the configuration, creates the blocks and starts the listeners. The service runs until it receives Ctrl+C (`SIGINT`) or `SIGTERM`. Then its listeners stop accepting requests, requests in progress get time to finish, 10 seconds (`drainTimeout = 10000`) by default, and the logs are flushed.
- **`tessere bundle`** validates first, and writes a script without errors to `--target`, or `-t`, as one file, with its imports and files included. You don't need it to run a script: it is for deploying one file. See [Project layout and bundling](#project-layout-and-bundling).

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

  Params {
    Properties [
      Property(name) {
        type = "string"
      }
    ]
  }

  Result {
    type = "string"
  }

  Steps [
    DataStep(message) {
      resolver = {{ `Hello, ${params.name}!` }}
    }
  ]
}
```

Inside a block, each entry goes on a line of its own:

- `name = value` sets an **attribute**. Attribute names start with a lower-case letter or `_`.
- A capitalized name with braces is a **child block**, such as `Config { ... }` or a handler's `Workflow(@greet) { ... }`.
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
  message = {{ workflow.message }}
  tags = ["new", "priority"]
}
```

A key can contain `-`, as in `Content-Type`. Quote a key that holds anything else, such as `"@timestamp"` or `"application/json"`.

### Comments

`// ...` comments out the rest of a line, and `/* ... */` any text, across lines.

### References

`@id` refers to a block in one of the project's collections. In a step, `connector = @billing` refers to `HttpConnector(billing)`. The attribute decides what a reference must point to: a step's `connector` must refer to a connector. A reference gives the block itself, not a copy.

A reference can also be a block's id. In a handler, `Workflow(@greet) { params = ... }` calls `Workflow(greet)` with those parameters. And a block written with a reference and no body is an **alias**, which stands for a block of the same type in a collection of a block around it: in a route's `Handlers`, `Handler(@check-token)` runs the listener's handler `check-token`, written once and used by several routes.

### Splitting a script into files

A collection can import blocks from another file:

```hcl
Responders [
  Responder(ok) {
    body = {{ workflow }}
  }
  import "./server-error.responder.tess"
]
```

The imported file's blocks are inserted at that position and checked as if they were written there. Each import inserts its own copy, so several handlers can share a responder. An import path is relative to the file that imports it. An imported file holds one or more blocks, and may import other files, but not in a cycle.

### Project layout and bundling

A script of many files is a project, and you can lay it out as you like. Its **project root** is the directory that holds every file it uses: by default the directory of the main file, or the one you give with `--root`. Every path, of an import or of a [file](#files), is relative to the file that holds it, and can use `..`, but can't leave the project root.

A project that keeps everything below its main file, as [examples/tea-shop](../examples/tea-shop) keeps its scripts and data in `src/`, needs no `--root`. This one keeps its data beside its scripts:

```
shop/
├── data/
│   └── shop.yaml
└── src/
    ├── index.tess             reads %yaml("../data/shop.yaml")%
    ├── listener/web-listener.tess
    └── workflow/checkout.tess
```

Its data is outside the directory of `src/index.tess`, so its commands name the project root:

```bash
cd shop
tessere validate --script src/index.tess --root .
tessere run --script src/index.tess --root .
```

`tessere run` runs these files as they are. To deploy the service as one file, bundle it:

```bash
tessere bundle --script src/index.tess --root . --target dist
tessere run --script dist/index.tess
```

`--target` is the file to write, or a directory, such as `dist`, to write it in under the name of the main file. The bundle has each import replaced by the text of the file, indented to its place, with its comments and a comment naming the file. Each file it reads is embedded, as a base64 data URL in place of its path, and is still read when the service starts. So the bundle reads no other files, needs no `--root`, and runs anywhere you copy it. It describes the same service, but a problem found in it points into it, so edit the sources and bundle again. `tessere bundle` writes nothing but the bundle, and won't write over one of the script's own files. The [Reference](reference.md#bundling-a-script) lists the rules.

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
- A key can also hold plain data, a [file](#files), or an expression or template that reads the keys above it.

The keys are evaluated once, from top to bottom, when the service starts, so a key can only read the keys above it. Elsewhere, an expression can read any key as `config.<key>`. Reading a key that `Config` doesn't define is an error when you validate.

Some blocks have a `Config` child of their own, such as `HttpListener` and `HttpConnector`. It holds that block's settings, and can't read the environment: read the project's config there instead.

### Files

A page to serve, an agent's long instructions or a table of rates is easier to write and review in a file of its own than in a string in the script. Three values read a file beside the script when the service starts:

- **`%file("path")%`** gives the text of the file.
- **`%json("path")%`** gives the data a JSON file holds.
- **`%yaml("path")%`** gives the data a YAML file holds.

Unlike the environment, files belong to the project, so you read one where it's used, anywhere you could write the value itself:

```hcl
Responder(page) {
  headers = { "content-type" = "text/html; charset=utf-8" }
  body = %file("chat.html")%
}

Agent(packaging-advisor) {
  instructions = %file("prompts/packaging-advisor.md")%
  ...
}
```

An expression can't read a file itself. When one needs the data, read the file into `Config`, and the expression reads it from there:

```hcl
Config {
  shipping_rates = %yaml("data/shipping-rates.yaml")%
}

resolver = {{
  const rate = config.shipping_rates[params.country]
  return { cost: rate.base + rate.perKg * params.weight, currency: "EUR" }
}}
```

The path is relative to the script that reads it, and can't leave the [project root](#project-layout-and-bundling). `tessere validate` reports a file that can't be read, or that isn't valid JSON or YAML. A file can't stand for a reference, or for a value that must be known when you validate, such as a log step's `level`. The [Reference](reference.md#files) lists these.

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
resolver = {{
  const adults = params.people.filter((person) => person.age >= 18)
  return { count: adults.length, names: adults.map((person) => person.name) }
}}
```

### When expressions are evaluated

An expression can only appear where its block's type allows one, and the type says when it is evaluated:

- **When the service starts**: the project's `Config`, and settings such as a listener's port, a connector's address or a log level. Each is evaluated once, and can only read `config`.
- **For each request or step**: a handler's `params`, a responder's `condition` and `body`, a `DataStep`'s `resolver`, and so on. These are evaluated every time, with the names of their place in scope.

The [Reference](reference.md#blocks) says which attributes take an expression, and when it is evaluated.

### Names in scope

| Where                                                                   | Names                                              |
| ----------------------------------------------------------------------- | -------------------------------------------------- |
| The project's `Config`                                                  | `config`, with the keys above                      |
| Values evaluated when the service starts, such as a listener's `Config` | `config`                                           |
| A listener's `Session`                                                  | `config`, `request`                                |
| A route's handlers, their workflow calls and responders                 | `config`, `request`, `session`, `workflow`, `vars` |
| A workflow's `Steps` and `Result`                                       | `config`, `params`, `state`                        |
| The `Logger`'s `layout`                                                 | `config`, `log`, `session`, `workflow`, `vars`     |

`request` is the incoming request ([The request](#the-request)), `session` its session, `workflow` the result of the last workflow a handler ran, `vars` what handlers stored, `params` a workflow's parameters, `state` the values of the steps that have run so far, by step id, and `log` the record a layout writes. An expression that uses any other name is an error when you validate. These names are read-only: an expression can't change them.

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
    {{#workflow.items}}<li>{{name}}</li>{{/workflow.items}}
  </ul>
}}
```

`{{name}}` escapes HTML, and `{{{name}}}` doesn't.

## Receiving requests

A listener receives requests and starts workflows. The Standard Distribution has listeners for HTTP, `HttpListener`, which this section is about; for MCP, `McpListener` ([Agents elsewhere](#agents-elsewhere)); for timetables, `ScheduleListener` ([Running workflows on a schedule](#running-workflows-on-a-schedule)); and for files, `FilesystemListener` ([Working with files](#working-with-files)):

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

        Handlers [
          Handler {
            Workflow(@get-customer) {
              params = {
                customerId = {{ request.params.customerId }}
              }
            }

            Responders [
              Responder(found) {
                condition = {{ workflow.found }}
                body = {{ workflow.customer }}
              }
              Responder(not-found) {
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
  }
]
```

The listener's `Config` sets its `port`, and optionally its `host`, by default `0.0.0.0`, and its `drainTimeout`: how many milliseconds requests in progress get to finish when the service stops, by default 10000 (10 seconds).

### Routes

A route matches a `method`, `GET`, `POST`, `PUT`, `PATCH` or `DELETE`, and a `path`. Write path parameters in braces, as in `/customers/{customerId}` or `/files/{name}.{ext}`. The rest of the path is matched as written.

### The request

Everything a route runs reads the incoming request as `request`:

| `request.` | What it holds                                                                 |
| ---------- | ----------------------------------------------------------------------------- |
| `method`   | The method, such as `"POST"`                                                  |
| `path`     | The path that was requested, without the query string                         |
| `params`   | The path parameters, such as `request.params.customerId`                      |
| `query`    | The query string, such as `request.query.page` for `?page=2`                  |
| `headers`  | The headers, with lower-case names, such as `request.headers["content-type"]` |
| `body`     | The body: parsed JSON, plain text, or `null` when there is none               |

It can also read `session`, the request's session ([Finding a request's records](#values-of-your-own-in-every-record)), `workflow`, the result of the last workflow a handler ran, `agent`, the result of the last [agent](#agents) it ran, and `vars`, what handlers stored.

### Handlers

A route's `Handlers` run in order. A handler calls a workflow, with `Workflow(@id)`, and builds its parameters with `params`. Each key of `params` must be one of the workflow's parameters, and every one that is required and has no default must be given: `tessere validate` checks both. `params` can also be one expression, such as `params = {{ request.body }}`, or a single value for a workflow whose parameters aren't an object, which validation can't check in the same way.

If `params` can't be evaluated, for example because it reads a field of a body that isn't there, or the workflow rejects the parameters, the listener answers 400, and if the workflow fails, 500. Otherwise the workflow's result is `workflow`, and the handler tries its responders. If none of them matches, the next handler runs, so a first handler can check a request, such as its token, and answer only when the check fails:

```hcl
HttpListener(api) {
  // Written once, with an id, and run where a route refers to it.
  Handlers [
    Handler(check-token) {
      Workflow(@check-token) {
        params = {
          token = {{ request.headers.authorization }}
        }
      }
      // What the handlers after this one need, kept in vars.
      store = {
        customerId = {{ workflow.customerId }}
      }
      Responders [
        Responder {
          condition = {{ !workflow.valid }}
          statusCode = 401
        }
      ]
    }
  ]

  Routes [
    Route(get-orders) {
      method = "GET"
      path = "/orders"
      Handlers [
        Handler(@check-token)
        Handler {
          Workflow(@list-orders) {
            params = {
              customerId = {{ vars.customerId }}
            }
          }
          Responders [
            Responder {
              body = {{ workflow }}
            }
          ]
        }
      ]
    }
  ]
  // ...
}
```

When no handler answers, the listener answers 500.

A handler can also call nothing, and only respond, as for a health check, a redirect or a page:

```hcl
Route(health) {
  method = "GET"
  path = "/health"
  Handlers [
    Handler {
      Responders [
        Responder {
          body = { status = "ok" }
        }
      ]
    }
  ]
}
```

### Responders

A handler tries its `Responders` from top to bottom, and the first one whose `condition` holds sends the response. A responder without a `condition` always matches, so put one last as a fallback.

A responder sets the response's `statusCode`, 200 by default, its `headers`, and its `body`. A body that is an object or a list is sent as JSON, and a string as plain text.

A responder can live in a file of its own, and be imported into each handler that needs it, or be written once in the listener's `Responders`, with an id, and reused in a handler as `Responder(@id)`.

### Responses the listener sends itself

The listener answers on its own in these cases, with a body such as `{ "message": "Not Found" }`. The details go to the log, never to the caller:

| Status | When                                                                                         |
| ------ | -------------------------------------------------------------------------------------------- |
| 404    | No route matches the request                                                                 |
| 405    | A route matches the path, with another method. The `Allow` header lists the methods it takes |
| 400    | The body isn't valid JSON, or a handler can't build valid parameters for its workflow        |
| 500    | A workflow or a `store` fails, a responder fails, or no handler answers                      |

To answer with your own response instead, give the listener a responder with the response's id: `bad-request`, `not-found`, `method-not-allowed`, `payload-too-large`, `unsupported-media-type` or `internal-server-error`. Without a `statusCode` of its own, it keeps the status:

```hcl
HttpListener(api) {
  Responders [
    Responder(not-found) {
      body = {
        message = "There is nothing at this address"
      }
    }
  ]
  // ...
}
```

> **Not available yet.** Listeners for other protocols, such as gRPC, GraphQL, Kafka and OpenAPI, are planned. Their packages exist, but don't work yet.

## Running workflows on a schedule

A `ScheduleListener` starts workflows when it's time, rather than when a request arrives: a report every night, or a sync every 15 minutes. Think of it as your service's crontab. Each `Schedule` is one line of it: a cron expression that says when it is due, and the workflow or agent to run then.

```hcl
Listeners [
  ScheduleListener(jobs) {
    Config {
      timezone = "Europe/Amsterdam"
    }

    Schedules [
      Schedule(daily-report) {
        description = "Yesterday's sales, every weekday at 7"
        cron = "0 7 * * MON-FRI"

        Workflow(@send-sales-report) {
          params = {
            day = {{ util.date(schedule.date).subtract(1, 'day').format('YYYY-MM-DD') }}
          }
        }
      }

      Schedule(weekly-digest) {
        cron = "0 9 * * MON"
        Agent(@digest-writer) {
          params = { week = {{ schedule.date }} }
        }
      }
    ]
  }
]
```

A schedule runs exactly one workflow or agent, written as in a handler, with `params` checked against its `Params`. A job of several steps is a workflow, which can run other workflows with `WorkflowStep`s. To try one, run [examples/hello-schedule](../examples/hello-schedule/index.tess) with `HEARTBEAT="* * * * * *"`, and watch its heartbeat every second.

> The schedule listener is a draft, described in [the proposal](proposals/schedule-listener.md).

### Cron expressions

`cron` has five fields: minute, hour, day of month, month and day of week. Six fields put seconds first.

| Expression        | Due                                                              |
| ----------------- | ---------------------------------------------------------------- |
| `0 7 * * MON-FRI` | At 07:00, Monday to Friday                                       |
| `*/15 * * * *`    | Every 15 minutes                                                 |
| `0 9,17 * * *`    | At 09:00 and 17:00                                               |
| `0 0 L * *`       | At midnight on the last day of each month                        |
| `0 9 * * 1#1`     | At 09:00 on the first Monday of each month                       |
| `*/10 * * * * *`  | Every 10 seconds                                                 |
| `@daily`          | At midnight; also `@hourly`, `@weekly`, `@monthly` and `@yearly` |

When you give both a day of month and a day of week, either one makes the day due, as in every cron: `0 9 1 * MON` is due on the 1st, and on every Monday. The [Reference](reference.md#schedule) lists every field and value.

`cron`, `timezone` and `enabled` are evaluated when the service starts, so they can come from the config, such as `cron = {{ config.report_cron }}` with `report_cron = %env(REPORT_CRON, "0 7 * * *")%`. A mistake in an expression or a time zone stops `tessere run` with an error that names the schedule and its line. `tessere validate` doesn't catch these yet.

### The time a run is about

Each time a schedule is due, the listener runs it in an execution of its own, as it would a request, with `schedule`: its `id`, `cron` and `timezone`; `time`, when the run was due, in UTC; and `date`, the day it was due in the schedule's time zone. The listener's `Session` reads it too, such as `Session { job = {{ schedule.id }} }`.

A workflow can't read the clock, so give it the time it is about as a parameter. `schedule.time` and `schedule.date` are when the run was due, not when it happened to start, so a run gives the same result when it is repeated, and you can run a workflow again for a day that went wrong by calling it with that day. For the day, use `schedule.date` rather than formatting `schedule.time`: `util.date` works in UTC, in which 00:30 in Amsterdam is still the day before.

### Time zones

A schedule's times are wall-clock times in its `timezone`, or the listener's `Config.timezone`, or else UTC. Name a zone as the IANA database does, such as `Europe/Amsterdam` or `America/New_York`.

On the days the clocks change, a fixed time, such as `30 2 * * *` or `0 9,17 * * *`, still runs once: at the first time after the gap when the clocks skip it, and the first time when they repeat it. An interval, such as `*/15 * * * *`, doesn't run the times the clocks skip, and runs those they repeat twice. UTC has no daylight saving time, so use it for intervals that must not skip or repeat.

### When a run is late, or still going

A run never starts before its time. A run that starts late, such as after the host was suspended, runs once, and the times missed meanwhile aren't run, nor those while the service was stopped.

When a schedule is due while its last run is still going, it skips that time, and writes `run.skipped` to the log. With `overlap = "allow"`, the runs go side by side instead.

When the service stops, the listener lets the runs in flight finish for up to `Config.drainTimeout` milliseconds, 10000 by default.

### How runs end

Nobody waits for a scheduled run, so there is no responder: each run's outcome is written to the app log, as `run.completed`, `run.rejected`, `run.failed` or `run.skipped` ([ScheduleListener events](reference.md#schedulelistener-events)). A run that is rejected is an error, since its parameters come from your script: check its `problems`. Point your alerting at `run.failed` and `run.rejected`.

### Running more than one instance

Every instance of a service runs every schedule, so three replicas send a nightly report three times. Run a service with schedules on one instance, or turn its schedules off on the others with `enabled`:

```hcl
Config {
  run_schedules = %env(RUN_SCHEDULES, "true")%
}

ScheduleListener(jobs) {
  enabled = {{ config.run_schedules }}
  // ...
}
```

A single schedule can be turned off the same way, such as `enabled = {{ config.env == "PROD" }}`.

## Working with files

Two components work with files: a `FilesystemListener` runs a workflow when a file is created, changed or deleted, and a `FilesystemConnector` reads and writes files for workflows. Each works in a root, a directory you choose anywhere on the host, such as a mounted volume or `/tmp`. It needn't have anything to do with your project's directory. Nothing they do can leave it.

```hcl
Config {
  orders_dir = %env(ORDERS_DIR, "/var/spool/orders")%
}

Connectors [
  FilesystemConnector(files) {
    Config {
      root = {{ config.orders_dir }}
    }
  }
]

Listeners [
  FilesystemListener(orders) {
    Config {
      root = {{ config.orders_dir }}
    }

    Watchers [
      Watcher(new-orders) {
        paths = ["inbox/*.json"]
        on = ["created"]
        existing = true

        Workflow(@import-order) {
          params = {
            path = {{ file.path }}
            name = {{ file.name }}
          }
        }
      }
    ]
  }
]
```

To try them, run [examples/hello-files](../examples/hello-files/index.tess), drop its sample order into `/tmp/tessere-hello-files/inbox/`, and read the receipt it writes.

> The filesystem listener and connector are drafts, described in [the proposal](proposals/filesystem.md).

### Reacting to files

Each `Watcher` is one kind of file the listener reacts to. Its `paths` are patterns relative to the root:

| Pattern              | Matches                                                |
| -------------------- | ------------------------------------------------------ |
| `config/prices.yaml` | That one file                                          |
| `inbox/*.json`       | The JSON files directly in `inbox/`                    |
| `inbox/**/*.csv`     | The CSV files in `inbox/` and every directory below it |
| `inbox/*.{json,csv}` | Either                                                 |
| `**`                 | Any file under the root                                |

`ignore` lists patterns to leave out, and `on` the kinds of change the watcher takes: `created`, `changed` and `deleted`, the first two by default. The first watcher, in order, that matches a change handles it, and runs its one workflow or agent, with `params` checked against its `Params`. A name that starts with a dot, as temporary files' do, is matched only by a pattern that names the dot.

A run reads the change as `file`: its `path` relative to the root, `name`, `dir`, `ext`, `event`, the `watcher` that handles it, and, unless it was deleted, its `size` and when it was `modified`; and `time`, when the listener saw it. The listener's `Session` reads it too, such as `Session { file = {{ file.path }} }`. The listener doesn't read the file: your workflow reads it, if it needs to, with a connector whose root is the same, which takes `file.path` as it is.

- **A file still being written**, such as a large upload, isn't handled until its size has stayed the same for `Config.settle` milliseconds, 2000 by default. A file that a program writes under another name and then renames into place, as the connector does, is complete as soon as it appears: when every program that writes to the directory does that, `settle = 0` handles files at once.
- **The changes to one file** are handled one after another, and a waiting `changed` absorbs the next. At most `Config.concurrency` runs, 4 by default, happen at once.
- **A move** is `deleted` at the old path and `created` at the new one.
- **Links** aren't followed: nothing outside the root is seen.
- **Changes made while the service is stopped** aren't seen. With `existing = true`, the files there when the service starts are `created`. A workflow that moves each file out of the inbox once it has handled it, such as to `done/`, then makes an inbox that survives restarts.
- **Don't write where you watch.** A workflow that writes into the paths of its own watcher starts itself again. Watch `inbox/`, and write to `outbox/`.
- **Shares** mounted over NFS or SMB, and directories that Docker Desktop shares from your machine, often send no notifications of changes. Set `Config.poll = 1000` to look at the files every second instead.

As for a schedule, nobody waits for the run, so each change ends with an event in the app log: `run.completed`, `run.rejected` or `run.failed` ([FilesystemListener events](reference.md#filesystemlistener-events)).

### Reading and writing files

A `ConnectorStep`'s `options` name the `operation`, and give its arguments, with paths relative to the root:

```hcl
ConnectorStep(order) {
  connector = @files
  options = {
    operation = "read"
    path = {{ params.path }}
    format = "json"
  }
}

ConnectorStep(receipt) {
  connector = @files
  options = {
    operation = "write"
    path = {{ `outbox/${params.name}` }}
    content = {{ ({ order: state.order.content.id }) }}
  }
}

ConnectorStep(archive) {
  connector = @files
  options = {
    operation = "move"
    from = {{ params.path }}
    to = {{ `done/${params.name}` }}
  }
}
```

The operations are `read`, `write`, `list`, `stat`, `move`, `copy`, `delete` and `mkdir`. A read gives the file's `content` as text, as the data its JSON holds with `format = "json"`, or as Base64 with `format = "base64"`. A write writes a string as text, and anything else as JSON. It replaces the file, unless `mode = "create"`, which fails if the file exists, or `mode = "append"`. It also creates the directories the file needs. Writes, copies and moves are atomic: a reader, such as a listener, sees the whole file or none of it.

A step that fails ends the workflow, and a workflow can't catch it. So asking about a file answers rather than fails: `stat` gives `exists: false` for a file that isn't there, and `delete` `deleted: false`. Ask first, and put a condition on the steps that need the file:

```hcl
ConnectorStep(existing) {
  connector = @files
  options = {
    operation = "stat"
    path = {{ `outbox/${params.name}` }}
  }
}

ConnectorStep(receipt) {
  condition = {{ state.existing.exists }}
  connector = @files
  options = {
    operation = "read"
    path = {{ `outbox/${params.name}` }}
    format = "json"
  }
}
```

The [Reference](reference.md#filesystemconnector) lists every operation, argument and error code.

### The root and its sandbox

A path is relative to the root, and can never leave it. An absolute path, such as `/etc/passwd`, a path with `..`, and a path that leads out of the root through a link all fail the step with `FS_OUTSIDE_ROOT`. The app log records them as `call.refused`, at `warn`. So a name that comes from a request, a file or a model is safe to put in a path. Check it in the workflow's `Params` too, such as with a `pattern`, so that a mistake is answered with 400 rather than 500.

The root must exist when the service starts, so that a mistake in a mounted path stops the service, rather than files written inside the container. `createRoot = true` creates it instead, for a directory the service owns, such as one under `/tmp`. `readOnly = true` makes a connector that can only read, list and inspect.

The sandbox protects against paths, not against your script, which chooses the root, nor against another program that can change the directories inside the root while the service works in it. Give such programs no write access to the root.

### Running more than one instance

Every instance of a service that watches a shared directory sees every change, so each file is handled once by each instance. Watch on one instance, and turn the listener off on the others with `enabled = {{ config.watch_files }}`, as for schedules.

## Workflows

A workflow takes parameters, runs its steps in order and returns a result:

```hcl
Workflow(place-order) {
  description = "Accepts an order if there is enough stock."

  Params {
    Properties [
      Property(item) {
        type = "string"
        required = true
      }
      Property(quantity) {
        type = "integer"
        minimum = 1
        default = 1
      }
    ]
  }

  Result {
    Properties [
      Property(accepted) {
        type = "boolean"
      }
    ]
  }

  Steps [
    ...
  ]
}
```

### Parameters and result

`Params` declares the parameters, and `Result` the result, each as a schema: usually an object, with a `Property` block for each parameter or field in its `Properties`. A property may be left out unless it says `required = true`, and `default` gives a value for when it is. An object takes only the properties it declares. The parameters can also be one value, such as a string, with `type = "string"`. A workflow without `Params` takes no parameters. Every workflow has a `Result`, so that whoever calls it knows what it gets; a workflow whose result shouldn't be checked says so with `type = "any"`.

Each keyword implies its type, so `type` is needed only where nothing else says it: `Properties` makes an object, `Items` a list, `minLength` or `format = "email"` a string. A keyword the language doesn't have, or one of another type, such as `maxLength` on a number, is reported when you validate. The [Reference](reference.md#schemas) lists every type, keyword and format.

The workflow checks its parameters before it runs any step, and applies their defaults: parameters that don't match are rejected, and the HTTP listener answers 400. When the workflow ends, it checks its result in the same way. A result that doesn't match is a mistake in the script, so the listener answers 500.

For what a schema can't say, such as a quantity that must be a multiple of 24, or a date that must come after another, `Params` can give `Rules`. Each has a `condition`, which reads `params`, and the `error` to report when it doesn't hold, whose attributes are yours:

```hcl
Params {
  Properties [
    ...
  ]
  Rules [
    Rule(whole-boxes) {
      path = "quantity"
      condition = {{ params.quantity % 24 === 0 }}
      error = {
        message = "quantity must be a multiple of 24"
      }
    }
  ]
}
```

`path` names the parameter the rule is about, and is reported with the rule's name and its error; `tessere validate` checks that it is a parameter. A rule that reads an optional parameter can say `when = "account"`, so that it runs only when `account` is given, and its condition needn't check for it.

A shape several workflows share, such as an address, can be written once in the project's `Schemas`, as `Schema(address) { ... }`, and used as `type = @address`. A property that holds a secret, such as a password or a token, says `sensitive = true`, and is left out of the log.

`Result` can also give a `resolver`, which builds the result from `params` and `state` once the steps have run, as in `resolver = {{ ({ accepted: state.stock >= params.quantity }) }}`. Without one, the result is the value of the last step that produced one; a skipped step doesn't count. A workflow can have a resolver and no steps at all.

### Steps and state

The steps run one after another. Each step that produces a value stores it in the state under the step's id, so the steps after it read it as `state.<id>`, and so does the `Result`'s `resolver`.

| Step            | What it does                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------- |
| `DataStep`      | Computes a value with its `resolver`                                                                                |
| `HaltStep`      | Ends the workflow, with what its `resolver` gives as the result. With a `condition`, only when it holds             |
| `DelayStep`     | Waits its `duration`, in milliseconds, and stores it                                                                |
| `ConnectorStep` | Calls another system through a connector, and stores the response ([Calling other systems](#calling-other-systems)) |
| `LogStep`       | Writes a record to the app log, and produces no value ([Logging](#logging))                                         |
| `WorkflowStep`  | Runs another workflow of the project with the `params` it maps, and stores its result                               |
| `BundleStep`    | Runs its `Steps` one after another or all at once, and stores what its `resolver` builds from theirs                |

```hcl
Steps [
  HaltStep(stranger) {
    condition = {{ params.name === "stranger" }}
    resolver = {{ ({ message: "I don't talk to strangers", refused: true }) }}
  }
  DataStep(text) {
    resolver = {{ `${config.greeting}, ${params.name}!` }}
  }
  DataStep(reply) {
    resolver = {{ ({ message: state.text, refused: false }) }}
  }
]
```

Steps read `config`, `params` and `state`, and nothing about the request that started the workflow: whatever a workflow needs from the request, the handler passes as a parameter.

Every step takes a `condition`, and runs only when it gives `true`. A step that is skipped stores `null`, so the steps after it can tell:

```hcl
Steps [
  ConnectorStep(loyalty) {
    condition = {{ state.customer.body.loyaltyId !== null }}
    connector = @loyalty
    options = {
      path = {{ `/accounts/${state.customer.body.loyaltyId}` }}
    }
  }
  DataStep(points) {
    resolver = {{ state.loyalty?.body.points ?? 0 }}
  }
]
```

A condition must give `true` or `false`: `{{ state.order.items.length > 0 }}`, not `{{ state.order.items }}`. Anything else fails the step. A condition on a `BundleStep` skips all of its steps. A `HaltStep` halts whenever it runs, so its condition says when.

A step that stores a value can say what the value is, with a `Result`, a schema like a workflow's. It tells whoever reads the script what `state.<id>` holds, and the value is checked when the step has run, with the schema's defaults applied. That is most useful for a value from another system, which is then checked as it arrives:

```hcl
ConnectorStep(stock) {
  connector = @warehouse
  options = {
    path = {{ `/stock/${params.item}` }}
  }
  // The response has other keys too, which this workflow doesn't read.
  Result {
    additionalProperties = true
    Properties [
      Property(data) {
        required = true
        Properties [
          Property(available) {
            type = "integer"
            required = true
          }
        ]
      }
    ]
  }
}
```

A value that doesn't match fails the step, and the workflow, with `WORKFLOW_STEP_INVALID_RESULT`, which says what is wrong. A step's `Result` is optional, and a `HaltStep` or a `LogStep`, which store no value, have none. A `PromptStep`'s `Result` is also the shape the model is asked for.

A `WorkflowStep` runs another workflow, so that one workflow can be used by several. Its `params` are checked against the other workflow's `Params`, as a handler's are:

```hcl
Steps [
  WorkflowStep(address) {
    workflow = @lookup-address
    params = {
      customerId = {{ params.customerId }}
    }
  }
  DataStep(price) {
    resolver = {{ state.address.country === "NL" ? 10 : 25 }}
  }
]
```

If the other workflow rejects the parameters it is given, the workflow that called it fails, and the HTTP listener answers 500: the mistake is in the script, not in the request.

A `BundleStep` groups steps, and builds one value from theirs with its `resolver`. With `concurrent = true`, its steps run at the same time, so a workflow that needs two systems doesn't wait for one before it asks the other:

```hcl
Steps [
  BundleStep(profile) {
    concurrent = true
    Steps [
      ConnectorStep(user) {
        connector = @users
        options = {
          path = {{ `/users/${params.userId}` }}
        }
      }
      ConnectorStep(orders) {
        connector = @orders
        options = {
          path = {{ `/orders?user=${params.userId}` }}
        }
      }
    ]
    resolver = {{ ({ name: state.user.body.name, orders: state.orders.body }) }}
  }
  DataStep(summary) {
    resolver = {{ `${state.profile.name} has ${state.profile.orders.length} orders` }}
  }
]
```

The steps of a bundle read the state of the steps before it, and, unless the bundle is concurrent, those before them in the bundle. Its `resolver` reads all of them. The steps after the bundle read only its value, `state.profile`: what is inside it is its own. Step ids must differ across the whole workflow, inside bundles too. [examples/tea-shop](../examples/tea-shop) shows bundles, sub-workflows, delays and conditions working together.

### When a step fails

If a step fails, for example because its expression throws or its connector can't reach the other system, the workflow stops and fails. The HTTP listener answers 500, and the app log records which step failed, and why.

> **Not available yet.** Choosing one of several steps, loops, handling errors within a workflow, and durable workflows that survive a restart are planned.

## Calling other systems

A connector calls another system on a workflow's behalf. Connectors are declared once, in the project's `Connectors`, and used by any number of `ConnectorStep`s. The Standard Distribution has `HttpConnector`, which this section is about; `McpConnector`, for the tools of MCP servers ([Tools elsewhere](#tools-elsewhere)); and `FilesystemConnector`, for files ([Working with files](#working-with-files)):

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
  resolver = {{ ({ accepted: false, message: "No such item" }) }}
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

## Agents

A workflow's steps are written by its author. An **agent** is a workflow whose steps a model chooses while it runs: it gets instructions, a prompt, and tools, which are the project's workflows and other agents. When the model asks for a tool, the agent runs its workflow and gives the model the result; when the model answers, the agent checks the answer against its `Result`, and returns it. The complete example is [examples/hello-agent](../examples/hello-agent/index.tess).

### Models

An agent thinks with a model: a connection to an LLM provider, written in the project's `Models`. Each provider has a block of its own, with the settings it needs:

```hcl
Config {
  anthropic_api_key = %secret(ANTHROPIC_API_KEY)%
}

Models [
  AnthropicModel(claude) {
    Config {
      apiKey = {{ config.anthropic_api_key }}
      model = "claude-opus-5-5"
    }
  }
]
```

`OpenAIModel` is the other one in the Standard Distribution. Agents refer to a model by its id, so moving an agent to another provider changes `model = @claude` and nothing else.

### An agent

Agents are written in the project's `Agents`:

```hcl
Agents [
  Agent(shipping-assistant) {
    description = "Answers questions about shipping costs"
    model = @claude
    instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price, and never guess one."
    prompt = {{ params.question }}

    Params {
      Properties [
        Property(question) {
          type = "string"
          required = true
        }
      ]
    }

    Result {
      Properties [
        Property(answer) {
          type = "string"
          required = true
        }
      ]
    }

    Tools [
      Workflow(@shipping-cost)
    ]
  }
]
```

- `instructions` tell the model what it is and what it does. They are the same on every run, which lets the provider cache them; anything that differs per run goes in the `prompt`. Long instructions can be written as Mustache text, `(mus){{ ... }}`, which spans lines.
- `Params` and `Result` work as a workflow's. The model is asked for an answer of the `Result`'s shape, and an answer that doesn't have it gets one more turn, with what is wrong with it. Without `Result`, the answer is text.
- `Tools` lists what the model may call: `Workflow(@id)` for a workflow, `Agent(@id)` for another agent. There is nothing else to define: the model sees a tool as the workflow describes itself, with its id as the name, its `description`, and its `Params` schema as the tool's input. Write the workflow's `description` for the model too, saying what it does and when to call it, or give the tool a `description` of its own.

A run stops after `maxTurns` turns (10), after `timeout` milliseconds (120,000), or when it has spent its `tokenBudget`, and fails when the model declines to answer.

### Calling an agent

A handler calls an agent as it calls a workflow, with `Agent(@id)` instead of `Workflow(@id)`, and its responders read the result as `agent`:

```hcl
Handler {
  Agent(@shipping-assistant) {
    params = {
      question = {{ request.body?.question }}
    }
  }

  Responders [
    Responder {
      body = {
        answer = {{ agent.answer }}
      }
    }
  ]
}
```

A workflow runs an agent with an `AgentStep`, and asks a model once, to classify or summarize something, with a `PromptStep`; both store what they get in the state. See the [Reference](reference.md#agentstep).

### Keeping an agent to its task

A model decides what to call and with what. Three things keep it to what the script intends:

- **It can only call its tools.** An agent has no other way to reach a system.
- **The script can fix a tool's parameters.** A tool's `params` are values the model neither chooses nor sees, such as the customer a request is for, so that it can only look up that customer's orders:

  ```hcl
  Tools [
    Workflow(@find-orders) {
      params = {
        customerId = {{ params.customerId }}
      }
    }
  ]
  ```

- **Every tool checks its arguments.** A workflow rejects parameters that don't match its `Params`, and the model is told what is wrong.

Until Tessere can ask a person to approve an action, give agents tools that only read, or that are safe to repeat.

### Agents that work together

An agent can be another agent's tool, as `Agent(@id)` in its `Tools`: a specialist, perhaps on a cheaper model, which works out its answer with its own instructions and tools, and gives back only that answer. The agents a run calls share its `tokenBudget`, and its `timeout` bounds them. Agents can't call each other in a cycle: validation reports it.

### Following a run as it happens

A run of an agent takes seconds, and a chat page shouldn't show nothing until it ends. Give the call a `Stream` block, and a client that asks for server-sent events, with `Accept: text/event-stream`, gets the answer as the model writes it:

```hcl
Agent(@shipping-assistant) {
  params = {
    question = {{ request.body?.question }}
  }

  Stream {
    events = ["tool.started", "tool.completed"]
  }
}
```

The client gets `start` when the agent has accepted its parameters, then the answer as it grows, as `partial` for an agent with a `Result`, each holding the whole answer so far, or `text` for one without, and last `result`, with the status and body the responders give. A client that doesn't ask, such as `curl` without the header, gets the JSON response as before, so one route serves both. A request rejected before the agent starts, such as one with invalid parameters, is answered with the usual 400.

Nothing of the run itself is sent unless you name it. `events` lists the events a client may see, such as an agent's `tool.started`, or a workflow's `step.completed`, which makes a `Workflow(@id)` call worth streaming too. A `*` stands for one word, as in `tool.*`. An event is sent with only the fields of its data that are safe to show, such as a tool's name or a duration, and never parameters, results or error messages. The [Reference](reference.md#events) shows them. `tessere validate` reports a name that no block declares.

- **`nested = true`** adds the events of the workflows and agents the call runs, such as the tools of an agent it calls.
- **`nestedText = true`** adds what the models of those agents write. Leave it off unless the client may see everything they see: a nested agent's text can quote what its tools returned and its instructions, and nothing checks it on its way.
- **`Event` blocks** send an event in your own form, under the block's id. Their `data` reads `event`, with all of its data, so a field you send there is your decision:

  ```hcl
  Stream {
    Events [
      Event(status) {
        on = "tool.started"
        data = {
          text = "Looking up the price…"
        }
      }
    ]
  }
  ```

If the client goes away, the agent stops, and the request is logged as `request.cancelled`. [examples/hello-agent](../examples/hello-agent/index.tess) serves a chat page, [chat.html](../examples/hello-agent/chat.html), which reads the stream with `fetch`.

### Agents elsewhere

An `McpListener` offers workflows and agents as tools to agents elsewhere, such as Claude or ChatGPT, over the Model Context Protocol. A tool's `Progress` block tells a client that asks for progress of the run's events, chosen as for a `Stream`. See the [Reference](reference.md#mcplistener), and [examples/hello-mcp](../examples/hello-mcp/index.tess), which needs no API key.

### Tools elsewhere

An `McpConnector` goes the other way: it calls the tools of an MCP server elsewhere. A workflow calls one of them with a `ConnectorStep`, whose `options` name the tool and give its `arguments`, and an agent offers them to its model with `Connector(@id)` in its `Tools`, beside its workflows:

```hcl
Connectors [
  McpConnector(shipping) {
    Config {
      url = "https://shipping.example.com/mcp"
      headers = { Authorization = "Bearer %env(SHIPPING_TOKEN)%" }
    }
  }
]

Agents [
  Agent(shipping-assistant) {
    Tools [
      Connector(@shipping) {
        include = ["shipping-cost", "delivery-time"]
      }
    ]
  }
]
```

The agent lists the server's tools when a run starts, and the model sees each one as the server describes it. Name the tools the model may use with `include`; without it, the model gets every tool the server offers, which can change when the server does. A `prefix`, such as `prefix = "shipping_"`, keeps the tools of different servers apart.

A tool that reports a failure is an answer: a `ConnectorStep` stores it with `isError`, and the model is told what the tool said. A server's descriptions and results reach the model, which may follow what they say, so use servers you trust. See the [Reference](reference.md#mcpconnector), and [examples/hello-mcp-client](../examples/hello-mcp-client/index.tess), which uses the tools of hello-mcp.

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

### Values of your own in every record

Tessere gives each request's session only its `id`. To find a request's records by something you know, such as the id it came in with or the tenant it belongs to, give the listener a `Session` block, which takes those values from the request:

```hcl
HttpListener(api) {
  Session {
    requestId = {{ request.headers["x-request-id"] }}
  }
  // ...
}
```

Every record of the request then holds them in its `session`, beside the `id`, as in `"session": { "id": "…", "requestId": "…" }`. Nothing else of the request reaches the log, so leave out anything that shouldn't be logged, such as an `authorization` header. Workflows can't read the session: pass what a workflow needs through the handler's `params`.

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

A `Logger` block's `layout` shapes each app record into the fields your organization's logging standard asks for. Its values are evaluated for each record, and read `log`, the record, with `log.workflow` the workflow and step it belongs to, `session`, `workflow`, `vars` and `config`. A field whose value is undefined is left out:

```hcl
Logger {
  layout = {
    "@timestamp" = {{ log.timestamp }}
    message = {{ log.message }}
    request_id = {{ session?.requestId }}
    step = {{ log.workflow?.stepId }}
  }
}
```

A layout can't read the request itself: take what the log needs from it in the listener's `Session` block. The system log's layout is the distribution's.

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
- The examples: [hello](../examples/hello/index.tess), the smallest service; the [tutorial's script](index.tess); [logging](../examples/logging); [tea-shop](../examples/tea-shop), for bundles, sub-workflows and delays, and a project of many files; and [extended](../examples/extended/index.tess), which shows every feature, including some that don't run yet.
- [Internals](internals.md), to build components and distributions.
- The [specification](../SPEC.md), for the whole design and what is planned.
