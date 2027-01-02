# Tessere User Guide

This guide is for people who write Tessere scripts and run the services they describe. It explains what Tessere is, how to run a service, and how each part of a script works. If you would rather start by doing, follow the [tutorial](tutorial.md) first. When you need every block, attribute and command in detail, use the [Reference](reference.md).

> Tessere is in early development. This guide describes what works today, and marks what is planned as **Not available yet**.

## Contents

**Getting started**

- [What Tessere is](#what-tessere-is)
- [Installing Tessere](#installing-tessere)
- [Running a service](#running-a-service)

**The script language**

- [Writing scripts](#writing-scripts)
- [Configuration](#configuration)
- [Expressions](#expressions)

**Building a service**

- [Workflows](#workflows)
- [Receiving requests](#receiving-requests)
- [Serving an OpenAPI document](#serving-an-openapi-document)
- [Calling other systems](#calling-other-systems)
- [Running workflows on a schedule](#running-workflows-on-a-schedule)
- [Working with files](#working-with-files)
- [Working with a database](#working-with-a-database)
- [Working with a graph](#working-with-a-graph)
- [Working with Redis](#working-with-redis)
- [Working with Kafka](#working-with-kafka)
- [Working with AMQP brokers](#working-with-amqp-brokers)
- [Working with gRPC](#working-with-grpc)
- [Working with GraphQL](#working-with-graphql)
- [Working with SOAP](#working-with-soap)
- [Agents](#agents)
- [Testing scripts](#testing-scripts)
- [Command-line apps](#command-line-apps)

**Operating a service**

- [Logging](#logging)
- [Traces and metrics](#traces-and-metrics)
- [Running in production](#running-in-production)
- [Testing and debugging](#testing-and-debugging)
- [Troubleshooting](#troubleshooting)

**Going further**

- [Extending Tessere](#extending-tessere)
- [Where to go next](#where-to-go-next)

## What Tessere is

Tessere is a runtime for microservices. Instead of writing application code, you describe a service in a script: which requests it listens for, which workflow each request starts, which other systems the workflow calls, and how its result becomes a response. Tessere checks the script, then runs it.

### How a request flows

A request travels through the parts of a script in this order:

1. A **listener** receives the request, such as an HTTP request on a port.
2. One of the listener's **routes** matches it, for example by method and path.
3. The route's **handler** picks a **workflow** and builds the workflow's **parameters** from the request.
4. The workflow runs its **steps** in order. A step computes a value, calls another system through a **connector**, ends the workflow early, or writes a log record. The values of the steps are kept in the workflow's **state**, so later steps can use them.
5. The workflow's **result** goes back to the route, whose first matching **responder** turns it into the response.

A workflow knows nothing about HTTP: it takes parameters and returns a result. That is why another kind of listener can start the same workflow.

### Scripts and blocks

A script is a text file, by convention `index.tess`, made of nested **blocks**:

```text
Service
  name = "Hello"

  HttpListener(api)
    …

  Workflow(greet)
    …
```

Here `...` stands for content that the example leaves out. Each block has a **type**, such as `HttpListener`, and the type decides what the block accepts: its attributes, the blocks it can hold, and where expressions may appear. This is what lets `tessere validate` check a whole script before anything runs.

### Components

Under the hood, most of the things you use in Tessere are implemented as **components**: the HTTP listener, workflows, connectors and the logger are all components, and every type of block in a script comes from one. That is all you need to know about components to write scripts. The ones that come with Tessere are npm packages. The table shows the blocks each one provides, and where this guide describes them:

| Component                       | Blocks                                                                                                                                               | Described in                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `@tessere/service`              | `Service`, `Schema`                                                                                                                                  | [Writing scripts](#writing-scripts), [Parameters and result](#parameters-and-result)                   |
| `@tessere/config`               | `Config`                                                                                                                                             | [Configuration](#configuration)                                                                        |
| `@tessere/workflow`             | `Workflow`, `DataStep`, `HaltStep`, `AssertStep`, `DelayStep`, `ConnectorStep`, `LogStep`, `WorkflowStep`, `BundleStep`, `SwitchStep`, `ForEachStep` | [Workflows](#workflows)                                                                                |
| `@tessere/listener-http`        | `HttpListener`, `Route`, `Handler`, `Validator`, `Responder`, `Stream`, `Event`                                                                      | [Receiving requests](#receiving-requests), [Streaming a run to a client](#streaming-a-run-to-a-client) |
| `@tessere/listener-openapi`     | `OpenApiListener`                                                                                                                                    | [Serving an OpenAPI document](#serving-an-openapi-document)                                            |
| `@tessere/listener-schedule`    | `ScheduleListener`, `Schedule`                                                                                                                       | [Running workflows on a schedule](#running-workflows-on-a-schedule)                                    |
| `@tessere/listener-filesystem`  | `FilesystemListener`, `Watcher`                                                                                                                      | [Working with files](#working-with-files)                                                              |
| `@tessere/listener-mcp`         | `McpListener`, `Progress`, `Event`                                                                                                                   | [Offering workflows and agents over MCP](#offering-workflows-and-agents-over-mcp)                      |
| `@tessere/connector-http`       | `HttpConnector`                                                                                                                                      | [Calling other systems](#calling-other-systems)                                                        |
| `@tessere/connector-openapi`    | `OpenApiConnector`                                                                                                                                   | [Calling an API by its OpenAPI document](#calling-an-api-by-its-openapi-document)                      |
| `@tessere/connector-filesystem` | `FilesystemConnector`                                                                                                                                | [Working with files](#working-with-files)                                                              |
| `@tessere/connector-mcp`        | `McpConnector`                                                                                                                                       | [Using tools from MCP servers](#using-tools-from-mcp-servers)                                          |
| `@tessere/connector-postgres`   | `PostgresConnector`, `Query`                                                                                                                         | [Working with a database](#working-with-a-database)                                                    |
| `@tessere/connector-mysql`      | `MysqlConnector`, `Query`                                                                                                                            | [Working with a database](#working-with-a-database)                                                    |
| `@tessere/connector-mongodb`    | `MongodbConnector`, `Query`                                                                                                                          | [MongoDB](#mongodb)                                                                                    |
| `@tessere/connector-neo4j`      | `Neo4jConnector`, `Query`                                                                                                                            | [Working with a graph](#working-with-a-graph)                                                          |
| `@tessere/connector-redis`      | `RedisConnector`                                                                                                                                     | [Working with Redis](#working-with-redis)                                                              |
| `@tessere/agent`                | `Agent`, `AgentStep`, `PromptStep`                                                                                                                   | [Agents](#agents)                                                                                      |
| `@tessere/model-anthropic`      | `AnthropicModel`                                                                                                                                     | [LLM Models](#llm-models)                                                                              |
| `@tessere/model-openai`         | `OpenAIModel`                                                                                                                                        | [LLM Models](#llm-models)                                                                              |
| `@tessere/model-bedrock`        | `BedrockModel`                                                                                                                                       | [LLM Models](#llm-models)                                                                              |
| `@tessere/logger`               | `Logger`                                                                                                                                             | [Logging](#logging)                                                                                    |
| `@tessere/sink-console`         | `ConsoleSink`                                                                                                                                        | [Logging](#logging)                                                                                    |
| `@tessere/sink-otel`            | `OpenTelemetrySink`                                                                                                                                  | [Traces and metrics](#traces-and-metrics)                                                              |
| `@tessere/test`                 | `TestSuite`, `Test`, `Expect`, `Check`, `Mocks`                                                                                                      | [Testing scripts](#testing-scripts)                                                                    |

## Installing Tessere

Tessere needs Node.js 24 or later. Install the `@tessere/tessere` npm package globally to get the `tessere` command:

```bash
npm install -g @tessere/tessere --allow-scripts=@confluentinc/kafka-javascript
```

`--allow-scripts` lets one package run its install script: the client of the [Kafka listener and connector](#working-with-kafka), whose script downloads its native binary for your platform from GitHub. npm 12 runs a package's install script only when it is allowed; npm 11, which Node.js 24 comes with, runs it all the same, and warns. Without the binary, Tessere installs and runs, and only a script with a Kafka block fails to start, saying how to run the client's script later: `npm rebuild -g --allow-scripts=@confluentinc/kafka-javascript @confluentinc/kafka-javascript`. The [image](#with-docker) has the binary.

Running `tessere` without arguments lists its commands, and `tessere --version` names the distribution and its version. To work from a checkout of the Tessere repository instead, follow [Set up](tutorial.md#1-set-up) in the tutorial.

`@tessere/tessere` is the Standard Distribution: Tessere with the standard components. Your organization may give you a distribution of its own instead, with the components it uses, and perhaps some of its own. It provides the same `tessere` command, and its documentation says which blocks it offers.

### With Docker

The Standard Distribution is also an image, with Node.js and the `tessere` command in it, so you can run Tessere without installing Node.js: all you need is Docker. A script, [`tessere`](../packages/tessere/docker/tessere), runs the image as the `tessere` command. Download it into a folder on your `PATH`, such as `/usr/local/bin`, and make it executable, and it is the `tessere` command in every folder:

```bash
sudo curl -fsSL -o /usr/local/bin/tessere https://raw.githubusercontent.com/TessereHQ/tessere/main/packages/tessere/docker/tessere
sudo chmod +x /usr/local/bin/tessere
tessere validate --script service/index.tess
tessere run --script service/index.tess
```

Without `sudo`, put it in a folder of your own that is on your `PATH`, such as `~/.local/bin`, or in a project's folder, and run it there as `./tessere`. If `@tessere/tessere` is installed with npm too, the `tessere` that comes first on your `PATH` is the one that runs.

It runs `ghcr.io/tesserehq/tessere:latest`, the image of Tessere's latest release, from GitHub's container registry. It pulls the image the first time it runs, and from then on runs the one it has; `docker pull ghcr.io/tesserehq/tessere:latest` gets a newer one. Each command runs in a container that has your home folder, and the folder you run it in, at the same paths as on your machine, so name your files as you would for an installed `tessere`, relative or absolute. A file elsewhere isn't there: mount its folder with `TESSERE_DOCKER_OPTS="-v /srv/data:/srv/data"`. The command can read and write what you can in those folders, as an installed `tessere` can. The container uses the host's network, so a service's ports are your machine's, and the service reaches databases on your machine at `localhost`. On Linux, it runs as you, so the files a command writes, such as a bundle, are yours. It runs on Linux, on macOS and in WSL on Windows.

Three environment variables, which can be in the `.env` file of the folder you run it in too, change what it does:

| Variable              | What it does                                                                                                                                                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TESSERE_IMAGE`       | The image to run, `ghcr.io/tesserehq/tessere:latest` by default. Set it to pin a release, such as `ghcr.io/tesserehq/tessere:0.4.2`, or the patches of a line, `:0.4`, to the latest build of the `main` branch, `:main`, or to one of its builds, such as `:sha-1a2b3c4`, named after the commit it was built from, or to your organization's distribution |
| `TESSERE_NETWORK`     | The container's network, `host` by default. Set it to `bridge`, and publish the ports, where host networking isn't available. The script publishes the debug port of `tessere debug` and `tessere test --debug` itself, to `127.0.0.1` only                                                                                                                 |
| `TESSERE_DOCKER_OPTS` | More options for `docker run`, separated by spaces, such as `-v /srv/data:/srv/data -p 8080:8080`                                                                                                                                                                                                                                                           |

The command gets the environment you run it in, as an installed `tessere` does. So `PORT=8081 tessere run --script service/index.tess` starts a service whose `Config` has `port = %env(PORT, "8080")%` on port 8081, and a variable you set takes precedence over the `.env` file ([Environment variables](#environment-variables)). Only the variables that set up your machine's own system, which the container has its own of, are left out: `PATH`, `HOSTNAME`, `TMPDIR`, `TMP` and `TEMP`, `NODE_OPTIONS` and `NODE_PATH`, which are for the Node.js on your machine, the `LD_*` variables of its libraries, and the three above, which are for the script. To pass one on all the same, add it to `TESSERE_DOCKER_OPTS`, as in `TESSERE_DOCKER_OPTS="-e NODE_OPTIONS"`.

On Docker Desktop, for macOS and Windows, host networking is a setting that is off by default (Settings, Resources, Network). Without it, run with `TESSERE_NETWORK=bridge TESSERE_DOCKER_OPTS="-p 8080:8080"`, and reach databases on your machine at `host.docker.internal` rather than `localhost`.

Without the script, every command works through `docker run` too: mount your project at `/work`, the image's working folder, and name the files in it as you would on your machine:

```bash
docker run --rm -v "$PWD:/work" ghcr.io/tesserehq/tessere:latest validate --script service/index.tess
```

In a checkout of the repository, `npm run image` builds the image from your own changes, under the same name, so the script runs that one instead.

Each release of Tessere is tagged with its version, such as `:0.4.2`, and its line, `:0.4`, which moves to each of its patches; from 1.0, with its major too, such as `:1`. `:latest` moves to each release. Each change to the `main` branch is tagged `:main`, and `:sha-<commit>`.

> **Not available yet.** Released versions, such as `ghcr.io/tesserehq/tessere:0.1.0`: Tessere hasn't had its first release. Until then, `:latest` is the last build of `main` from before releases were set up, and `:main` the latest.

### Editor support

The Tessere extension for VS Code highlights scripts, including the JavaScript or CoffeeScript inside their expressions. It also sets the editor to indent `.tess` files with 2 spaces and folds blocks by their indentation. It isn't on the Marketplace yet: build and install it from a checkout of the repository, as [its README](../packages/vscode/README.md) describes:

```bash
npm run vsix
code --install-extension packages/vscode/tessere-0.1.0.vsix
```

It checks scripts as you type, as `tessere validate` does, and underlines each problem over what it concerns, with its code. A syntax error doesn't hide the others: every problem shows at once. A file is checked as part of the scripts that import it, and a test file as `tessere test` checks it. It checks them against the distribution your project uses, so your organization's own components are checked as the standard ones are. To find it, it looks for:

1. **the distribution's command that the `tessere.path` setting names**, or the Docker image that `tessere.image` names;
2. **your project's own distribution**, from the script's folder up to the workspace folder: a `./tessere` script, such as a copy of the Docker script, or a distribution installed in the project with npm, as a dependency of its `package.json`. Its command may have any name, such as `tessere-cli`, the CLI Distribution's, or that of your organization's own. When a project has several, the one whose command is `tessere` comes first;
3. **the `tessere` on your `PATH`**. For a distribution installed there whose command has another name, set `tessere.path`;
4. **the Standard Distribution**, which the extension has built in, so that it works with nothing else installed.

As you type, it offers what may be written where you are: the entries a block doesn't have yet, the required ones first; the types a collection holds; the values an attribute takes after its `=`, such as `"GET"`, `true`, or `@` and the id of a definition of the right kind; and the files an `import` can name. Choosing a block writes its required entries below it. Hold the pointer over a block's type, a child, a collection or an attribute to see what it is and what can go below it, and over a reference such as `@check` to see what it refers to. All of this comes from the distribution's manifests, so your own components are offered and documented as the standard ones are. The Outline view and the breadcrumbs list the blocks of the file. Go to Definition on a reference, such as `@quote`, opens what it refers to, in whichever file it is, and Find All References lists where an id is used; the paths of imports and of `%file(...)%` placeholders are links. A quick fix makes the fix the DSL suggests for a problem, such as the name you meant to write. `tessere export components --type HttpListener` prints in a terminal what the hover shows, and then what it leaves out, such as [the request and the response of a connector](reference.md#listing-the-components).

It runs that command once, as `tessere export components --json`, and keeps what it prints. The status bar shows the distribution, and clicking it chooses another. In a workspace you haven't trusted, it runs nothing that the workspace provides.

It debugs scripts too: press F5 with a script open, and it runs the script with `tessere debug` and pauses it at your breakpoints, or with a test file open, and it runs its tests with `tessere test --debug` ([Debugging](#debugging)).

### Having an agent build your service

A coding agent that has never seen Tessere's language guesses at it, and `tessere validate` accepts some of its wrong guesses, such as a read of a step that doesn't exist. Give it the skill of your distribution, which teaches it how to write, check and test scripts, with the blocks your installation has. For an agent such as Claude Code, run this in your project:

```bash
./tessere export skills --target .claude/skills/tessere
```

Codex and other agents that follow the [Agent Skills](https://agentskills.io) format look in `.agents/skills/tessere` instead. Commit the folder, so that everyone who works on the project, and their agents, have it. Then ask the agent for what you want, such as "Build a service that tells what a stay in a garage costs, and test it."

The agent first looks up each block it needs, with `tessere export components --type <Block>`, as you would. It writes the script and its tests together, runs `tessere validate` and `tessere test` until both are clean, and starts the service with `tessere run`. The skill tells it which mistakes `validate` can't see, so that it writes a test for each.

When you update Tessere, run the command again. The skill says which version it came from, and an agent that finds the installed command at another version tells you to export it again. It replaces its own files and leaves anything you added to the folder. [The reference](reference.md#giving-an-agent-the-skill) lists what it writes and refuses. A distribution of your organization's gives the agent the chapters of its own components in the same way ([Building a distribution](distro.md#giving-the-skill-chapters)).

## Running a service

Three commands do the work:

```bash
tessere validate --script index.tess                 # check a script
tessere run --script index.tess                      # check it, then start the service
tessere bundle --script index.tess --target dist     # check it, then write it as one file
```

`--script`, or `-s`, names the script's main file. `--root`, or `-r`, names the [project root](#project-layout) when it isn't the directory of the main file.

- **`tessere validate`** reads the script and every file it imports, and checks them ([What validation checks](#what-validation-checks)). It prints each problem with its file, line and column, and exits with 1 if any of them is an error, so you can run it in CI. Warnings are printed, but they don't fail the check.
- **`tessere run`** validates the script first, and doesn't start one that has errors. Then it reads the configuration, creates the blocks and starts the listeners. The service runs until it receives Ctrl+C (`SIGINT`) or `SIGTERM`. Then its listeners stop accepting requests, requests in progress get time to finish (10 seconds by default, `drainTimeout = 10000`), and the logs are flushed, for up to 5 seconds.
- **`tessere bundle`** validates the script first. If it has no errors, it writes the script as a single file, with its imports and files included, to `--target` (or `-t`). You don't need it to run a script: it is for deploying one file. See [Bundling a script](#bundling-a-script).

Two options work with every command: `--quiet` (`-q`) shows only errors, and `--nocolor` (`-c`) turns colors off.

### Environment variables

A script reads environment variables in its `Config` block ([Configuration](#configuration)). For local development, you can put them in a file named `.env` in the folder you run `tessere` from:

```
PORT=8081
GREETING=Hi
```

Variables that are already set in the environment take precedence over `.env`. Keep `.env` out of version control, since it often holds secrets.

Tessere itself reads three variables: `LOG_LEVEL`, which sets the level of its system log, and `LOG_FORMAT`, which sets how it is written ([Logging](#logging)), and `TESSERE_WORKERS`, which sets how many workers run the service ([Running on several workers](#running-on-several-workers)).

## Writing scripts

This section covers how a script is written: its blocks, ids and values, how blocks refer to each other, and how a script of many files is laid out and bundled.

### Blocks

Every script is a single `Service` block with other blocks nested inside it. A block has a type, and an id in parentheses if its type takes one. Its entries are the lines below it, indented by two more spaces:

```text
Workflow(greet)
  description = "Greets someone by name."

  Params
    name?: string

  Result: string

  Steps
    DataStep(message)
      resolver = {{ `Hello, ${params.name}!` }}
```

Inside a block, each entry goes on a line of its own:

- `name = value` sets an **attribute**. Attribute names start with a lower-case letter or `_`.
- A capitalized name with entries below it is a **child block**, such as `Config` or a handler's `Workflow(@greet)`.
- A capitalized name with blocks below it is a **collection**, such as `Routes` or `Steps`.
- In a schema, such as `Params` or `Result`, `name: type` declares a property ([Parameters and result](#parameters-and-result)).

Indentation is exactly two spaces per level, never a tab, and a line that is indented differently is an error that says how far it should be. When a line is indented one level too deep, so that it lands in a block that doesn't take it, `tessere validate` names the block one level up that does. Blank lines and lines that hold only a comment can go anywhere, however they are indented. There are no braces: what a block holds is what is indented below it.

The blocks written directly in `Service` are its `Config`, its `Logger` and the service's **definitions**: its models, connectors, listeners, agents, workflows and named schemas. They go in any order, with no collection around them, because each one's type says what it is: `HttpListener` is a listener and `Workflow` is a workflow.

A block's type decides whether it takes an id, which attributes it accepts and which of them are required, and which blocks each collection accepts. The [Reference](reference.md#blocks) lists these for every block, and `tessere validate` names what a block accepts when you get one wrong:

```
index.tess:42:15: error DSL_UNKNOWN_ATTRIBUTE: Responder has no 'statuscode'. Available: condition, statusCode, headers, body
```

### Ids

An id names a block, such as `greet` in `Workflow(greet)`. It starts with a letter or `_`, followed by letters, digits, `_` or `-`. The ids of the blocks written directly in `Service` are unique across the service, whatever their kind, so a connector, a workflow and a named schema can't all be `orders`. Elsewhere an id is unique within its collection, whatever the types of the blocks in it: among the routes of a listener, the responders of a handler, the queries of a connector. The steps of a workflow are unique across the whole workflow, including the steps inside a `BundleStep`, because they share its state. The step of a `SwitchStep`'s case takes no id at all: its value is the switch's; nor does the step of a `ForEachStep`, whose values are the for-each's. An alias such as `Handler(@check)` counts as a block with that id, so it can stand once in a collection. Some blocks reserve ids, which their section of the Reference lists.

Expressions read a step's value by its id, as `state.<id>`, so use `_` rather than `-` in step ids: `state.order_total` works, while `state.order-total` would be read as a subtraction. A step id with `-` is read as `state["order-total"]`.

### Values

| Value                | Examples                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| String               | `"text"`, `'text'`                                                                                             |
| Number               | `8080`, `-1.5`, `1e3`, `0x1F`, `30_000`                                                                        |
| Boolean              | `true`, `false`                                                                                                |
| Null                 | `null`                                                                                                         |
| List                 | `["a", "b"]`, or `- ` items below its name                                                                     |
| Object               | Its name, with one `key = value` below it per line                                                             |
| Reference            | `@greet`                                                                                                       |
| Environment variable | `%env(PORT, "8080")%` (only available in `Config`)                                                             |
| Secret               | `%secret(API_TOKEN)%` (only available in `Config`; for now an environment variable)                            |
| File                 | `%file("page.html")%`, `%json("rates.json")%`, `%yaml("rates.yaml")%`                                          |
| Expression           | `{{ params.name }}`, which is JavaScript; `(mus){{ ... }}` for Mustache and `(pour){{ ... }}` for CoffeeScript |
| Template             | `"Bearer {{ config.api_token }}"`                                                                              |

References are described [below](#references), environment variables, secrets and files in [Configuration](#configuration), and expressions and templates in [Expressions](#expressions).

A string is written on one line, in double or single quotes, with `\"`, `\n` and the other escapes of JavaScript. A quoted value is always a string: `port = "8080"` is an error where a number is expected.

A number can group its digits with underscores, as in JavaScript: `30_000` is the same as `30000`. Every amount of time in a script is in milliseconds, so `timeout = 30_000` waits 30 seconds.

An object is its name alone on a line, with one `key = value` below it per line, and an object inside it is a key with its own entries below it. A name with nothing below it is an empty object. Items in brackets are separated by commas, with no comma after the last; a list can also be written as items below its name, each starting with `- `, which suits a list of objects:

```text
body
  message = {{ workflow.message }}
  tags = ["new", "priority"]
  customer
    name = "Ada"
  lines
    - sku = "T-01"
      quantity = 2
    - sku = "T-02"
      quantity = 1
```

An item that is an object has its first entry after the dash, and its other entries aligned with that one.

A key can contain `-`, as in `Content-Type`. Quote a key that holds anything else, such as `"@timestamp"` or `"application/json"`.

### Comments

`// ...` comments out the rest of a line. `/* ... */` comments out everything between the markers, including several lines. A comment goes on lines of its own, or after an entry on its line, not before an entry on the same line. There is no `#` comment.

### References

A reference, written `@id`, points to one of the service's definitions by its id. It stands for the block itself, not for a copy of it. A reference takes one of three forms:

- **An attribute's value.** In a step, `connector = @billing` refers to `HttpConnector(billing)`. The attribute decides what a reference must point to: a step's `connector` must point to a connector.
- **The id of a call.** In a handler, `Workflow(@greet)`, with `params` below it, calls the workflow `greet` with those parameters.
- **An alias.** A block written with a reference and no body is an **alias**: it stands for the block of the same type and id in a collection of one of the blocks around it. In a route's `Handlers`, `Handler(@check-token)` runs the listener's handler `check-token`, which is written once and used by several routes. Without the `@`, `Handler(check-token)` would be a new handler of the route's own, which `tessere validate` warns about.

### Splitting a script into files

An `import` brings in the blocks of another file. It can stand wherever a block can: directly in `Service`, which is how a large project keeps each listener or workflow in a file of its own, or in a collection. Its blocks start at the first column of the imported file, and are indented to where the import stands:

```text
Service
  name = "Shop"

  import "./listener/web-listener.tess"
  import "./workflow/checkout.tess"
```

In a collection, the imported blocks are entries of the collection, such as the responders of a handler:

```text
Responders
  Responder(ok)
    body = {{ workflow }}
  import "./server-error.responder.tess"
```

The blocks of the imported file are inserted at that position and checked as if you had written them there. An import path is relative to the file that contains it. An imported file holds one or more blocks and nothing else: no loose attributes or properties. It may import other files, but not in a cycle. An `import` stands inside a block or a collection, so the main file starts with `Service`, never with an `import`.

Each import inserts its own copy of the blocks, so several handlers can import the same responder file. To share a single block instead, write it once with an id and refer to it with an [alias](#references).

### Project layout

A script of many files is a **project**, and you can lay it out as you like. Its **project root** is the directory that holds every file the script uses: by default the directory of the main file, or else the one you give with `--root`. Every path in a script, whether it names an import or a [file](#values-from-files), is relative to the file that holds it. A path can use `..`, but it can't be absolute or leave the project root.

A project that keeps everything below its main file needs no `--root`. [examples/tea-shop](../examples/tea-shop), for instance, keeps its scripts and data in `src/`. This project keeps its data beside its scripts instead:

```
shop/
├── data/
│   └── shop.yaml
└── src/
    ├── index.tess            <- reads %yaml("../data/shop.yaml")%
    ├── listener/web-listener.tess
    └── workflow/checkout.tess
```

Its data is outside the directory of `src/index.tess`, so its commands name the project root:

```bash
cd shop
tessere validate --script src/index.tess --root .
tessere run --script src/index.tess --root .
```

### Bundling a script

`tessere run` runs a project's files as they are. To deploy a service as one file, bundle it, and run the bundle:

```bash
tessere bundle --script src/index.tess --root . --target dist
tessere run --script dist/index.tess
```

`--target` is the file to write, or a directory such as `dist`, in which the file gets the name of the main file. In the bundle:

- each import is replaced by the text of the imported file, indented to its place, with its comments and a comment that names the file;
- each [file value](#values-from-files) holds its file as a base64 data URL in place of the path. The data is still read when the service starts, from the bundle itself.

So the bundle reads no other files, needs no `--root`, and runs anywhere you copy it. It describes the same service, but a problem found in it points into the bundle, so edit your sources and bundle again. `tessere bundle` writes nothing but the bundle, and won't write over one of the script's own files. The [Reference](reference.md#bundling-a-script) lists the rules.

### What validation checks

Before anything runs, `tessere validate` checks that:

- every block's type exists and is accepted where it is written;
- every attribute, child block and collection is declared by its block's type, the required ones are present, and the values have the right type;
- ids are given where required and are unique where they must be, and references point to a block of the right kind;
- expressions, placeholders and references appear only where they are allowed, and expressions read only names that are in scope there;
- every key of `config` that an expression reads is defined;
- every imported file and every file a value reads exists, is inside the project root, and, for `%json(...)%` and `%yaml(...)%`, parses;
- definitions don't refer to each other in a cycle, and names of events exist;
- the contents of each expression are valid, as its expression engine sees them.

Validation never reads the environment. So some problems only show when the service starts: an environment variable or a secret that isn't set; a value from the environment, a file or an expression that doesn't fit what its block expects; a value in a format a block requires, such as an author's email address ([Troubleshooting](#troubleshooting)). A syntax error, a problem with an import or an expression its engine rejects is reported alone: fix it, and validate again for the rest.

## Configuration

The service's `Config` block holds the values a service depends on, such as ports, addresses and tokens. It is the only block that can read environment variables and secrets. Every other block reads `config`, so the values a service depends on are in one place:

```text
Config
  port = %env(PORT, "8080")%
  api_url = %env(API_URL)%
  api_token = %secret(API_TOKEN)%
  region = "eu-west-1"
  auth = "Bearer {{ config.api_token }}"
```

- **`%env(NAME)%`** reads the environment variable `NAME` when the service starts. If it isn't set, the service doesn't start, and the error names the variable and where the script reads it. Use this for a value the service can't do without.
- **`%env(NAME, "default")%`** gives the default if the variable isn't set. A variable that is set but empty counts as set: its value is the empty string. The default is a string, like every environment variable.
- **`%secret(NAME)%`** reads a secret. For now it reads an environment variable too. It can't have a default, since that would put the secret in the script.
- A key can also hold plain data, a [file](#values-from-files), or an expression or template that reads the keys above it.

A key is named like an attribute, in lower case and without `-`, as in `api_token`. The keys are evaluated once, from top to bottom, when the service starts, so a key can only read the keys above it. What the environment gives stays a string in `config`: it is converted where a block that expects a number or a boolean uses it. Elsewhere, an expression can read any key as `config.<key>`. `tessere validate` reports an expression that reads a key `Config` doesn't define.

Some blocks have a `Config` child of their own, such as `HttpListener` and `HttpConnector`. It holds that block's settings. It can't read the environment itself: read the service's config there instead.

> **Not available yet.** Secrets from other sources than environment variables, such as mounted files or a secrets manager, are planned.

### Numbers and booleans from the environment

Environment variables are strings. Where a block expects a number or a boolean, a string written exactly as one, such as `"8080"` or `"true"`, is converted when the service starts. Anything else stops the start, with an error such as `Config.port must be an integer, not 'abc'`. To compute with a value, convert it yourself, as `Number(config.port)` does here:

```text
HttpListener(api)
  Config
    port = {{ Number(config.port) }}
```

### Values about the process

Besides `config`, an expression in `Config` reads `process`: facts about the process that runs the service, which the distribution gives when it starts. A script sizes what it runs to the machine with them, or names its instance:

```text
Config
  // 40 connections for the service, however many workers it runs.
  pool_size = {{ Math.max(1, Math.floor(40 / process.workers)) }}
  instance = {{ `${process.hostname}-${process.pid}` }}
```

The Standard Distribution gives `pid`, `arch`, `platform`, `cpus`, `memory`, `hostname`, `worker` and `workers`; the [reference](reference.md#process) says what each holds. Only `Config` reads `process`, as it alone reads the environment, and other blocks read what it makes of it, as `config.pool_size`. A test can [pin](testing.md#pinning-process) the values it depends on.

### Values from files

A page to serve, an agent's long instructions or a table of rates is easier to write and review in a file of its own than in a string in the script. Three values read a file of the project when the service starts:

- **`%file("path")%`** gives the text of the file.
- **`%json("path")%`** gives the data a JSON file holds.
- **`%yaml("path")%`** gives the data a YAML file holds.

Unlike the environment, files belong to the project, so you can read one where it is used, anywhere you could write the value itself:

```text
Responder(page)
  headers
    "content-type" = "text/html; charset=utf-8"
  body = %file("chat.html")%

Agent(packaging-advisor)
  instructions = %file("prompts/packaging-advisor.md")%
  …
```

An expression can't read a file. When one needs the data, read the file into `Config`, and let the expression read it from there:

```text
Config
  shipping_rates = %yaml("data/shipping-rates.yaml")%

resolver = {{
  const rate = config.shipping_rates[params.country]
  return { cost: rate.base + rate.perKg * params.weight, currency: "EUR" }
}}
```

The path is relative to the script that reads it, and it can't leave the [project root](#project-layout). `tessere validate` reports a file that can't be read, or that isn't valid JSON or YAML. A file can't stand in for a reference, or for a value that `tessere validate` has to know, such as a log step's `level`. The [Reference](reference.md#files) lists these exceptions.

## Expressions

An expression, written between `{{` and `}}`, computes a value:

```text
params
  name = {{ request.params.name }}
  shout = {{ request.query.shout === "true" }}
```

Expressions are JavaScript by default. An expression is either a single JavaScript expression, whose result is the value, or several statements, whose `return` gives the value:

```text
resolver = {{
  const adults = params.people.filter((person) => person.age >= 18)
  return { count: adults.length, names: adults.map((person) => person.name) }
}}
```

### When expressions are evaluated

An expression can only appear where its block's type allows one, and the type also says when it is evaluated:

- **When the service starts**: the service's `Config`, and settings such as a listener's port, a connector's address or a log level. Each is evaluated once, and can only read `config`.
- **Every time they are used**: a handler's `params`, a responder's `condition` and `body`, a `DataStep`'s `resolver`, and so on. Each request, scheduled run, file change or step evaluates them again, with the names of its place in scope.

The [Reference](reference.md#blocks) says which attributes take an expression, and when it is evaluated.

### Names in scope

An expression can read only the names that are in scope where it is written. `config` is in scope everywhere:

| Where                                                                   | Names                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| The service's `Config`                                                  | `config`, with the keys above the expression                                                     |
| Values evaluated when the service starts, such as a listener's `Config` | `config`                                                                                         |
| An HTTP listener's `Session`                                            | `config`, `request`                                                                              |
| An HTTP listener's handlers, their validators, calls and responders     | `config`, `request`, `session`, `workflow`, `agent`, `vars`                                      |
| The `Responder` of a validator                                          | The same, and `errors`                                                                           |
| The `Events` of a handler's `Stream`                                    | The handler's names, and `event`                                                                 |
| An OpenAPI listener's own `Responders`                                  | The handlers' names, and `errors`                                                                |
| A schedule listener's `Session`                                         | `config`, `schedule`                                                                             |
| A schedule listener's schedules                                         | `config`, `schedule`, `session`                                                                  |
| A filesystem listener's `Session`                                       | `config`, `file`                                                                                 |
| A filesystem listener's watchers                                        | `config`, `file`, `session`                                                                      |
| An MCP listener's `Session`                                             | `config`, `request`                                                                              |
| An MCP listener's tools                                                 | `config`, `request`, `session`                                                                   |
| A gRPC listener's `Session`                                             | `config`, `request`, `metadata`                                                                  |
| A gRPC listener's handlers, their calls and responders                  | `config`, `request`, `metadata`, `session`, `workflow`, `agent`, `vars`                          |
| A SOAP listener's `Session`                                             | `config`, `request`, `headers`, `httpHeaders`, `soap`, `security`, `addressing`, `client`        |
| A SOAP listener's handlers, their calls and responders                  | The same, and `session`, `workflow`, `agent`, `vars`; a responder of the listener `problems` too |
| A workflow's `Steps` and `Result`                                       | `config`, `params`, `state`                                                                      |
| The `Rules` of a `Params` block                                         | `config`, `params`                                                                               |
| An agent's `prompt` and `messages`, and the `params` of its tools       | `config`, `params`                                                                               |
| The `Logger`'s `layout`                                                 | `config`, `log`, `session`, `workflow`, `vars`                                                   |

Each name holds this:

| Name       | What it holds                                                                                                                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`   | The service's `Config`: every key, by name                                                                                                                                                                                       |
| `request`  | The incoming request ([The request](#the-request) describes an HTTP request), or a gRPC call's request message ([Messages as values](#messages-as-values)), or a SOAP call's ([XML messages as values](#xml-messages-as-values)) |
| `metadata` | A gRPC call's metadata, by lower-case name ([Serving methods](#serving-methods))                                                                                                                                                 |
| `session`  | The request's session: its `id`, and the values the listener's `Session` block adds ([Finding a request's records](#finding-a-requests-records))                                                                                 |
| `workflow` | The result of the workflow the handler called                                                                                                                                                                                    |
| `agent`    | The result of the agent the handler called                                                                                                                                                                                       |
| `vars`     | What handlers stored with `store`                                                                                                                                                                                                |
| `errors`   | What a validator found wrong with the request ([Validators](#validators))                                                                                                                                                        |
| `event`    | The event a stream is about to send ([Streaming a run to a client](#streaming-a-run-to-a-client))                                                                                                                                |
| `schedule` | The schedule that is due, and when ([What a run knows](#what-a-run-knows))                                                                                                                                                       |
| `file`     | The file that changed, and how ([Reacting to files](#reacting-to-files))                                                                                                                                                         |
| `params`   | A workflow's or an agent's parameters, with defaults applied                                                                                                                                                                     |
| `state`    | The values of the steps that have run so far, by step id                                                                                                                                                                         |
| `log`      | The record a layout is writing, with `log.workflow`, the workflow and step it belongs to                                                                                                                                         |

`tessere validate` reports an expression that uses any other name. The names are read-only: an expression can't change them. A test file has names of its own, such as `fixtures` and `result`: see [Testing Tessere scripts](testing.md). The [Reference](reference.md#names-in-scope) lists every place.

### What a JavaScript expression can use

Besides the names in scope, an expression can use `Math`, `JSON`, `Number`, `String`, `Boolean`, `parseInt`, `parseFloat`, and `Object` and `Array` with a few data helpers each, such as `Object.keys` and `Array.isArray`. That is all: there is no `Date`, `RegExp`, `Error`, `Map` or `encodeURIComponent`, and the [Reference](reference.md#javascript) lists exactly what each name has. It also has `util`, with Tessere's own helpers on `util.std`, which every distribution has:

| Helper                                          | What it does                                                                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `util.std.url.encode(text)`                     | Percent-encodes a value for a part of a URL, such as a path segment, as `encodeURIComponent` does                                                                   |
| `util.std.url.decode(text)`                     | The text that percent-encoded text holds                                                                                                                            |
| `util.std.url.query(object)`                    | A query string, such as `q=a%20b&tag=1&tag=2`, without `undefined` and `null`, and with a key for each of a list                                                    |
| `util.std.base64.encode(text)`, `.decode(text)` | Base64 for strings                                                                                                                                                  |
| `util.std.hash.<algorithm>(text)`               | The digest of text, by `sha256`, `sha512`, `sha1` or `md5`, in hex, or in `"base64"` or `"base64url"` as its second argument                                        |
| `util.std.hmac.<algorithm>(key, text)`          | The HMAC of text with a key, by `sha256` or `sha512`, such as a signature an API asks for, in the same encodings, or with `{ encoding, key }` as its third argument |
| `util.std.date.<function>(…)`                   | Dates and times, as ISO 8601 text, such as `util.std.date.add(params.day, { days: 30 })`: below                                                                     |

The rest of `util` is the helpers your distribution mounts. The Standard Distribution's are these; a distribution of your organization's may have others of its own:

| Helper                      | What it does                                                      |
| --------------------------- | ----------------------------------------------------------------- |
| `util.lodash`               | [lodash](https://lodash.com), such as `util.lodash.groupBy`       |
| `util.jsonpath(data, path)` | A JSONPath query, which returns a list of matches                 |
| `util.uuid()`               | A random UUID. It is an error in a workflow's `Steps` or `Result` |

A value in the path of a URL needs encoding, or a value such as `a/b` or `a?b=1` changes what the URL says: `path = "/people/{{ util.std.url.encode(params.name) }}"`. The values of an `HttpConnector`'s `query` are encoded for you.

`util.std.hash.sha1` and `util.std.hash.md5` are only for systems that ask for them, such as a partner's checksum: they aren't safe for security, so use `sha256` or `sha512` for anything that must not be forged.

An HMAC's key is text, whose UTF-8 bytes are the key. A key of bytes, such as a signing secret given in Base64, says how it is written with `key`, `"hex"`, `"base64"` or `"base64url"`: `util.std.hmac.sha256(config.secret, payload, { key: "base64", encoding: "base64" })`. So does a key that is the digest of another HMAC, as in AWS SigV4: `util.std.hmac.sha256(util.std.hmac.sha256(k, a), b, { key: "hex" })`. A key that isn't valid in its encoding fails the expression.

`util.std.date` computes with dates and times, by Temporal, JavaScript's standard API for them. It takes a date as ISO 8601 text, epoch milliseconds or a `Date`, and gives ISO text of the kind it was given: a plain date, `2026-12-19`, a plain time, `09:30:00`, a plain date-time, `2026-12-19T09:30:00`, an instant, `2026-12-19T09:30:00Z` or with its offset, or a zoned date-time, `2026-12-19T10:30:00+01:00[Europe/Amsterdam]`. A duration is ISO 8601 text, `P1DT2H`, or an object, `{ days: 1, hours: 2 }`:

| Expression                                                                              | Gives                                           |
| --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `util.std.date.add("2026-01-31", { months: 1 })`                                        | `"2026-02-28"`                                  |
| `util.std.date.add("2026-03-28T12:00:00[Europe/Amsterdam]", { days: 1 })`               | `"2026-03-29T12:00:00+02:00[Europe/Amsterdam]"` |
| `util.std.date.diff("2026-01-01", "2026-12-19", "days")`                                | `352`, whole days from the first to the second  |
| `util.std.date.isBefore(invoice.due, params.today)`                                     | `true` or `false`                               |
| `util.std.date.startOf("2026-12-19", "month")`                                          | `"2026-12-01"`                                  |
| `util.std.date.toZone("2026-12-19T09:30:00Z", "Asia/Tokyo")`                            | `"2026-12-19T18:30:00+09:00[Asia/Tokyo]"`       |
| `util.std.date.toPlainDate(schedule.time, "Europe/Amsterdam")`                          | The day it is in Amsterdam, as `2026-12-19`     |
| `util.std.date.parts("2026-12-19").dayOfWeek`                                           | `6`, for Saturday                               |
| `util.std.date.format("2026-12-19T09:30:00Z", "D MMM YYYY, HH:mm", "Europe/Amsterdam")` | `"19 Dec 2026, 10:30"`                          |
| `util.std.date.formatLocale("2026-12-19", "nl-NL", { dateStyle: "long" })`              | `"19 december 2026"`                            |

`format` takes the tokens of [Day.js](https://day.js.org/docs/en/display/format), such as `YYYY`, `MM`, `DD`, `HH` and `mm`, with other text in brackets, `[at]`. Text that isn't a date, such as `31-12-2026` or `2026-02-30`, fails the expression, as does an unknown time zone: let a schema ask for a `date` first, or ask `util.std.date.isValid(text)`. The [Reference](reference.md#dates-and-times) lists every function.

Calling a helper the distribution doesn't have is an error when you validate, which lists those it has.

An expression can't use `function`, `class`, `new`, `this`, `async`, `import` or `delete`, loops other than `for...of` and `for...in`, or names that aren't in scope, such as `process`. It can only assign to its own local variables. Nothing limits how long an expression runs.

Two things work differently from the JavaScript you may be used to. **Values in scope can't be changed**, also not by a method: `state.lines.sort()` fails when the step runs. Sort a copy, `[...state.lines].sort()` or `state.lines.toSorted()`, and build a new object with spread, `{ ...params, total }`. **There is no clock**: no `Date`, and `util.std.date` has no current time, so a date comes from a parameter or a field of a response, and a workflow gives the same result when it is replayed. A date arrives as text; `util.std.date.add(params.orderedAt, { days: 30 })` computes with it.

The expressions of a workflow must give the same result for the same input, so that durable workflows, which are planned, can replay them. That is why `util.uuid()`, and any helper the distribution marks as varying, is an error in a workflow's `Steps` and `Result`, and allowed everywhere else. A workflow that needs an id gets it as a parameter, generated in the handler's `params`. The [Reference](reference.md#javascript) has the details.

### Templates

A string with expressions inside it is a template, and it always gives a string:

```text
Authorization = "Bearer {{ config.api_token }}"
```

Inside a template, use the other kind of quote from the string's own: `"Hello, {{ params.name ?? 'stranger' }}!"`. To write `{{` itself in a string, write `\{{`.

Each value is written as text: a number as `2`, a missing value as `undefined`, an object as `[object Object]`. So give a missing value a fallback, as `?? 'stranger'` does here, and write an object with `JSON.stringify`. A string that is only one expression, `"{{ params.count }}"`, is still a template and gives text: for the number itself, leave out the quotes. A template's expressions are always JavaScript.

### Mustache

For documents such as HTML or XML, choose the Mustache engine by writing `(mus)` before the braces. A Mustache expression always gives a string:

```text
body = (mus){{
  <ul>
    {{#workflow.items}}<li>{{name}}</li>{{/workflow.items}}
  </ul>
}}
```

`{{name}}` escapes HTML, and `{{{name}}}` doesn't. A template can't compute: in the Standard Distribution, its `util` has only `util.std`, whose functions a tag can't give a value. Compute in JavaScript first, in a step or in `Config`, and render the result. A distribution may mount helpers on Mustache, which a template calls as lambdas, as `{{#util.upper}}…{{/util.upper}}`. The [Reference](reference.md#mustache) lists the tags.

### CoffeeScript

Where a comprehension reads better than `filter` and `map`, write the expression in [CoffeeScript](https://coffeescript.org), with `(pour)` before the braces. It reads the same names, has the same helpers and is held to the same rules as JavaScript, which it is compiled to. Its value is its last expression, so it needs no `return`:

```text
DataStep(coffee)
  resolver = (pour){{ (u.name for u in (params.users ? []) when u.age >= 18).join ", " }}

DataStep(coffee_block)
  resolver = (pour){{
    # The last expression is the value.
    adults = (u for u in (params.users ? []) when u.age >= 18)
    count: adults.length
    byCountry: util.lodash.countBy adults, "country"
  }}
```

Indentation has meaning in CoffeeScript, so indent the lines of an expression alike. The expression ends at the first `}}`: write nested braces apart, as in `{a: {b: 1} }`, or leave them out. `while`, `until` and `loop` are refused; use `for`. The [Reference](reference.md#coffeescript) has the details.

## Workflows

A workflow takes parameters, runs its steps in order and returns a result. It knows nothing about what started it, so a request, a schedule or a file change can all run the same workflow:

```text
Workflow(place-order)
  description = "Accepts an order if there is enough stock."

  Params
    item: string
    quantity: integer = 1
      minimum = 1

  Result
    accepted?: boolean

  Steps
    …
```

### Parameters and result

`Params` declares the parameters, and `Result` the result. Each is a **schema**: usually an object, with a line for each parameter or field, its name, a colon and its type, as in `item: string`. The keywords that constrain a property, such as `minimum`, go on the lines below it.

- A property must be given, unless a `?` follows its name, as in `note?: string`, or it has a default, written after its type, as in `quantity: integer = 1`.
- An object takes only the properties it declares, unless it says `additionalProperties = true`.
- `null` is not a value of any type: a property that may be `null` says `nullable = true` below it. A property that is left out is not `null`, and needs only its `?`.
- A default is a value written on the property's line: a string, a number, `true` or `false`, or a list in brackets, such as `tags: [string] = []`.
- A type is a word, such as `string`, `integer`, `boolean` or `any`; a format, such as `email` or `date`, which is a string of that form; the values a property may take, as in `"NL" | "DE" | "FR"`; a list, as in `[string]`; or a map, as in `map(number)`.
- A list whose items are objects, or need keywords of their own, has its item below it as a `- ` line, with the item's properties after the dash, as in `- sku: string`.
- The parameters can also be a single value, with the type after the block's name, as in `Params: string`.
- A workflow without `Params` takes no parameters.
- Every workflow has a `Result`, so that whoever calls it knows what it gets. A workflow whose result shouldn't be checked says so with `Result: any`.

```text
Result
  total: integer
  customers:
    - name: string
      email?: email
      tier: "gold" | "silver" = "silver"
```

`tessere validate` reports a type or a keyword the language doesn't have, or a keyword that belongs to another type, such as `maxLength` on a number. The [Reference](reference.md#schemas) lists every type, keyword and format.

The workflow checks its parameters before it runs any step, and applies their defaults. `Params` are the workflow's requirements of whoever calls it: the script. Parameters that don't match are a mistake in the script, not in the client's request, so the workflow rejects them, and an HTTP listener answers 500, as it does when a workflow fails. The client gets `{"message":"Internal Server Error"}`. The problems are in the log, in the event `request.failed`, with the reason `parameters`, so that you can fix the script. Write tests that send the handler the requests it will get ([Testing scripts](#testing-scripts)), so that you find such a mistake before your clients do.

A workflow knows nothing about HTTP, so its `Params` don't check a request. Check what a client sends with a validator of the handler, which answers 400 with what is wrong ([Validators](#validators)), before the handler maps the request to the workflow's parameters. When the workflow ends, it checks its result the same way as its parameters. A result that doesn't match is a mistake in the script too, so the listener answers 500.

`Result` can also give a `resolver`, which builds the result from `params` and `state` once the steps have run, as in `resolver = {{ ({ accepted: state.stock >= params.quantity }) }}`. Without one, the result is the value of the last step that produced one; a skipped step doesn't count, and if no step produced one, the result is `null`. A workflow can have a resolver and no steps at all.

A shape that several workflows share, such as an address, can be written once in `Service` as `Schema(address)`, with its properties below it, and used as a type, as in `to: @address`. A property that holds a secret, such as a password or a token, says `sensitive = true`, so that it is left out of the log.

### Rules for parameters

A schema can't state everything, such as that a quantity must be a multiple of 24, or that one date must come after another. For that, `Params` can have `Rules`. Each rule has a `condition`, which reads `params`, and an `error` to report when the condition doesn't hold. The attributes of `error` are yours to choose:

```text
Params
  …
  Rules
    Rule(whole-boxes)
      path = "quantity"
      condition = {{ params.quantity % 24 === 0 }}
      error
        message = "quantity must be a multiple of 24"
```

`path` names the parameter the rule is about. It is reported with the rule's name and its error, and `tessere validate` checks that it names a parameter. A rule that reads an optional parameter can say `when = "account"`, so that it runs only when `account` is given, and its condition needn't check for that. Without it, a condition that reads `params.account.number` of a request without an `account` can't be evaluated, and the request fails with a 500.

Every rule runs, in the order written, and all that don't hold are reported together, each as its name, its `path` and its `error`. A condition holds when it gives a value that counts as true.

### Steps and state

The steps run one after another. A step that produces a value stores it in the state under the step's id, so the steps after it can read it as `state.<id>`, and so can the `Result`'s `resolver`.

| Step            | What it does                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `DataStep`      | Computes a value with its `resolver`                                                                                                       |
| `HaltStep`      | Ends the workflow, with what its `resolver` gives as the result. With a `condition`, only when it holds                                    |
| `AssertStep`    | Fails the workflow as an internal error when its `condition` doesn't hold ([Assertions](#assertions))                                      |
| `DelayStep`     | Waits its `duration`, in milliseconds, and stores it                                                                                       |
| `ConnectorStep` | Calls another system through a connector, and stores the response ([Calling other systems](#calling-other-systems))                        |
| `LogStep`       | Writes a record to the app log, and produces no value ([Records of your own](#records-of-your-own))                                        |
| `WorkflowStep`  | Runs another workflow of the service with the `params` it maps, and stores its result                                                      |
| `BundleStep`    | Runs its `Steps` one after another or all at once, and stores what its `resolver` builds from theirs                                       |
| `SwitchStep`    | Runs the step of the first case that matches its `value`, and stores that step's value ([Choosing between steps](#choosing-between-steps)) |
| `ForEachStep`   | Runs its step for each item of a list, and stores the list of their values ([Running a step for each item](#running-a-step-for-each-item)) |

Agents add two more steps, `AgentStep` and `PromptStep` ([Calling an agent](#calling-an-agent)). A short example:

```text
Steps
  HaltStep(stranger)
    condition = {{ params.name === "stranger" }}
    resolver = {{ ({ message: "I don't talk to strangers", refused: true }) }}
  DataStep(text)
    resolver = {{ `${config.greeting}, ${params.name}!` }}
  DataStep(reply)
    resolver = {{ ({ message: state.text, refused: false }) }}
```

Steps read `config`, `params` and `state`, and nothing about the request that started the workflow. Whatever a workflow needs from the request, the handler passes as a parameter.

`tessere validate` checks what you read of `params` against `Params`, but not what you read of `state`: a misspelled step id, or a step that comes later, gives `undefined` when the workflow runs. Test the workflow, or the step, to find such a mistake before a request does ([Testing scripts](#testing-scripts)). The [Reference](reference.md#what-each-step-stores) lists what each kind of step stores.

### Conditions

Every step takes a `condition`, and runs only when it gives `true`. A step that is skipped stores `null`, unless it never stores a value, as a `LogStep`, so the steps after it can tell:

```text
Steps
  ConnectorStep(loyalty)
    condition = {{ state.customer.data.loyaltyId !== null }}
    connector = @loyalty
    options
      method = "GET"
      path = {{ `/accounts/${state.customer.data.loyaltyId}` }}
  DataStep(points)
    resolver = {{ state.loyalty?.data.points ?? 0 }}
```

A condition must give `true` or `false`: write `{{ state.order.items.length > 0 }}`, not `{{ state.order.items }}`. Anything else fails the step. A condition on a `BundleStep` skips all of its steps. A `HaltStep` halts whenever it runs, so its condition says when. An `AssertStep`'s condition is its assertion instead ([Assertions](#assertions)).

For an `else`, or a choice among more than two, use a `SwitchStep` ([Choosing between steps](#choosing-between-steps)).

### Ending early

A `HaltStep` ends the workflow early, for a case the workflow expects, such as a customer it doesn't know. Its `resolver` gives the workflow's result. To the caller, the workflow completed, so the result must say what happened, and the `Result` must accept both shapes, for example with optional properties:

```text
Result
  found: boolean
  customerId: string
  name?: string

Steps
  …
  HaltStep(missing)
    condition = {{ state.customer.status === 404 }}
    resolver = {{ ({ found: false, customerId: params.customerId }) }}

  DataStep(overview)
    resolver = {{ ({ found: true, customerId: params.customerId, name: state.customer.data.name }) }}
```

The handler's responders then choose by the result, as with `condition = {{ workflow.found }}`.

### Assertions

An `AssertStep` checks something the workflow relies on, which should always hold, such as a value another system must give. Its `condition` is the assertion, not whether it runs: the step runs every time, and the assertion holds when the condition gives a truthy value.

```text
AssertStep(has-address)
  condition = {{ state.customer.data.address }}
  message = "Every customer must have an address"
  data
    customer = {{ params.customer }}
```

When the condition gives a falsy value, the step writes an error record, `assertion.failed`, with the workflow and the step, where the condition is in the script, what it gave, and the step's `message` and `data`, and then the workflow fails with the error code `WORKFLOW_ASSERTION_FAILED`. It is an internal error: an HTTP listener answers 500, and tells the client nothing more. That makes it the opposite of a `HaltStep`, which ends the workflow on purpose, with a result of its own, for a request the workflow expects, such as one it refuses.

### Checking what a step produces

A step that stores a value can say what the value is, with a `Result`: a schema, like a workflow's. It tells whoever reads the script what `state.<id>` holds, and the value is checked once the step has run, with the schema's defaults applied. That is most useful for a value from another system, which is then checked as it arrives:

```text
ConnectorStep(stock)
  connector = @warehouse
  options
    method = "GET"
    path = {{ `/stock/${params.item}` }}
  // The response has other keys too, which this workflow doesn't read.
  Result
    additionalProperties = true
    data:
      available: integer
```

A value that doesn't match fails the step, and so the workflow, with the error `WORKFLOW_STEP_INVALID_RESULT`, whose message says what is wrong. A step's `Result` is optional. A `HaltStep`, an `AssertStep` and a `LogStep` take no `Result`: what a halt gives is the workflow's result, which the workflow's `Result` checks, and the other two store nothing. A `PromptStep`'s `Result` is also the shape the model is asked for.

### Calling another workflow

A `WorkflowStep` runs another workflow, so that one workflow can serve several. Its `params` are checked against the other workflow's `Params`, as a handler's are:

```text
Steps
  WorkflowStep(address)
    workflow = @lookup-address
    params
      customerId = {{ params.customerId }}

  DataStep(price)
    resolver = {{ state.address.country === "NL" ? 10 : 25 }}
```

The other workflow gets only these parameters: it can't read the `state` or the `params` of the workflow that runs it. A `HaltStep` in it ends that workflow only, and its result is the step's value. If the other workflow rejects the parameters it is given, the workflow that called it fails, and the HTTP listener answers 500: the mistake is in the script, not in the request. Workflows can't call each other in a cycle, and `tessere validate` reports it.

### Grouping steps

A `BundleStep` groups steps, and builds one value from theirs with its `resolver`. With `concurrent = true`, its steps run at the same time, so a workflow that needs two systems doesn't wait for one before it asks the other:

```text
Steps
  BundleStep(profile)
    concurrent = true
    Steps
      ConnectorStep(user)
        connector = @users
        options
          method = "GET"
          path = {{ `/users/${params.userId}` }}

      ConnectorStep(orders)
        connector = @orders
        options
          method = "GET"
          path = {{ `/orders?user=${params.userId}` }}

    // The resolver runs after all steps have been executed.
    resolver = {{ ({ name: state.user.data.name, orders: state.orders.data }) }}

  DataStep(summary)
    resolver = {{ `${state.profile.name} has ${state.profile.orders.length} orders` }}
```

What a step or resolver can read of `state` depends on where it is:

| Where                         | `state` holds                                                      |
| ----------------------------- | ------------------------------------------------------------------ |
| A step of a bundle            | The steps before the bundle, and the bundle's steps before it      |
| A step of a concurrent bundle | The steps before the bundle                                        |
| The bundle's `resolver`       | The steps before the bundle, and every step of the bundle          |
| A step after the bundle       | The steps before it, with the bundle's value under the bundle's id |

The steps inside a bundle belong to it: the steps after it read `state.profile`, not `state.user`. If a step of a concurrent bundle fails, the workflow fails at once, but the other steps can't be stopped: their calls are still made. Step ids must still differ across the whole workflow, bundles included. [examples/tea-shop](../examples/tea-shop) shows bundles, sub-workflows, delays and conditions working together.

### Choosing between steps

A `SwitchStep` runs one of several steps, chosen by a value, and stores that step's value under its own id. The steps after it read one value, whichever step ran:

```text
Steps
  SwitchStep(shipping)
    value = {{ params.country }}
    Cases
      Case(domestic)
        equals = "NL"
        DataStep
          resolver = {{ ({ carrier: "postnl", days: 1 }) }}

      Case(europe)
        oneOf = ["BE", "DE", "FR", "LU"]
        ConnectorStep
          connector = @carrier
          options
            method = "GET"
            path = {{ `/rates/${params.country}` }}

    Default
      HaltStep
        resolver = {{ ({ error: "We don't ship there" }) }}

  DataStep(eta)
    resolver = {{ `${state.shipping.days} days` }}
```

- The first case whose `equals`, or one of whose `oneOf`, is the same value runs, compared as `===` compares, so `1` isn't `"1"`. When none matches, `Default` runs; without a `Default`, the switch stores `null`.
- A case runs one step, written without an id, since its value is the switch's. For several steps, a case runs a `BundleStep`.
- To branch on something other than one value, compute the value to match: `value = {{ state.order.total >= 100 ? "large" : "small" }}`.
- Give the cases ids: the switch's `step.started` names the case it runs by its id, else by its position, which changes when you add a case above it. `tessere validate` warns about a case that a case above it always takes first.

### Running a step for each item

A `ForEachStep` runs one step for each item of a list, and stores the list of the values its runs gave, in the order of the list. The step reads the item as `item`, and its position, from 0, as `index`. Here, one call for each user, at most eight at once:

```text
Steps
  ForEachStep(users)
    collection = {{ params.userIds }}
    concurrency = 8
    Item: integer
    ConnectorStep
      connector = @api
      options
        method = "GET"
        path = {{ `/users/${item}` }}

  DataStep(names)
    resolver = {{ state.users.map((user) => user.data.name) }}
```

- `concurrency` is how many runs may be in flight at once, so that a long list doesn't send the other system a hundred calls together: each time one ends, the next item starts. Without it, the items run one after another. To space the calls out in time too, run a `BundleStep` for each item, with a `DelayStep` after the call.
- The step has no id: its values are the for-each's. For several steps for each item, the for-each runs a `BundleStep`, whose `resolver` gives the item's value. Each run reads the state as it was before the for-each, never another run's values.
- `Item`, optional, is the schema of each item. The whole list is checked against it before any item runs, and `tessere validate` checks what the step reads of `item`, as it checks `params`.
- A run whose step is skipped gives `null` in its place. A for-each that runs a `LogStep` or an `AssertStep`, which store nothing, stores nothing itself, so that logging or checking each item leaves the state as it was.
- If a run fails, the for-each fails, and so does the workflow, and no item starts after it; the runs in flight still finish. The log records of each run, those of its calls too, have its position as `workflow.index`, and the for-each's `step.failed` names the item that failed by its `index`.

The `restock` workflow of [examples/tea-shop](../examples/tea-shop#4-restock) orders stock from a supplier this way, and shows what `concurrency` changes in the time it takes.

### When a step fails

If a step fails, for example because its expression throws or its connector can't reach the other system, the workflow stops and fails. The HTTP listener answers 500, without details, and the app log records which step failed, and why, with an error code where there is one ([Errors of a workflow](reference.md#errors-of-a-workflow)).

A workflow can't catch a failure or try a step again, and has no time limit of its own. Retries belong to the connector ([Retrying calls](#retrying-calls)). For a failure you expect, have the step give it as a value, as a connector gives the status of a response, such as an HTTP status of 404 or a gRPC status of `NOT_FOUND`, and act on it with a `condition` or a `HaltStep`. A `DelayStep` holds its run, and the caller, for as long as it waits, also while the service is stopping, so keep delays short. To find a mistake before a request does, test the workflow, or one step of it ([Testing a workflow](testing.md#testing-a-workflow)).

> **Not available yet.** Handling errors within a workflow, and durable workflows that survive a restart, are planned.

## Receiving requests

A **listener** receives requests from outside and starts workflows. This section is about HTTP, with `HttpListener`. Tessere has other listeners, which start workflows in other ways:

| Listener             | Starts a workflow or agent when                                  | Described in                                                                      |
| -------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `HttpListener`       | An HTTP request arrives                                          | This section                                                                      |
| `OpenApiListener`    | A request of an OpenAPI document's operations arrives            | [Serving an OpenAPI document](#serving-an-openapi-document)                       |
| `ScheduleListener`   | A schedule is due                                                | [Running workflows on a schedule](#running-workflows-on-a-schedule)               |
| `FilesystemListener` | A file is created, changed or deleted                            | [Working with files](#working-with-files)                                         |
| `KafkaListener`      | A message arrives on a Kafka topic                               | [Working with Kafka](#working-with-kafka)                                         |
| `AmqpListener`       | A message arrives on a queue of an AMQP broker, such as RabbitMQ | [Working with AMQP brokers](#working-with-amqp-brokers)                           |
| `GrpcListener`       | A call of a method of a gRPC service arrives                     | [Working with gRPC](#working-with-grpc)                                           |
| `GraphqlListener`    | A GraphQL request arrives, for each field a resolver resolves    | [Working with GraphQL](#working-with-graphql)                                     |
| `SoapListener`       | A call of an operation of a SOAP service arrives                 | [Working with SOAP](#working-with-soap)                                           |
| `McpListener`        | An agent elsewhere calls a tool                                  | [Offering workflows and agents over MCP](#offering-workflows-and-agents-over-mcp) |

> **Not available yet.** Listeners for other systems, such as PostgreSQL and MongoDB, are planned. Their packages exist, but don't work yet.

An `HttpListener` has routes, which match requests, handlers, which call workflows, and responders, which turn results into responses:

```text
HttpListener(api)
  Config
    port = {{ Number(config.port) }}

  Routes
    Route(get-customer)
      method = "GET"
      path = "/customers/{customerId}"

      Handlers
        Handler
          Workflow(@get-customer)
            params
              customerId = {{ request.params.customerId }}

          Responders
            Responder(found)
              condition = {{ workflow.found }}
              body = {{ workflow.customer }}

            Responder(not-found)
              statusCode = 404
              body
                message = "No such customer"
```

The listener's `Config` sets its `port`. It can also set its `host` (`0.0.0.0` by default), its `drainTimeout`, the number of milliseconds that requests in progress get to finish when the service stops (10000 by default, or 10 seconds), and its `keepAlive`, for [streams](#streaming-a-run-to-a-client). While the service stops, the listener answers with `Connection: close`, so that a client sends its next request on a new connection, which a load balancer gives to an instance that runs. The listener sets no time limit on a request, and reads a body of at most 1 MiB. The [Reference](reference.md#an-httplistener-at-a-glance) shows every entry of a listener in its place.

### Routes

A route matches a `method`, which is `GET`, `POST`, `PUT`, `PATCH` or `DELETE`, and a `path`. Write path parameters in braces, as in `/customers/{customerId}` or `/files/{name}.{ext}`. The rest of the path is matched as written, and exactly: `/Customers/7` and `/customers/7/` don't match `/customers/{customerId}`. Inside a segment, put only `.` or `-` directly after a parameter: the [Reference](reference.md#route) says how a parameter matches, and which route wins when two match.

A `GET` route also answers `HEAD` requests. No route can take `OPTIONS`, so the listener doesn't answer the preflight requests a browser sends before a cross-origin call (CORS): serve a browser's pages and its API from one origin, or put a gateway that answers them in front.

### The request

Everything a route runs reads the incoming request as `request`:

| `request.` | What it holds                                                                                                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`   | The method, such as `"POST"`                                                                                                                                                                                |
| `path`     | The path that was requested, without the query string                                                                                                                                                       |
| `params`   | The path parameters, such as `request.params.customerId`                                                                                                                                                    |
| `query`    | The query string, such as `request.query.page` for `?page=2`                                                                                                                                                |
| `headers`  | The headers, with lower-case names, such as `request.headers["content-type"]`                                                                                                                               |
| `body`     | The body: parsed JSON for `application/json`, a string for `text/plain`, and `null` when there is none. The listener reads no other content types, and no body over 1 MiB ([Reference](reference.md#route)) |

The expressions of a route can also read `session`, `workflow`, `agent` and `vars`, which [Names in scope](#names-in-scope) describes.

### Handlers

A route's `Handlers` run in order. A handler calls a workflow with `Workflow(@id)`, and builds the workflow's parameters from the request in `params`. It can call an [agent](#agents) instead, with `Agent(@id)` and the same `params`; the agent's result is then `agent`. A handler has at most one of the two, and at least one [responder](#responders). When `params` is an object, `tessere validate` checks that each key is one of the workflow's parameters, and that every required parameter without a default is given. `params` can also be a single expression, such as `params = {{ request.body }}`, or a single value for a workflow whose parameters aren't an object. Validation can't check these as closely, so the workflow checks the parameters it receives when it runs.

The handler then proceeds as follows:

1. If `params` can't be evaluated, for example because it reads a field of a body that isn't there, or if the workflow rejects the parameters, the script has a mistake, and the listener answers 500. The log's `request.failed` says what is wrong, with the reason `mapping` or `parameters`. Make sure of what a request holds with a [validator](#validators) first.
2. If the workflow fails, the listener answers 500.
3. Otherwise the workflow's result becomes `workflow`. The handler's `store`, if it has one, then adds its values to `vars`, and the handler tries its [responders](#responders).
4. If none of the responders matches, the next handler runs. When no handler is left, the listener answers 500.

So a first handler can refuse some requests, such as those without a token, before the handler that answers the others, whether it checks them itself or with a workflow it calls. A workflow's result is only for the handler that called it: the next handler sees `workflow` and `agent` as undefined again, and reads what the handlers before it kept in `vars`, with their `store`. When a request needs the results of several workflows together, one workflow calls the others, as in [Calling another workflow](#calling-another-workflow). A check of what a request holds, such as the shape of its body, is written as a [validator](#validators) instead, which a handler checks before these steps. A handler's `store` keeps values in `vars`, for its responders and for the handlers after it:

```text
HttpListener(api)
  // Written once, with an id, and run where a route refers to it.
  Handlers
    Handler(check-token)
      // What the handlers after this one need, kept in vars.
      store
        token = {{ request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}
      Responders
        Responder
          condition = {{ !vars.token }}
          statusCode = 401

    // A handler that calls a workflow answers only the requests it refuses
    // too: the others go on to the next handler.
    Handler(check-account)
      Workflow(@check-account)
        params
          token = {{ vars.token }}
      store
        account = {{ workflow.account }}
      Responders
        Responder
          condition = {{ !workflow.active }}
          statusCode = 403

  Routes
    Route(get-orders)
      method = "GET"
      path = "/orders"
      Handlers
        Handler(@check-token)
        Handler(@check-account)
        Handler
          Workflow(@list-orders)
            params
              account = {{ vars.account }}

          Responders
            Responder
              body = {{ workflow.orders }}
  // ...
```

When no handler answers, the listener answers 500.

A route's `Handler(check-token)`, written without the `@`, is a new handler of its own, not the listener's, which doesn't run there. `tessere validate` warns about a block with the id of one of the listener's handlers, responders or validators, as `DSL_SHADOWED_ID`, and an editor offers the `@` as its fix.

A handler can also call nothing and only respond, as for a health check, a redirect or a page:

```text
Route(health)
  method = "GET"
  path = "/health"
  Handlers
    Handler
      Responders
        Responder
          body
            status = "ok"
```

### Responders

A handler tries its `Responders` from top to bottom, and the first one whose `condition` holds sends the response. A responder without a `condition` always matches, so put one last as a fallback. `tessere validate` warns about a responder after it, since that one is never reached.

A responder sets the response's `statusCode` (200 by default), its `headers` and its `body`. A body that is an object or a list is sent as JSON, and a string as plain text. For a string that is something else, such as a page, give the `content-type` in `headers`. A responder without a `body` sends none, as for a redirect:

```text
Responder
  statusCode = 302
  headers
    location = "/customers"
```

`statusCode` can't be an expression: to answer with different statuses, write a responder for each, with its `condition`. The [Reference](reference.md#responder) says how each kind of value is sent.

To reuse a responder, either put it in a file of its own and import it into each handler that needs it, or write it once in the listener's `Responders` with an id and refer to it in a handler as `Responder(@id)`.

### Validators

> **A draft.** Validators work as described here. Their design is in [the proposal](proposals/http-validators.md), and may still change.

A validator checks a request before a handler calls its workflow. It says what your API accepts from a client: which headers a request must carry, what its body looks like, which values go together. A workflow's `Params` say something else: what the workflow needs from whoever calls it, which can also be a schedule or an agent. Checking a request in the listener keeps the two apart, and lets you choose what a client is told.

A handler checks its `Validators` in order, before it does anything else. Each validator has a `Responder`, which answers a request that doesn't pass:

```text
Route(book)
  method = "POST"
  path = "/bookings"
  Handlers
    Handler
      Validators
        Validator
          Body
            from: date
            until: date
          Responder
            statusCode = 422
            body
              message = "The booking is not valid"
              errors = {{ errors }}

        Validator
          condition = {{ request.body.until > request.body.from }}
          Responder
            statusCode = 422
            body
              message = "until must be after from"

      Workflow(@book)
        params
          from = {{ request.body.from }}
          until = {{ request.body.until }}

      Responders
        Responder
          statusCode = 201
          body = {{ workflow }}
```

The first validator that the request doesn't pass answers it, and nothing else of the route runs: the workflow is never called. That is why the second validator can read `request.body.until` without care. When it is checked, the first one has passed, so `from` and `until` are dates.

A validator checks the shape of parts of the request, a condition, or both.

**Parts.** `Body`, `Query`, `Headers` and `Path` each give the shape of one part of the request, as a schema, written as a workflow's `Params` are ([Parameters and result](#parameters-and-result)). A `Path` part declares every parameter of its route's path: one it leaves out is refused as a parameter it doesn't know. A validator checks every part it has, and reports all their problems together, so that a client can fix them in one go.

| Part      | Checks                                | A value the schema doesn't declare                              |
| --------- | ------------------------------------- | --------------------------------------------------------------- |
| `Body`    | `request.body`                        | Refused, unless the schema says `additionalProperties = true`   |
| `Query`   | `request.query`                       | Refused, unless the schema says `additionalProperties = true`   |
| `Headers` | `request.headers`, by lower-case name | Accepted: every client sends headers of its own, such as `host` |
| `Path`    | `request.params`, the path parameters | Refused, unless the schema says `additionalProperties = true`   |

**Text becomes the type you declare.** Query parameters, path parameters and headers arrive as text: `?page=2` gives `"2"`. A validator converts a text to a number, an integer or a boolean where its schema asks for one, and the rest of the route reads the converted value, with the schema's defaults:

```text
Handler
  Validators
    Validator
      Query
        page: integer = 1
        size: integer = 20
          maximum = 100
      Responder
        body
          message = "page and size are whole numbers, and size is at most 100"

  Workflow(@list-bookings)
    params
      page = {{ request.query.page }}
      size = {{ request.query.size }}
```

For `GET /bookings?page=2`, the workflow gets `page` as the number 2 and `size` as 20. Only text written as JSON writes the value is converted, such as `"2"`, `"1.5"` and `"true"`. Anything else, such as `"two"` or `"yes"`, is refused. A parameter given more than once, as in `?tag=a&tag=b`, is a list, which a property declared as a list takes: `tag: [string]`. Without a validator, a parameter stays text, and the handler converts it itself, as in `{{ Number(request.query.page) }}`.

**A condition.** A `condition` holds for a request that passes, and states what a shape can't, such as two values that must agree. It reads the same names as the rest of the handler. In a validator that also has parts, the condition is checked only when the parts pass. A condition that can't be evaluated, such as one that reads `request.body.until` of a request without a body, is a mistake in the script, not in the request: the listener answers 500. So check the shape first, as the example above does, or write `request.body?.until`.

**The response.** A validator's `Responder` sets `statusCode`, `headers` and `body`, as any responder does. It has no `condition`, since the validator decides whether it answers, and without a `statusCode` it answers 400. Its expressions can read `errors`, which says what the parts found wrong, one entry for each value:

```json
[
  {
    "in": "body",
    "path": "until",
    "pointer": "/until",
    "problems": [{ "code": "format", "message": "until must be a date" }]
  }
]
```

`in` says which part the value is in, `path` and `pointer` where inside it, and a query parameter, a path parameter or a header also has its `name`. A message never shows the value. `errors` is undefined when it is the `condition` that doesn't hold, so a responder that serves both writes `errors ?? []`.

**Reusing validators.** Write a validator once in the listener's `Validators`, with an id, and refer to it in a handler as `Validator(@id)`, so that several routes check requests the same way:

```text
HttpListener(api)
  Validators
    Validator(valid-request-id)
      Headers
        x-request-id: uuid
      Responder
        body
          message = "Send a valid x-request-id header"

  Routes
    Route(book)
      method = "POST"
      path = "/bookings"
      Handlers
        Handler
          Validators
            Validator(@valid-request-id)
          Workflow(@book)
          // ...
```

A validator doesn't call anything. A check that needs another system, such as whether a token is valid, belongs to the workflow the handler calls, which calls a workflow of its own for it first, as in [Handlers](#handlers). The validators of a handler are checked after the handlers before it have run, so they can read what those stored as `vars`.

The app log records a request that a validator refuses as `request.rejected`, with the reason `validation`, the validator's id and the problems.

### Responses the listener sends itself

In some cases the listener answers on its own, with a body such as `{ "message": "Not Found" }`. The details go to the log, never to the caller:

| Status | When                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| 400    | The body is JSON that isn't valid, or is empty                                                                                |
| 400    | The path isn't validly percent-encoded, as in `/orders/%zz`                                                                   |
| 404    | No route matches the request                                                                                                  |
| 405    | A route matches the path, with another method. The `Allow` header lists the methods it takes                                  |
| 413    | The request body is larger than 1 MiB                                                                                         |
| 414    | A path parameter's value is longer than 100 characters                                                                        |
| 415    | The request has a body whose `Content-Type` is neither `application/json` nor `text/plain`                                    |
| 500    | A handler can't build valid parameters for its workflow, a mistake in the script                                              |
| 500    | A workflow, an agent or a `store` fails, a responder fails, a validator's condition can't be evaluated, or no handler answers |

The HTTP server refuses a few requests before the listener sees them, in a form of its own and without a record in the log: a request that can't be parsed as HTTP (400), and headers over 16 KiB (431).

To answer with your own response instead, give the listener a responder whose id is the response's: `bad-request`, `not-found`, `method-not-allowed`, `payload-too-large`, `unsupported-media-type` or `internal-server-error`; the 414 has none. Without a `statusCode` of its own, it keeps the response's status:

```text
HttpListener(api)
  Responders
    Responder(not-found)
      body
        message = "There is nothing at this address"
  // ...
```

## Serving an OpenAPI document

An API is often designed first, as an OpenAPI document, which its clients build against. An `OpenApiListener` serves the operations such a document describes, and holds the script to it: it checks every request against the document before the handlers see it, and every response before it is sent. The document is a file of the project, here `openapi.yaml` beside the script:

```yaml
openapi: 3.1.0
info: { title: Hello, version: 1.0.0 }
paths:
  /hello:
    post:
      operationId: sayHello
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string, minLength: 1 }
      responses:
        '200':
          description: The greeting
          content:
            application/json:
              schema:
                type: object
                properties:
                  message: { type: string }
```

Each route implements one operation, by its operationId, and has no `method` or `path`: they are the document's. Everything else is written as in an `HttpListener`, which the OpenAPI listener runs: `Session`, `Handlers`, `Responders`, aliases, `store` and streaming. Validators are the exception: an `OpenApiListener` takes none, since the document already says what a request must look like:

```text
OpenApiListener(api)
  Config
    port = 8080
    spec = %yaml("openapi.yaml")%

  Routes
    Route(sayHello)
      Handlers
        Handler
          Workflow(@greet)
            params
              name = {{ request.body.name }}
          Responders
            Responder
              body
                message = {{ workflow.message }}
```

An operationId that can't be written as an id, such as `orders.get`, is given as `operation`, with an id of the route's own. To try it, run [examples/hello-openapi](../examples/hello-openapi/index.tess). The `OpenApiListener` of [examples/extended](../examples/extended/index.tess) shows every feature.

> The OpenAPI listener is a draft, described in [the proposal](proposals/openapi-listener.md).

### When the service starts

The document is read when the service starts. `tessere validate` checks that its file is there and is valid YAML; `tessere run` checks the rest, and doesn't start the service when:

- The document isn't valid OpenAPI 3.0 or 3.1, or is in several files. A document whose `$ref`s point to other files is bundled into one first, such as with `redocly bundle`.
- A route's operation isn't in the document, or two routes implement the same one.
- A responder gives a status that its route's operation doesn't document. The script may do less than the document, never more: a 409 the document doesn't list is a response no client expects. A range such as `4XX`, or `default`, documents every status it stands for. A handler that several routes use, such as one that checks a token and answers 401, gives its statuses in each of them.

What the script leaves out is a warning in the app log: an operation without a route, which is answered with `501 Not Implemented` until one implements it, and a documented response that no responder gives.

### Checked requests

Before a route's handlers run, the listener checks the request against its operation: its `Content-Type`, its path, query, header and cookie parameters, and its body. A request that doesn't match is answered with 400, or 415 for a media type the operation doesn't take, and the handlers don't run.

A request that matches reaches the handlers with its parameters of the types the document gives them, and their defaults: for a query parameter `page` of type `integer`, `request.query.page` is `2`, not `"2"`. `request` also has `cookies`, and `operation`, the operationId. The `Session` block reads the request as it came in, before it is checked.

Without a responder of your own, the 400 says what is wrong, one entry for each value, with every problem it has:

```json
{
  "message": "Bad Request",
  "errors": [
    {
      "in": "body",
      "path": "name",
      "pointer": "/name",
      "problems": [{ "code": "minLength", "message": "name must be at least 1 character long", "limit": 1 }]
    }
  ]
}
```

`in` says where the value is, `path` and `pointer` where inside it, and `name` names a parameter. A message never shows the value. A body that can't be read at all, such as JSON with a comma too many, is answered before the check, with 400 and `{ "message": "Malformed request body" }`, always by the listener itself. To answer in your organization's own format, give the listener a `bad-request` responder, which reads the list as `errors`:

```text
Responder(bad-request)
  headers
    content-type = "application/problem+json"
  body
    title = "The request is not valid"
    errors = {{ (errors ?? []).map(e => ({ pointer: e.pointer, detail: e.problems.map(p => p.message).join('; ') })) }}
```

`errors` is undefined where a handler's own responder refers to `Responder(@bad-request)`, hence `errors ?? []`. Parameters that a handler can't map, or that a workflow rejects, aren't a 400: they are a mistake in the script, answered with 500, as in [Parameters and result](#parameters-and-result). The document is what checks a request.

### Checked responses

With `checkResponses`, which is on unless you turn it off, each response a responder gives is checked against the document before it is sent: its status, its headers and its body. One that doesn't match isn't sent: the client gets a 500, and the app log says why, as `response.invalid`, "The response doesn't match the document", with the responder, the status it gave, and what is wrong with it. The check finds a response that strays from the document while you develop and test. In production it should never fail, so it only costs time; turn it off there, and nothing of it runs:

```text
Config
  spec = %yaml("openapi.yaml")%
  checkResponses = {{ config.env != 'PROD' }}
```

Requests are always checked, since they come from outside.

### What the listener leaves to you

- **Credentials.** The listener doesn't enforce the document's `security`. Check them in a handler before the one that answers the operation, and put it in the listener's `Handlers` to use it in several routes, as `Handler(@check-token)`. Each operation that uses it must document the 401 it answers, or the service doesn't start. A check that needs a workflow, such as whether a token is valid, is a handler that calls it, and answers only the requests whose token it refuses ([Handlers](#handlers)).
- **Operations you haven't written yet** are answered with `501 Not Implemented`; a `Responder(not-implemented)` in the listener's `Responders` gives them your own body. An operation needs an `operationId` to get a route.
- **A prefix.** `basePath = "/v1"` in `Config` serves every path of the document under `/v1`. The document's `servers` are not read.
- **The format of a 400.** With `checkResponses`, your `bad-request` responder is held to what the document says the operation's `400` looks like. Describe your error format in the document, or leave the `400` out of it.

> **Not available yet.** Request bodies other than JSON and `text/plain`, such as forms and uploads, are answered with 415. `HEAD`, `OPTIONS` and `TRACE` operations are not served. A path the document doesn't describe, such as `/health`, needs an `HttpListener` on another port. Validators are not available: the document is the check.

The [Reference](reference.md#openapilistener) says which parts of a document the listener uses, how each parameter is read, and every problem code.

## Calling other systems

A **connector** calls another system on a workflow's behalf. You declare a connector once, in `Service`, and any number of `ConnectorStep`s use it. Tessere has thirteen:

- `HttpConnector` calls HTTP APIs, and is the subject of this section.
- `OpenApiConnector` calls an HTTP API by its OpenAPI document, and checks each request against it ([Calling an API by its OpenAPI document](#calling-an-api-by-its-openapi-document)).
- `McpConnector` calls the tools of MCP servers ([Using tools from MCP servers](#using-tools-from-mcp-servers)).
- `FilesystemConnector` reads and writes files ([Working with files](#working-with-files)).
- `PostgresConnector` reads and writes a PostgreSQL database ([Working with a database](#working-with-a-database)).
- `MysqlConnector` reads and writes a MySQL database ([MySQL](#mysql)).
- `MongodbConnector` reads and writes a MongoDB database ([MongoDB](#mongodb)).
- `Neo4jConnector` runs Cypher against a Neo4j graph ([Working with a graph](#working-with-a-graph)).
- `RedisConnector` runs Redis commands, on keys, counters, hashes, lists, sets, sorted sets, channels and streams ([Working with Redis](#working-with-redis)).
- `KafkaConnector` sends messages to Kafka topics ([Working with Kafka](#working-with-kafka)).
- `AmqpConnector` sends messages to brokers that speak AMQP 1.0, such as RabbitMQ and ActiveMQ ([Working with AMQP brokers](#working-with-amqp-brokers)).
- `GrpcConnector` calls the methods of gRPC services ([Working with gRPC](#working-with-grpc)).
- `GraphqlConnector` sends queries and mutations to GraphQL APIs ([Working with GraphQL](#working-with-graphql)).
- `SoapConnector` calls the operations of SOAP services ([Working with SOAP](#working-with-soap)).

A step always gives its connector's request in `options`. What `options` may hold is declared by the connector, and `tessere validate` checks it: a field the connector doesn't take, a value it doesn't accept, such as `method = "FETCH"`, and a field it requires but that is missing are reported before the service runs.

### Calling an HTTP API

Declare an `HttpConnector` with the address to call:

```text
HttpConnector(warehouse)
  Config
    baseUrl = {{ config.warehouse_url }}
    headers
      Authorization = "Bearer {{ config.warehouse_token }}"
```

`baseUrl` is the address that every call's path is added to, and `headers` are sent with every call. `timeout`, which isn't shown, is how many milliseconds one attempt of a call may take, 30 seconds by default. These settings are evaluated when the service starts.

A `ConnectorStep` names the connector, and gives the request in `options`:

```text
ConnectorStep(stock)
  connector = @warehouse
  options
    method = "GET"
    path = "/stock/{{ params.item }}"
    query
      warehouse = "north"
```

The `path` is added to `baseUrl` as it is written, and the entries of `query` are encoded for you. So a value that can hold a `/`, a `?` or a `#`, such as free text, belongs in `query`, not in the `path`; and a `query` value that may be missing needs a default, as in `{{ params.page ?? 1 }}`, since a missing one is sent as the text `undefined`.

### The response

The step stores the response under its id:

| `state.stock.` | What it holds                                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`       | The status code, such as `200`                                                                                                                                                                                            |
| `statusText`   | The status text, such as `"OK"`                                                                                                                                                                                           |
| `headers`      | The response headers, with lower-case names. A value is a string, or a list of strings for `set-cookie`, for a header sent more than once, and for one whose value holds commas ([Reference](reference.md#httpconnector)) |
| `data`         | The body: parsed if it is JSON, otherwise text                                                                                                                                                                            |

A response with an error status, such as 404, doesn't fail the step, so check the status where it matters:

```text
HaltStep(unknown_item)
  condition = {{ state.stock.status === 404 }}
  resolver = {{ ({ accepted: false, message: "No such item" }) }}
```

A header's value is a string, or a list when the header came more than once or its value holds a comma; the [Reference](reference.md#httpconnector) has the rule. To see each call in the log, with its URL, status and duration, set `logLevel = "debug"` on the step ([More detail for one workflow or step](#more-detail-for-one-workflow-or-step)).

### Retrying calls

A call that can't be completed, such as one to an address that doesn't answer, fails the step, and so the workflow. To try such calls again, give the connector's `Config` a `retryCount`, how many times to try again, and a `retryDelay`, how many milliseconds to wait before each retry:

```text
Config
  baseUrl = {{ config.warehouse_url }}
  retryCount = 2
  retryDelay = 500
```

Only calls whose method is safe to repeat are tried again: `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` and `DELETE`. A `POST` or a `PATCH` never is, since repeating one could, for example, place an order twice. A response is never tried again, whatever its status. The one exception is a response whose content type is JSON and whose body can't be parsed, which counts as a call that failed.

### Sending a body

To send a body, give `body` in `options`:

```text
ConnectorStep(reservation)
  connector = @warehouse
  options
    method = "POST"
    path = "/reservations"
    body = {{ ({ item: params.item, quantity: params.quantity }) }}
```

The body is an object, and no content type is given, so it is sent as JSON. Give the value itself, not JSON text: a string under a JSON content type is sent as a JSON string, in quotes. How a body is sent depends on the content type, which is the `content-type` header of the step's `headers`, or else of the connector's:

- With no content type, a string is sent as text, and anything else as JSON, with the header `content-type: application/json`.
- With `application/json`, or another JSON type such as `application/problem+json`, the body is sent as JSON.
- With `application/x-www-form-urlencoded`, an object is sent as a form.
- With any other content type, the body must be text, such as XML built with a template.

### Calling an API by its OpenAPI document

Many APIs publish an OpenAPI document: a description of their operations, with the parameters and the body each one takes. With an `HttpConnector`, a step writes the method, the path and the body of a call itself, and nothing checks them. A missing parameter or a wrong body is only found when the other system answers 400.

An `OpenApiConnector` is an HTTP connector that reads that document. A step names an operation, and gives its parameters and its body as values. The connector writes them into the request the way the document says, and checks the request against the document before it sends anything.

Keep a copy of the API's document in your project, and declare the connector with it:

```text
OpenApiConnector(warehouse)
  Config
    spec = %yaml("warehouse.yaml")%
    baseUrl = {{ config.warehouse_url }}
    headers
      Authorization = "Bearer {{ config.warehouse_token }}"
```

`spec` is the document: OpenAPI 3.0 or 3.1, in one file. It is read when the service starts, and a document that isn't valid stops the start. `baseUrl` is where every call goes. The servers the document lists are not used, so a test environment never calls production because a file says so. `headers`, `timeout`, `retryCount` and `retryDelay` work as an `HttpConnector`'s do.

A step names its operation by the `operationId` the document gives it:

```text
ConnectorStep(stock)
  connector = @warehouse
  options
    operationId = "getStock"
    params
      item = {{ params.item }}
    query
      warehouses = ["north", "south"]
```

The rest of `options` is the request, by where its values go:

| In `options` | What it holds                                                 |
| ------------ | ------------------------------------------------------------- |
| `params`     | The parameters in the path, such as `item` of `/stock/{item}` |
| `query`      | The query parameters                                          |
| `headers`    | Headers, which replace the connector's of the same name       |
| `cookies`    | The cookie parameters                                         |
| `body`       | The body                                                      |

You give values, not text. A list is written as a list, and the connector writes it the way the document says: here as `warehouses=north&warehouses=south`. A value in the path is percent-encoded, so it can't change which path is called.

The connector doesn't log in for you. The document's `security` isn't applied, so give the credentials yourself: a token as a header of the connector, as above, or an API key that the API takes in the query or a cookie in the step's `query` or `cookies`, under the name the document gives it, such as `api_key = {{ config.warehouse_key }}`. That name is the one exception to the rule that `query` and `cookies` hold only what the operation declares.

An operation without an `operationId` is named by its method and its path. The path is written as the document writes it, with the names of its parameters, whose values stay in `params`:

```text
ConnectorStep(reservation)
  connector = @warehouse
  options
    method = "POST"
    path = "/stock/{item}/reservations"
    params
      item = {{ params.item }}
    body
      quantity = {{ params.quantity }}
```

`operationId`, `method` and `path` can't be expressions: which operation a step calls is fixed in the script.

Before each call, the connector checks:

- every parameter the operation declares, against its schema, and that the required ones are there;
- that `params`, `query` and `cookies` hold no name the operation doesn't declare, which is most often a typo;
- the body: that one the operation requires is there, and that it matches its schema;
- that a list's items don't hold the character the document separates them with, such as a `,`: such a value is refused rather than sent as two.

A request that doesn't match is never sent. The step fails, and so the workflow, with the code `OPENAPI_INVALID_REQUEST` and a message that says what is wrong, such as `quantity must be at least 1`. The log has the same, as a `call.rejected` event. A workflow can't catch a step that fails, so when its values come from a client, check them before the workflow runs, with a [validator](#validators) of the handler that calls it: a client's mistake is then answered as theirs, with a 400, rather than as a failure.

Three things are not checked, and are good to know:

- **The operation's name, before the step runs.** `tessere validate` doesn't read the document, so a misspelt `operationId` passes it, and fails when its step first runs.
- **Responses.** The step stores the response as an `HttpConnector`'s step does ([The response](#the-response)), whatever the document says of it. A response with an error status doesn't fail the step.
- **Requests in tests.** In `tessere test`, a mock stands in for the connector, so a test's requests are not checked against the document.

The [Reference](reference.md#openapiconnector) has every rule, and [examples/hello-openapi-client](../examples/hello-openapi-client/index.tess) is a service that calls another by its document.

## Running workflows on a schedule

A `ScheduleListener` starts workflows when it's time, rather than when a request arrives: a report every night, or a sync every 15 minutes. Think of it as your service's crontab. Each `Schedule` is one line of it: a cron expression that says when it is due, and the workflow or agent to run then.

```text
ScheduleListener(jobs)
  Config
    timezone = "Europe/Amsterdam"

  Schedules
    Schedule(daily-report)
      description = "Yesterday's sales, every weekday at 7"
      cron = "0 7 * * MON-FRI"

      Workflow(@send-sales-report)
        params
          day = {{ util.std.date.subtract(schedule.date, { days: 1 }) }}

    Schedule(weekly-digest)
      cron = "0 9 * * MON"
      Agent(@digest-writer)
        params
          week = {{ schedule.date }}
```

A schedule runs exactly one workflow or agent, written as in a handler, with `params` checked against its `Params`. A job of several steps is a workflow, which can run other workflows with `WorkflowStep`s. To try one, run [examples/hello-schedule](../examples/hello-schedule/index.tess) with `HEARTBEAT="* * * * * *"`, and watch its heartbeat every second.

> The schedule listener is a draft, described in [the proposal](proposals/schedule-listener.md).

### Cron expressions

`cron` has five fields: minute, hour, day of month, month and day of week. Put seconds first to make it six.

| Expression        | Due                                                              |
| ----------------- | ---------------------------------------------------------------- |
| `0 7 * * MON-FRI` | At 07:00, Monday to Friday                                       |
| `*/15 * * * *`    | Every 15 minutes                                                 |
| `0 9,17 * * *`    | At 09:00 and 17:00                                               |
| `0 0 L * *`       | At midnight on the last day of each month                        |
| `0 9 * * 1#1`     | At 09:00 on the first Monday of each month                       |
| `*/10 * * * * *`  | Every 10 seconds                                                 |
| `@daily`          | At midnight; also `@hourly`, `@weekly`, `@monthly` and `@yearly` |

When you give both a day of month and a day of week, either one makes the day due: `0 9 1 * MON` is due on the 1st, and on every Monday. The [Reference](reference.md#schedule) lists every field and value.

`cron`, `timezone` and `enabled` are evaluated when the service starts, so they can come from the config, such as `cron = {{ config.report_cron }}` with `report_cron = %env(REPORT_CRON, "0 7 * * *")%`. `tessere run` stops with an error that names the schedule and its line if a cron expression is invalid, such as one that is never due, or if a time zone is unknown. `tessere validate` doesn't check these yet.

### What a run knows

Each time a schedule is due, the listener runs it in an execution of its own, as it would a request, with `schedule` in scope:

| `schedule.` | What it holds                                                         |
| ----------- | --------------------------------------------------------------------- |
| `id`        | The schedule's id                                                     |
| `cron`      | Its cron expression                                                   |
| `timezone`  | The time zone it is read in                                           |
| `time`      | When the run was due, in UTC, such as `2026-11-23T06:00:00.000Z`      |
| `date`      | The day the run was due, in the schedule's time zone, as `YYYY-MM-DD` |

The listener's `Session` can read `schedule` too, such as `job = {{ schedule.id }}` below it.

A workflow can't read the clock, so give it the time as a parameter. Use `schedule.time` or `schedule.date`, which say when the run was due, not when it happened to start. That makes a run repeatable: to run a workflow again for a day that went wrong, call it with that day. For the day, use `schedule.date` rather than `schedule.time`, which is in UTC, where 00:30 in Amsterdam is still the day before, or read the time in the schedule's own time zone: `util.std.date.toPlainDate(schedule.time, schedule.timezone)`.

### Time zones

A schedule's times are wall-clock times in its `timezone`, or else the listener's `Config.timezone`, or else UTC. Name a zone as the IANA database does, such as `Europe/Amsterdam` or `America/New_York`.

On the days the clocks change:

- A **fixed time**, such as `30 2 * * *` or `0 9,17 * * *`, still runs once. When the clocks skip it, it runs at the first time after the gap. When they repeat it, it runs the first time.
- An **interval**, such as `*/15 * * * *`, doesn't run the times that the clocks skip, and runs the times that they repeat twice.

UTC has no daylight saving time, so use it for intervals that must not skip or repeat.

### Late and overlapping runs

A run never starts before its time. A run that starts late, such as after the host was suspended, runs once. The times that passed in the meantime aren't run, and neither are the times that passed while the service was stopped.

When a schedule is due while its last run is still going, it skips that time, and writes `run.skipped` to the log. With `overlap = "allow"`, the runs go side by side instead.

When the service stops, the listener lets the runs in flight finish for up to `Config.drainTimeout` milliseconds, 10000 by default.

### Outcomes of runs

Nobody waits for a scheduled run, so there is no responder. Instead, each run's outcome is written to the app log, as `run.completed`, `run.failed` or `run.skipped` ([ScheduleListener events](reference.md#schedulelistener-events)). Parameters that can't be mapped, or that the workflow rejects, fail the run too, since they come from your script: its `run.failed` has the reason `mapping` and the `error`, or `parameters` and the `problems`. A test of the schedule finds such a mistake before it runs ([Testing scripts](#testing-scripts)). Point your alerting at `run.failed`.

### Running schedules on several instances

Every instance of a service runs every schedule, so three replicas send a nightly report three times. Run a service with schedules on one instance, or turn the schedules off on the others with `enabled`:

```text
Config
  run_schedules = %env(RUN_SCHEDULES, "true")%

ScheduleListener(jobs)
  enabled = {{ config.run_schedules }}
  // ...
```

A single schedule can be turned off the same way, such as `enabled = {{ config.env === "PROD" }}`.

Workers are not instances: a service that runs on [several workers](#running-on-several-workers) runs its schedules in the first worker only, by itself, so each instance still runs each schedule once.

## Working with files

Two blocks work with files at run time: a `FilesystemListener` runs a workflow when a file is created, changed or deleted, and a `FilesystemConnector` reads and writes files for workflows. Each works in a **root**, a directory you choose anywhere on the host, such as a mounted volume or `/tmp`. It needn't have anything to do with your project's directory. Nothing they do can leave the root.

Files that belong to the project itself, such as a page or a prompt, are a different matter: see [Values from files](#values-from-files).

```text
Config
  orders_dir = %env(ORDERS_DIR, "/var/spool/orders")%

FilesystemConnector(files)
  Config
    root = {{ config.orders_dir }}

FilesystemListener(orders)
  Config
    root = {{ config.orders_dir }}

  Watchers
    Watcher(new-orders)
      paths = ["inbox/*.json"]
      on = ["created"]
      existing = true

      Workflow(@import-order)
        params
          path = {{ file.path }}
          name = {{ file.name }}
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

A watcher handles a change when its `paths` match the file, its `ignore` patterns don't, and its `on` takes the kind of change: `created`, `changed` or `deleted`, the first two by default. The first watcher that matches a change, in order, handles it by running its one workflow or agent, with `params` checked against its `Params`. A name that starts with a dot, as temporary files' do, is matched only by a pattern that names the dot.

A run reads the change as `file`:

| `file.`    | What it holds                                                                             |
| ---------- | ----------------------------------------------------------------------------------------- |
| `path`     | The file's path relative to the root, such as `inbox/a.json`                              |
| `name`     | Its name, such as `a.json`                                                                |
| `dir`      | Its directory relative to the root, such as `inbox`, or `.` for a file in the root itself |
| `ext`      | Its extension, with the dot, such as `.json`                                              |
| `event`    | `created`, `changed` or `deleted`                                                         |
| `watcher`  | The id of the watcher that handles it                                                     |
| `size`     | Its size in bytes, unless it was deleted                                                  |
| `modified` | When it was last modified, unless it was deleted                                          |
| `time`     | When the listener saw the change                                                          |

The listener's `Session` can read `file` too, such as `file = {{ file.path }}` below it. The listener doesn't read the file itself. Your workflow reads it, if it needs to, with a connector that has the same root, which takes `file.path` as it is.

How changes are handled:

- **A file that is still being written**, such as a large upload, isn't handled until its size has stayed the same for `Config.settle` milliseconds, 2000 by default. A file that a program writes under another name and then renames into place, as the connector does, is complete as soon as it appears. When every program that writes to the directory does that, `settle = 0` handles files at once.
- **The changes to one file** are handled one after another, and a waiting `changed` absorbs the next. At most `Config.concurrency` runs happen at once, 4 by default.
- **A move** is `deleted` at the old path and `created` at the new one, each for the watchers that match it. A file moved to where nothing is watched is only `deleted`.
- **After a run** the file is still where it was. The listener doesn't move or delete it, and doesn't try a failed run again. Move the file out of the inbox as the workflow's last step. A file whose run failed then stays in the inbox, where `existing = true` picks it up at the next start: fix the cause, and restart. A workflow can't catch a failed step, so it can't move a bad file to an error folder itself; check what can be checked with `stat` and a `condition` first.
- **When the service stops**, the changes that were still waiting for their turn are dropped, and their files are handled after a restart only by a watcher with `existing = true`.
- **Links** aren't followed: nothing outside the root is seen.
- **Changes made while the service is stopped** aren't seen. With `existing = true`, the files that are there when the service starts count as `created`. A workflow that moves each file out of the inbox once it has handled it, such as to `done/`, makes an inbox that survives restarts.
- **Don't write where you watch.** A workflow that writes into the paths of its own watcher starts itself again. Watch `inbox/`, and write to `outbox/`.
- **Network shares** mounted over NFS or SMB, and directories that Docker Desktop shares from your machine, often send no notifications of changes. Set `Config.poll = 1000` to look at the files every second instead.

As with a schedule, nobody waits for the run, so each change ends with an event in the app log: `run.completed` or `run.failed` ([FilesystemListener events](reference.md#filesystemlistener-events)). As for a schedule, parameters that can't be mapped, or that the workflow rejects, are a mistake in your script, and fail the run.

### Reading and writing files

A `ConnectorStep`'s `options` name the `operation` and give its arguments, with paths relative to the root:

```text
ConnectorStep(order)
  connector = @files
  options
    operation = "read"
    path = {{ params.path }}
    format = "json"

ConnectorStep(receipt)
  connector = @files
  options
    operation = "write"
    path = {{ `outbox/${params.name}` }}
    content = {{ ({ order: state.order.content.id }) }}

ConnectorStep(archive)
  connector = @files
  options
    operation = "move"
    from = {{ params.path }}
    to = {{ `done/${params.name}` }}
```

The operations are `read`, `write`, `list`, `stat`, `move`, `copy`, `delete` and `mkdir`. Two of them have behavior worth knowing:

- A **read** gives the file's `content` as text. With `format = "json"` it gives the data the JSON holds, and with `format = "base64"` it gives Base64.
- A **write** writes a string as text, and anything else as JSON. It replaces the file, unless `mode = "create"`, which fails if the file exists, or `mode = "append"`. It also creates the directories the file needs.

Writes, copies and moves are atomic, except for appends: a reader, such as a listener, sees the whole file or none of it.

A step that fails ends the workflow, and a workflow can't catch the failure. So a question about a file is answered rather than failed: `stat` gives `exists: false` for a file that isn't there, and `delete` gives `deleted: false`. Ask first, and put a condition on the steps that need the file:

```text
ConnectorStep(existing)
  connector = @files
  options
    operation = "stat"
    path = {{ `outbox/${params.name}` }}

ConnectorStep(receipt)
  condition = {{ state.existing.exists }}
  connector = @files
  options
    operation = "read"
    path = {{ `outbox/${params.name}` }}
    format = "json"
```

`list` stores the entries of a directory that match a pattern, in order of name, and fails if the directory isn't there, so ask with `stat` first for a directory that the service creates as it goes, as `outbox` above. `copy` and `move` take the file's new path, with its name. `delete` and `mkdir` answer rather than fail when there is nothing to do.

At `debug`, the workflow's log holds what a step stored, a file's `content` included: give a `read` step a `Result` that marks it `sensitive` to keep it out. The [Reference](reference.md#filesystemconnector) lists every operation, argument and error code. To test a workflow that works with files, mock the connector; to test a watcher, send its listener a change ([Testing a listener](testing.md#testing-a-listener)).

### The root and its sandbox

A path is relative to the root, and can never leave it. A path that is absolute, such as `/etc/passwd`, that goes up out of the root with `..`, or that leads out of the root through a link fails the step with `FS_OUTSIDE_ROOT`. A path with any other `..` part, or with a `\`, is refused as an invalid path (`FS_INVALID_REQUEST`). The app log records every refusal as `call.refused`, at `warn`. So it is safe to build a path from a name that comes from a request, a file or a model. Check a name that a client sends with a [validator](#validators) too, such as with a `pattern`, so that a mistake is answered with 400 rather than 500.

The root must exist when the service starts, so that a mistake in a mounted path stops the service, rather than files being written inside the container. For a directory the service owns, such as one under `/tmp`, `createRoot = true` creates the root instead. `readOnly = true` makes a connector that can only read, list and inspect.

The sandbox protects against bad paths. It doesn't protect against your script, which chooses the root, or against another program that can change the directories inside the root while the service works in it. Give such programs no write access to the root.

### Watching files on several instances

Every instance of a service that watches a shared directory sees every change, so each instance handles each file. Watch on one instance, and turn the listener off on the others with `enabled = {{ config.watch_files }}`, as for [schedules](#running-schedules-on-several-instances). The instances that don't watch still need the root to exist, or they don't start. A service on [several workers](#running-on-several-workers) watches in its first worker only, by itself.

## Working with a database

A `PostgresConnector` reads and writes a PostgreSQL database whose tables already exist, and a `MysqlConnector` a MySQL database, as [MySQL](#mysql) describes. Neither creates or changes tables: each runs the statements you write, against the database as it is. This section uses Postgres; what it says holds for MySQL too, except where [MySQL](#mysql) says otherwise. A `MongodbConnector` reads and writes the documents of a MongoDB database, with documents where these have SQL, as [MongoDB](#mongodb) describes.

```text
Config
  pg
    host = %env(PG_HOST, "localhost")%
    user = %env(PG_USER, "shop")%
    password = %secret(PG_PASSWORD)%

PostgresConnector(shop)
  Config
    host = {{ config.pg.host }}
    database = "shop"
    user = {{ config.pg.user }}
    password = {{ config.pg.password }}

  Queries
    Query(order-by-id)
      sql = "SELECT id, status, total, customer_id FROM orders WHERE id = :id"

    Query(monthly-sales)
      sql = %file("sql/monthly-sales.sql")%
```

`Queries` holds the statements that steps run by name. Each `Query` has an id, and its `sql`: a string, or a file of the project read with `%file(...)%`, which suits a statement that spans lines.

To try it, start the database of [examples/hello-postgres](../examples/hello-postgres/index.tess) with its [compose.yaml](../examples/hello-postgres/compose.yaml), which creates the tables, a role for the service and rows to read, and run the example: its comment says how.

### Running a statement

A `ConnectorStep` names one of its connector's queries, or gives SQL of its own, and gives the values of the statement's parameters in `params`:

```text
Steps
  ConnectorStep(order)
    connector = @shop
    options
      query = @order-by-id
      params
        id = {{ params.id }}

  ConnectorStep(customer)
    condition = {{ state.order.row !== null }}
    connector = @shop
    options
      sql = "SELECT name, email FROM customers WHERE id = :id"
      params
        id = {{ state.order.row.customer_id }}
```

`query = @order-by-id` refers to a query of the step's own connector, and `tessere validate` checks that `shop` has one with that id. Put SQL that several steps run, or that should be checked when the service starts, in a `Query`; SQL that one step runs can stay in the step.

A parameter is written `:name` in the SQL, and `params` gives its value under the same name. `params` must give exactly the names the SQL uses, so a misspelt name fails the step rather than running the statement without it. `null` is SQL's `NULL`. A value that is `undefined`, such as an optional parameter that wasn't given, fails the step, so write it `{{ params.status ?? null }}`. Where Postgres can't tell a parameter's type, cast it: `WHERE :status::text IS NULL OR status = :status`.

### What a step stores

A step stores `rows`, the rows the statement returned as objects keyed by column name; `rowCount`, the rows it returned or changed; and `row`, the first row, or `null` when there is none. So a lookup reads `state.order.row.status`, and the steps after it check `state.order.row !== null`: finding nothing is an answer, not a failure.

Values are JSON data. A `numeric` or `bigint` is a number when the number is exact, and fails the step otherwise, rather than be rounded; cast it to text in the SQL, as `total::text`, to get its digits. A `timestamptz` is ISO 8601 in UTC, a `jsonb` is the data it holds, and a `bytea` is Base64. The [Reference](reference.md#postgresconnector) lists every type.

A step gets at most 1000 rows, or the connector's `maxRows`, and fails if a statement gives more, since its value is held in memory and logged. Read a large result in pages, with `LIMIT`, or let the database do the work, as with `GROUP BY`.

### Writing

A write is a statement like any other. `RETURNING` gives back what the database filled in:

```text
ConnectorStep(new_order)
  connector = @shop
  options
    sql = "INSERT INTO orders (customer_id, total) VALUES (:customer, :total) RETURNING id"
    params
      customer = {{ params.customer }}
      total = {{ params.total }}
```

Each step runs in a transaction of its own, which is committed only once its rows are read. So a step that fails has changed nothing. A text with several statements, separated by `;`, runs them in that one transaction: they all happen, or none does, and the step stores the last one's result.

A workflow can't catch a step that fails yet, so ask the database for an answer instead, where you can. An insert that may clash with a row that exists says what to do then, and gives `row = null` when it inserted nothing:

```sql
INSERT INTO subscribers (email) VALUES (:email)
ON CONFLICT (email) DO NOTHING
RETURNING id
```

### Why data can't change a statement

SQL injection happens when a value from outside, such as a request's parameter, becomes part of a statement's text. That can't happen here:

- A query's `sql`, and a step's, is a string or a file of the project. It can't be an expression: `tessere validate` refuses `sql = {{ ... }}`, and a template such as `"... {{ params.id }}"`, with `DSL_NOT_ALLOWED`.
- The values in `params` are sent to Postgres apart from the SQL, never written into it.

What a statement may do is still up to you, and to the database role the connector uses. Give the role only the privileges the service needs, and set `readOnly = true` for a connector that only reads: the database then refuses its writes.

### When the service starts

When the service starts, Postgres checks every statement of every `Query` against the database, without running it. A misspelt table or column stops the service from starting, with an error that names the query and the line and column in its SQL. A statement that isn't a `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `MERGE` or `VALUES`, such as `CREATE TABLE`, is refused the same way. SQL in a step is checked the first time the step runs.

The check needs the database. To start a service before its database is up, set `verify = false`: each query is then checked the first time it runs.

A step that fails has an error code, such as `PG_CONSTRAINT` for a unique or foreign key that refused a change, or `PG_CONNECTION` for a database that can't be reached. Its message never holds the value of a row or a parameter. `retryCount` tries an operation again, but only when it can't have changed anything: a connection that couldn't be had, or a conflict with another transaction that Postgres rolled back. The [Reference](reference.md#postgresconnector) lists the settings, the codes and the events.

### MySQL

A `MysqlConnector` is written as a `PostgresConnector` is, for MySQL 8.0 or later, with the same `Config`, `Queries` and `options`, and the same guarantees: SQL that is never an expression, values sent apart from it, statements checked when the service starts, and a step that fails having changed nothing.

```text
MysqlConnector(loyalty)
  Config
    host = {{ config.mysql.host }}
    database = "loyalty"
    user = {{ config.mysql.user }}
    password = {{ config.mysql.password }}
    ssl = "require"

  Queries
    Query(add-account)
      sql = "INSERT INTO accounts (customer_id) VALUES (:customer); SELECT id, points FROM accounts WHERE id = LAST_INSERT_ID()"
```

Where MySQL differs:

- **It needs TLS.** Set `ssl = "require"`, also for a local server, or `ssl = "verify"` to check the server's certificate too. Without it, MySQL 8 refuses a user who hasn't signed in over TLS since the server started, so a service can work in development and fail after the server restarts.
- **No `RETURNING`.** A step stores `insertId` beside its rows, the id the statement gave a row it inserted. To read the row back, a second statement selects it by `LAST_INSERT_ID()`, as above: both run in one transaction, and the step stores the last one's rows. For a write, `rowCount` counts the rows it matched.
- **Only statements that read and write rows.** MySQL commits a statement that changes a table on its own, so the connector runs only `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `WITH`, `VALUES` and `TABLE`, and refuses anything else before it is sent.
- **No arrays.** A list is sent as JSON, so to match one of a list, write `id MEMBER OF (CAST(:ids AS JSON))`.
- **Booleans** are `TINYINT(1)` in MySQL, and give `0` or `1`. A `TIMESTAMP` is ISO 8601 in UTC; a `DATETIME` has no time zone, and is given without one.
- **Error codes** start with `MYSQL_`, such as `MYSQL_CONSTRAINT`, and give MySQL's error number, `errno`.

To try it, start the database of [examples/hello-mysql](../examples/hello-mysql/index.tess) with its [compose.yaml](../examples/hello-mysql/compose.yaml), and run the example. The [Reference](reference.md#mysqlconnector) lists everything that differs.

> The MySQL connector is a draft, described in [its proposal](proposals/mysql.md).

### MongoDB

A `MongodbConnector` reads and writes the documents of a MongoDB database. It keeps the guarantees of the SQL connectors, with documents where they have SQL: the documents of an operation are written in the script and are never an expression, and the values a run gives are parameters, which MongoDB can only read as values.

```text
Config
  mongodb
    uri = %secret(MONGODB_URI)%

MongodbConnector(shop)
  Config
    uri = {{ config.mongodb.uri }}
    database = "shop"

  Queries
    Query(order-by-id)
      collection = "orders"
      operation = "find"
      filter
        _id
          "$oid" = ":id"

    Query(cancel-order)
      collection = "orders"
      operation = "updateOne"
      filter
        _id
          "$oid" = ":id"
        status = "open"
      update
        "$set"
          status = "cancelled"
```

A query names its collection, its operation, such as `find`, `aggregate`, `insertOne` or `updateMany`, and the documents the operation takes: a `filter` for both of these, and an `update` for the second. A document is an object of the script, and a key that starts with `$`, as MongoDB's operators do, is quoted. A long pipeline can live in a file of the project, as `pipeline = %json("queries/sales.json")%`. A uri can hold the password it signs in with, so it is a secret as a whole; or give `user` and `password` as settings of their own.

A step runs one of the queries, or an operation of its own, as it runs SQL:

```text
ConnectorStep(orders)
  connector = @shop
  options
    collection = "orders"
    operation = "find"
    filter
      customer = ":customer"
    sort
      _id = -1
    limit = 20
    params
      customer = {{ params.customer }}
```

**Parameters.** A value the run gives is written where it goes, as the whole string `":customer"`, and given in `params` under that name. As for SQL, `params` gives exactly the names the documents use, and an optional value is written `{{ params.status ?? null }}`. JSON has no ObjectId, date or decimal, so the document says which type a value is: `{ "$oid" = ":id" }` takes the 24 hexadecimal digits of an ObjectId, `{ "$date" = ":at" }` ISO 8601 text such as `"2026-11-23T10:00:00Z"`, and `{ "$numberDecimal" = ":total" }` a number. These are MongoDB's own Extended JSON.

**What a step stores.** `documents`, the documents found; `document`, the first, or `null`; `count`, how many it found, counted, inserted, matched or deleted; and `insertedIds` and `insertedId`, the `_id` of each document it inserted. An ObjectId is given as its hexadecimal digits, a date as ISO 8601 in UTC, and a decimal as a number when the number is exact. A lookup that finds nothing gives `document = null`, and an update that matches nothing `count = 0`: answers, not failures. A step gets at most 1000 documents, or the connector's `maxDocuments`.

**Why a value stays a value.** NoSQL injection is a value from outside that MongoDB reads as more than a value: a request whose email is `{ "$ne": null }` matches every customer, and in an aggregation expression the text `"$status"` is a field. The connector rules both out. A value that holds a key starting with `$` is refused, wherever it goes. In an expression, such as in `$expr` or a projection, a parameter is sent inside `$literal`, so that it is only ever text or data. And a parameter can't stand where MongoDB reads names or conditions, such as a whole filter, a sort, or what `$set` holds: names come from the script, as they do in SQL.

**When the service starts**, the connector checks that the collection of every query exists, since MongoDB makes a misspelt collection on the first insert into it rather than say so. An operation of a step's own has its collection checked the first time it runs. `verify = false` skips the checks.

Where MongoDB differs from the SQL connectors:

- **No transactions.** Each operation is one command of MongoDB's. A change to one document happens all at once or not at all, but an `updateMany` or `insertMany` that fails part way has made some of its changes.
- **No foreign keys.** A workflow that needs a document to exist looks it up first, as the workflow of `hello-mongodb` that adds an order does.
- **No `RETURNING`.** `findOneAndUpdate` changes one document and gives it back, as it is after the change.
- **`readOnly`** is the connector's own: it refuses every write before anything is sent. Give the service's user only the roles it needs too, such as `read`.
- **Error codes** start with `MONGODB_`, such as `MONGODB_CONSTRAINT` for a unique index that refused a document, and give MongoDB's number and name for the error, `serverCode` and `codeName`.

To try it, start the database of [examples/hello-mongodb](../examples/hello-mongodb/index.tess) with its [compose.yaml](../examples/hello-mongodb/compose.yaml), and run the example. The [Reference](reference.md#mongodbconnector) lists every operation, setting and code.

> The MongoDB connector is a draft, described in [its proposal](proposals/mongodb.md).

## Working with a graph

[Neo4j](https://neo4j.com) keeps data as a **graph**: **nodes**, such as customers and products, with **labels**, as `Customer`, and **properties**; and **relationships** between them, such as a customer who `BOUGHT` a product, which have a type and properties of their own. Its query language, **Cypher**, follows relationships as patterns, `(c:Customer)-[:BOUGHT]->(p:Product)`, so a question that crosses many of them, such as what the customers who bought what you bought also bought, is one query.

A `Neo4jConnector` runs Cypher against Neo4j 5 or later, or Aura. Like a database connector, it names the graph, and holds the queries the service runs:

```text
Config
  neo4j
    uri = %env(NEO4J_URI, "neo4j://localhost:7687")%
    user = %env(NEO4J_USER, "neo4j")%
    password = %secret(NEO4J_PASSWORD)%

Neo4jConnector(graph)
  Config
    uri = {{ config.neo4j.uri }}
    user = {{ config.neo4j.user }}
    password = {{ config.neo4j.password }}

  Queries
    Query(customer)
      cypher = "MATCH (c:Customer {id: $id}) RETURN c.id AS id, c.name AS name"

    Query(also-bought)
      cypher = %file("cypher/also-bought.cypher")%
```

The `uri` is `neo4j://host:7687`, which finds the members of a cluster and shares the queries among them, or `bolt://host:7687` for one server; Aura's URIs, `neo4j+s://`, use TLS. When the service starts, Neo4j checks every query, so a misspelt clause, or a Neo4j it can't reach, stops the service; `verify = false` skips that.

To try it, run [examples/hello-neo4j](../examples/hello-neo4j/index.tess). Its Compose file starts a Neo4j with a shop's customers, products and purchases, and the service reads them, records purchases, and has an assistant that suggests products.

### Running a query

A `ConnectorStep` runs one query: one of its connector's, by `query`, or Cypher of its own, by `cypher`, with the values of its parameters in `params`:

```text
ConnectorStep(suggestions)
  connector = @graph
  options
    query = @also-bought
    params
      customer = {{ params.customer }}
      limit = 5

ConnectorStep(orders)
  connector = @graph
  options
    cypher = "MATCH (:Customer {id: $customer})-[:PLACED]->(o:Order) RETURN o.id AS id, o.total AS total ORDER BY o.placedAt DESC LIMIT 20"
    params
      customer = {{ params.customer }}
```

A parameter is written `$name`, as in Neo4j's own tools, and `params` gives exactly the names the query uses. The Cypher is written in the script, never an expression, and the values go to Neo4j apart from it, so data can't change a query, nor choose a label or a relationship type: `$(...)`, which takes a label from a value, is refused, as are `LOAD CSV` and `CALL { ... } IN TRANSACTIONS`. A query reads and writes as it needs, in one transaction, so `MERGE` and `SET` in one query make several related changes at once.

### What a step stores

A step stores `rows`, each record as an object keyed by the names its `RETURN` gives; `rowCount`; `row`, the first record or `null`; and `counters`, what the query changed, such as `relationshipsCreated`. Neo4j's values become JSON: an integer a number, a node `{ elementId, labels, properties }`, a relationship `{ elementId, type, start, end, properties }`, a path `{ nodes, relationships }`, and a date or a time ISO 8601 text with its offset. An integer beyond 2^53 fails the step with `NEO4J_UNSAFE_NUMBER`, rather than be rounded; return it with `toString()`. Return the properties you need, `RETURN c.name AS name`, rather than whole nodes, so that a workflow's `Result` can say what it gives.

### A graph for an agent

An agent's tools are the service's workflows, so a workflow that runs one of the connector's queries is a tool whose every call reads the graph as the script says. The agent binds what the model mustn't choose, such as the customer it serves:

```text
Agent(shop-assistant)
  model = @claude
  prompt = {{ params.question }}

  Params
    customer: string
    question: string

  Result
    answer: string

  Tools
    Workflow(@suggestions)
      description = "Products this customer may like. Call it when they ask for ideas."
      params
        customer = {{ params.customer }}
```

The model neither sees nor chooses `customer`, and can't write Cypher: whatever a message asks, the query reads the graph from this customer, and follows its path through customers and products in one call.

### When a query fails

- **Timeouts.** Each attempt of a query may take `timeout` milliseconds, 30000 if not given, the wait for a connection included, and Neo4j is told to stop the transaction when the time is up.
- **Retries.** With `retryCount`, a query that Neo4j rolled back as transient, such as a deadlock, or whose connection was lost before it committed, is tried again after `retryDelay` milliseconds. A write whose commit may have happened is never tried again.
- **`readOnly`** refuses every query that writes, before it is sent, and runs the others as reads. Give the service's user only the privileges it needs too.
- **Error codes** start with `NEO4J_`, such as `NEO4J_CONSTRAINT` for a property that must be unique, and give Neo4j's code, such as `Neo.ClientError.Schema.ConstraintValidationFailed`, as `neo4jCode`. No value of a parameter or a record is ever in an event, and a value Neo4j quotes in a message is written `'…'`.

## Working with Redis

[Redis](https://redis.io) keeps data in memory, by **key**: a text, a counter, or a structure, such as a **hash** of fields and values, a **list**, a **set**, a **sorted set** of members in order of their score, or a **stream** of entries. A key can expire, after its time to live. Services use it for what must be quick, or kept for a little while: carts, sessions, caches, counters, locks and leaderboards.

A `RedisConnector` runs one Redis command for each step that uses it, on Redis 6.2 or later, or a server that speaks its protocol, such as Valkey. The connector names the server, and `keyPrefix` puts every key of the connector under one prefix:

```text
Config
  redis
    url = %env(REDIS_URL, "redis://127.0.0.1:6379")%
    password = %secret(REDIS_PASSWORD)%

RedisConnector(cache)
  Config
    url = {{ config.redis.url }}
    password = {{ config.redis.password }}
    keyPrefix = "shop:"
```

The `url` is `redis://host:6379`, or `rediss://host:6380` for TLS, with the number of a database as its path, such as `/2`. It can hold the user and password it signs in with, and is then a secret as a whole; or give `user` and `password` as settings of their own. When the service starts, the connector connects, signs in and sends `PING`, so that a server it can't reach, or a wrong password, stops the service; `verify = false` skips that.

To try it, run [examples/hello-redis](../examples/hello-redis/index.tess). Its Compose file starts a Redis with a user for the service, which keeps a shop's carts, counts the products put in carts in a sorted set, and adds the orders placed to a stream.

> The Redis connector is a draft, described in [its proposal](proposals/redis.md). There is no Redis listener yet: a workflow can't wait for the entries of a stream, or the messages of a channel.

### Running a command

A step names its command, as Redis names it, its key, and what the command takes. A customer's cart is a hash of products and their quantities, kept for a day after it last changed:

```text
ConnectorStep(add)
  connector = @cache
  options
    command = "HINCRBY"
    key = ["cart", {{ params.customer }}]
    field = {{ params.product }}
    by = {{ params.quantity }}

ConnectorStep(keep)
  connector = @cache
  options
    command = "PEXPIRE"
    key = ["cart", {{ params.customer }}]
    ttl = 86400000
```

The connector runs 37 commands, of strings, counters, expiry, hashes, lists, sets, sorted sets, Pub/Sub and streams, such as `GET`, `SET`, `DEL`, `INCRBY`, `HGETALL`, `HSET`, `LPUSH`, `LRANGE`, `SADD`, `ZADD`, `ZRANGE`, `PUBLISH` and `XADD`: the [Reference](reference.md#redisconnector) lists what each takes and gives. Times are milliseconds, as `ttl` is. `condition = "NX"` sets a key, or adds a member, only if it isn't there yet, and `"XX"` only if it is. No command of the connector waits for data, as `BLPOP` does, runs code, as `EVAL` does, or reaches every key or the server, as `KEYS` and `FLUSHALL` do. The command, and the options that change what it does, `condition`, `reverse`, `withScores` and `format`, are written in the script, never as an expression, and `tessere validate` checks them.

**Keys.** A key is a text written in the script, as `key = "popular"`, or a list of parts, as `key = ["cart", {{ params.customer }}]`, which the connector joins with `:`, after `keyPrefix`: the key of customer `ann` is `shop:cart:ann`. Each part may be an expression, but the list is written in the script, so a key keeps its shape. In a part a run gives, `:` is written `%3A`, and `%` `%25`, so that customer `ann:orders` has the key `shop:cart:ann%3Aorders`, never one of another shape. A part is a text that isn't empty, or a number. `PUBLISH` takes a `channel`, written as a key is, without `keyPrefix`.

**Values.** Each value a run gives is one argument of the command, never a key, an option or a command, so data can't change what a command does. Redis keeps text: with `format = "text"`, the default, a value is a text, a number or a boolean, and what Redis gives back is text, so a quantity kept with `HINCRBY` and read with `HGETALL` is `"2"`. With `format = "json"`, a value can be any data, which the connector writes as its JSON and reads back as the data it was:

```text
ConnectorStep(remember)
  connector = @cache
  options
    command = "SET"
    key = ["session", {{ params.session }}]
    value = {{ params.user }}
    ttl = 1800000
    format = "json"
```

### What a step stores

A step stores `value`, Redis's answer: a value, as `format` says; a number, for a count, a length, a counter, a time or a score; `true` or `false`, for `SET`, `PEXPIRE`, `PERSIST`, `HEXISTS` and `SISMEMBER`; a list, for `HMGET`, `LRANGE`, `SMEMBERS` and `ZRANGE`; an object, for `HGETALL`; and the id of the entry, for `XADD`. A key that isn't there gives `null`, `0` or `{}`, as Redis says, and a `SET` with `condition = "NX"` of a key that exists gives `false`: answers, not failures. That is how a workflow takes a lock, or does something once:

```text
ConnectorStep(lock)
  connector = @cache
  options
    command = "SET"
    key = ["checkout", {{ params.customer }}]
    value = "locked"
    ttl = 10000
    condition = "NX"

HaltStep(busy)
  condition = {{ state.lock.value === false }}
  resolver = {{ ({ placed: false }) }}
```

A step gets at most 1000 items, in a list or an object, or the connector's `maxItems`, and fails with `REDIS_TOO_MANY_ITEMS` beyond them.

### When a command fails

- **Timeouts.** Each attempt of a command may take `timeout` milliseconds, 30000 if not given, the wait for a connection included. When the connection is lost, the connector connects again by itself, and says so in the system log.
- **Retries.** With `retryCount`, a command that failed in a way that is safe to repeat is tried again, after `retryDelay` milliseconds: one that never reached Redis, or that Redis refused while it was loading or busy, and one that only reads, after a lost connection or a timeout. A write that Redis may have run is never tried again, so that `INCRBY` doesn't count twice.
- **`readOnly`** refuses every command that writes, before anything is sent. Give the service's user only the keys and commands it needs too, with Redis's ACLs, as the Compose file of `hello-redis` does.
- **Error codes** start with `REDIS_`, such as `REDIS_WRONG_TYPE` for a key that holds another type, and give Redis's word for the error, such as `WRONGTYPE`, as `redisError`. No key or value is ever in a message or an event.

## Working with Kafka

[Apache Kafka](https://kafka.apache.org) keeps streams of messages, in **topics**, for any number of services to read. A topic is split into **partitions**, each an ordered log: Kafka appends a message to one partition, at its next **offset**, and keeps it until the topic's retention ends, whether anyone has read it or not. A message has a **key**, a **value** and **headers**. Its key decides its partition, so the messages with one key, such as those of one order, stay in the order they were sent.

Two blocks work with Kafka: a `KafkaConnector` sends messages for workflows, and a `KafkaListener` runs a workflow for each message of the topics it reads. Both take the same settings to connect:

```text
Config
  kafka
    brokers = %env(KAFKA_BROKERS, "localhost:9092")%

KafkaConnector(shop-events)
  Config
    brokers = {{ config.kafka.brokers }}

KafkaListener(fulfilment)
  Config
    brokers = {{ config.kafka.brokers }}
    groupId = "fulfilment"

  Routes
    Route(placed)
      topic = "shop.orders"

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
```

To try them, run [examples/hello-kafka](../examples/hello-kafka/index.tess). Its Compose file starts a Kafka of one broker, with the example's topics, and the service takes orders over HTTP, sends each to a topic, and fulfils it as it reads it back.

> The Kafka listener and connector are drafts, described in [the proposal](proposals/kafka.md).

### Connecting to Kafka

`brokers` names one broker or more, as `host:port`, from which the client finds the rest of the cluster: a list, or a text with commas between them, as an environment variable holds them. A Kafka on your machine, such as the example's, needs nothing else. A cluster that encrypts its connections, or asks who you are, takes more:

```text
Config
  kafka
    brokers = %env(KAFKA_BROKERS)%
    user = %env(KAFKA_USER)%
    password = %secret(KAFKA_PASSWORD)%

KafkaConnector(shop-events)
  Config
    brokers = {{ config.kafka.brokers }}
    ssl = "verify"
    sasl = "scram-sha-512"
    user = {{ config.kafka.user }}
    password = {{ config.kafka.password }}
```

`ssl = "verify"` encrypts, and checks the brokers' certificates against the authorities Node.js trusts, or the one `sslCa` gives; `require` encrypts without checking them, as a test cluster with a certificate of its own may need. `sasl` signs in with `user` and `password`, as the cluster asks: `plain`, `scram-sha-256` or `scram-sha-512`. Brokers that know their clients by certificate take `sslCert` and `sslKey`. [Connecting to Kafka](reference.md#connecting-to-kafka) in the Reference lists the settings, and the mistakes that stop the service from starting.

Kafka's client is native code, which npm installs with a script of the client's own; [Installing Tessere](#installing-tessere) says how to let it run.

### Sending messages

A `ConnectorStep` gives the topic and the message in its `options`:

```text
ConnectorStep(placed)
  connector = @shop-events
  options
    topic = "shop.orders"
    key = {{ params.orderId }}
    value
      orderId = {{ params.orderId }}
      items = {{ params.items }}
    headers
      type = "OrderPlaced"
      correlation-id = {{ params.correlationId }}
```

The value is sent as its JSON, unless `format` says `text`, for a text sent as it is, or `base64`, for bytes given in Base64. The key is sent as text, unless `keyFormat` says otherwise. The key keeps messages in order: Kafka puts the messages with one key in one partition, the one Kafka's Java client would choose, so a service written in another language reads them in the order they were sent. A message without a key goes to any partition. With `messages`, a list of messages, each with its own `value`, `key` and `headers`, one step sends several to its topic at once.

The step stores where Kafka wrote the message: its `partition` and `offset`. When it completes, Kafka has the message: every replica that must have it has it, and it was written once, even if the client had to send it again. A step that fails didn't send its message, except one that fails with `KAFKA_TIMEOUT`: whether Kafka has its message isn't known, so the connector doesn't try it again for you. The connector never creates a topic, so a step that sends to one that doesn't exist fails with `KAFKA_UNKNOWN_TOPIC`. Create topics with Kafka's own tools, as the example's Compose file does.

### Reading messages

A `KafkaListener` is a member of a **consumer group**, which its `groupId` names. Kafka gives each partition of the group's topics to one member of the group, and keeps, for each partition, the offset up to which the group has handled it: its **committed offset**. So every instance of a service shares the work, and a service that restarts goes on where it left off. A new group starts with the messages that come next, and goes on from there after a restart, even if it has handled none yet. With `startFrom = "earliest"`, it starts with the oldest Kafka holds.

Each `Route` reads a topic. The first route of a message's topic whose `condition` holds takes the message, and runs its workflow or agent, with `params` from the message:

```text
KafkaListener(fulfilment)
  Config
    brokers = {{ config.kafka.brokers }}
    groupId = "fulfilment"

  Session
    correlationId = {{ message.headers["correlation-id"] }}

  Routes
    Route(placed)
      topic = "shop.orders"
      condition = {{ message.headers.type === "OrderPlaced" }}

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
          items = {{ message.value.items }}

    Route(cancelled)
      topic = "shop.orders"
      condition = {{ message.headers.type === "OrderCancelled" }}

      Workflow(@stop-fulfilment)
        params
          orderId = {{ message.key }}
```

A run reads the message as `message`: its `topic`, `partition`, `offset`, `key`, `value`, `headers` and `timestamp`. Its value is read as JSON, unless its route's `format` says `text` or `base64`, and its key as text. A message that no route takes is skipped. Nobody waits for a run, so each message ends with an event in the app log: `message.completed`, `message.rejected` or `message.failed`, or `message.skipped`, at `debug`.

How messages are handled:

- **In order, partition by partition.** The messages of a partition are handled one after another, and up to `Config.concurrency` at once, 10 by default, each of a different partition. A topic with more partitions spreads its messages over more runs, and more instances.
- **At least once.** The listener commits a message's offset only once it has handled the message, so no message is lost, but one can be handled twice: after a crash, or when the group gave its partition to another member, or the service stopped, while it was still running. Make the workflow safe to run twice for the same message, by keying what it does on an id the message holds, such as the order's, or on `message.topic`, `message.partition` and `message.offset`.
- **When partitions move** to another member, as when an instance starts or stops, the listener lets the runs of the partitions it gives up finish, for up to `Config.drainTimeout` milliseconds, 10000 by default, and commits them before they go. It does the same when the service stops. The message of a run that takes longer is handled again, even if the run completes.

### When a message can't be handled

A message can go wrong in two ways. Its run can fail, as when a database is down, and running it again may work. Or it can be **rejected**: its value isn't JSON, its parameters don't fit the workflow's `Params`, and so on, so running it again would only fail again. A route's `onFailure` says what happens then:

- **`retry`**, the default, loses nothing. A run that fails runs again after a second, then two, four and so on, up to a minute (`retryDelay`, `maxRetryDelay`), until it completes, while the messages after it in its partition wait. A rejected message stops its partition: the listener's other partitions go on, but this one waits until the script handles the message, or someone moves the group's offset past it with Kafka's tools.
- **`skip`** runs a message that failed again, up to `retryCount` times, 3 by default, and then gives it up, as it gives up a rejected message at once.
- **`dead-letter`** does the same, but first sends the message to the topic `deadLetter` names, as it came, with headers that say where it came from and why, such as `tessere.original.topic`, `tessere.reason` and `tessere.error`. Someone can then look into it, and send it back once its cause is fixed.

```text
Route(placed)
  topic = "shop.orders"
  condition = {{ message.headers.type === "OrderPlaced" }}
  onFailure = "dead-letter"
  retryCount = 2
  deadLetter = "shop.orders.dead"
  …
```

`retry` suits messages that must be handled in order, and whose failures pass, such as a database that restarts. `dead-letter` suits messages that can be handled one by one, so that one bad message doesn't hold up the rest. The app log says what happens to each message: a `message.retried` at `warn` for each run that runs again, and a `message.rejected` or `message.failed` at `error` for a message that stops its partition or is given up ([KafkaListener events](reference.md#kafkalistener-events)).

To test a workflow that sends messages, mock its connector. To test a route, send its listener a message, which runs the route once and says what the listener would do next, without a Kafka ([Testing a listener](testing.md#testing-a-listener)).

### Reading topics on several instances

Every instance of a service runs its `KafkaListener`, and so does every one of its [workers](#running-on-several-workers). Each is a member of the same group, so Kafka shares the partitions between them: unlike a schedule or a watched directory, nothing needs turning off. A topic with fewer partitions than its group has members leaves the members beyond them idle. Give each `KafkaListener` a `groupId` of its own: two listeners in one group share the messages of their topics, rather than each reading all of them.

## Working with AMQP brokers

A message broker, such as [RabbitMQ](https://www.rabbitmq.com) or [Apache ActiveMQ](https://activemq.apache.org), takes the messages that services send, and keeps them in **queues** until a service that reads the queue has handled them. Unlike a Kafka topic, a queue gives each message to one of its **consumers**, and deletes it once that consumer has handled it: what a queue holds is the work still to do. A broker routes a message on its way: RabbitMQ has it sent to an **exchange**, which puts it in the queues bound to the exchange, by its **routing key**; ActiveMQ has it sent to a queue, or to a topic, which puts it in a queue of each of its subscribers.

Two blocks work with brokers that speak AMQP 1.0, the protocol that RabbitMQ 4, ActiveMQ Classic and ActiveMQ Artemis all speak: an `AmqpConnector` sends messages for workflows, and an `AmqpListener` runs a workflow for each message of the queues it reads. Both take the same settings to connect:

```text
Config
  amqp
    brokers = %env(AMQP_BROKERS, "localhost:5672")%
    user = %env(AMQP_USER, "shop")%
    password = %secret(AMQP_PASSWORD)%

AmqpConnector(shop-events)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}

AmqpListener(fulfilment)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}

  Routes
    Route(placed)
      address = "/queues/shop.orders"

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
```

To try them, run [examples/hello-amqp](../examples/hello-amqp/index.tess). Its Compose file starts a RabbitMQ with the example's user, exchanges and queues, and the service takes orders over HTTP, sends each to an exchange, and fulfils it as it reads it back from a queue. Its second Compose file starts an ActiveMQ Classic, on which the same script runs.

> The AMQP listener and connector are drafts, described in [the proposal](proposals/amqp.md). AMQP 0-9-1, the older protocol that most of RabbitMQ's clients speak, isn't available: RabbitMQ 4 speaks AMQP 1.0 as well, and a message sent with one protocol can be read with the other.

### Connecting to a broker

`brokers` names one broker or more, as `host:port`: a list, or a text with commas between them, as an environment variable holds them. The connection goes to the first it can reach, and to the next when it loses one, as for the nodes of a cluster. `user` and `password` sign in. RabbitMQ lets its `guest` user connect only from the broker's own machine, so a service signs in as a user of its own, as the example's does. A broker that encrypts its connections takes `ssl`:

```text
AmqpConnector(shop-events)
  Config
    brokers = {{ config.amqp.brokers }}
    ssl = "verify"
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}
    vhost = "shop"
```

`ssl = "verify"` encrypts, and checks the broker's certificate against the authorities Node.js trusts, or the one `sslCa` gives; `require` encrypts without checking it, as a test broker with a certificate of its own may need. A broker without a port is at 5672, or 5671 with `ssl`. `vhost` names RabbitMQ's virtual host. A broker that knows its clients by certificate takes `sslCert` and `sslKey`, and `sasl = "external"`. [Connecting to an AMQP broker](reference.md#connecting-to-an-amqp-broker) in the Reference lists the settings, and the mistakes that stop the service from starting. The client, [rhea](https://github.com/amqp/rhea), is written in JavaScript, so it needs no install script.

### Addresses

A message is sent to an **address**, and a queue is read from one. What an address means is the broker's, so a script names addresses as its broker does:

| Broker           | A listener reads      | A connector sends to                                                                                               |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| RabbitMQ 4       | `/queues/shop.orders` | `/exchanges/shop/order.placed`: the exchange `shop`, with the routing key `order.placed`; or `/queues/shop.orders` |
| ActiveMQ Classic | `queue://shop.orders` | `queue://shop.orders`, or `topic://shop.events`                                                                    |
| ActiveMQ Artemis | `shop.orders`         | `shop.orders`                                                                                                      |

On RabbitMQ, the exchanges and queues, and the bindings between them, must exist: create them with RabbitMQ's tools, or in its definitions, as the example does. ActiveMQ creates queues as they are used. Give the addresses in `Config`, as the example does, and one script runs on more than one broker ([Addresses of AMQP brokers](reference.md#addresses-of-amqp-brokers)).

### Sending messages

A `ConnectorStep` gives the address and the message in its `options`:

```text
ConnectorStep(placed)
  connector = @shop-events
  options
    address = "/exchanges/shop/order.placed"
    subject = "OrderPlaced"
    correlationId = {{ params.correlationId }}
    value
      orderId = {{ params.orderId }}
      items = {{ params.items }}
```

The value is sent as its JSON, unless `format` says `text`, for a text sent as it is, or `base64`, for bytes given in Base64. A message has the properties AMQP names, such as `messageId`, a new UUID unless you give one, `correlationId`, `subject` and `replyTo`, and `properties` of your own: texts, numbers and booleans, which a consumer can choose messages by. `durable`, `priority` and `ttl`, in milliseconds, say how the broker keeps it. With `messages`, a list of messages, each with its own `value`, `messageId`, `correlationId`, `subject` and `properties`, one step sends several to its address at once.

The step stores the message's `messageId`. When it completes, the broker has the message: on RabbitMQ, every queue it was routed to has it. A step that fails didn't send its message, except one that fails with `AMQP_TIMEOUT`, or with `AMQP_CONNECTION` when the connection was lost: whether the broker has its message isn't known, so the connector doesn't send it again for you. A message that RabbitMQ routes to no queue fails its step with `AMQP_RELEASED`, since nobody would get it, and one sent to an exchange or a queue that doesn't exist fails it with `AMQP_NOT_FOUND`.

### Reading messages

An `AmqpListener` is a consumer of the queues its routes read. The broker sends it a queue's messages ahead, up to `Config.prefetch` of them, 10 by default, until it **settles** them: says what became of each. So every instance of a service shares the work, and a message that a consumer took, but never settled, because it crashed, goes to another.

Each `Route` reads an address. The first route of a message's address whose `condition` holds takes the message, and runs its workflow or agent, with `params` from the message:

```text
AmqpListener(fulfilment)
  Config
    brokers = {{ config.amqp.brokers }}
    user = {{ config.amqp.user }}
    password = {{ config.amqp.password }}

  Session
    correlationId = {{ message.correlationId }}

  Routes
    Route(placed)
      address = "/queues/shop.orders"
      condition = {{ message.subject === "OrderPlaced" }}

      Workflow(@fulfil-order)
        params
          orderId = {{ message.value.orderId }}
          items = {{ message.value.items }}

    Route(cancelled)
      address = "/queues/shop.orders"
      condition = {{ message.subject === "OrderCancelled" }}

      Workflow(@stop-fulfilment)
        params
          orderId = {{ message.value.orderId }}
```

A run reads the message as `message`: its `address`, `value`, `messageId`, `correlationId`, `subject`, `properties`, `annotations`, `deliveryCount` and more ([AmqpListener](reference.md#amqplistener)). Its body is read as JSON, unless its route's `format` says `text` or `base64`. A message that no route takes is rejected, so that the broker dead-letters it. Nobody waits for a run, so each message ends with an event in the app log: `message.completed`, `message.unmatched`, `message.requeued`, `message.rejected` or `message.failed`.

How messages are handled:

- **Up to `Config.concurrency` at once**, 10 by default, of all the listener's addresses, started in the order they came, and finished in any order. [The Reference](reference.md#amqplistener) says how to handle the messages of a queue one after another.
- **At least once.** The listener settles a message only once it has handled it, so no message is lost, but one can be handled twice: after a crash, or after a connection lost before the broker had the outcome. Make the workflow safe to run twice for the same message, by keying what it does on an id the message holds, such as the order's, or on `message.messageId`.
- **When the service stops**, the listener gives back the messages it hasn't started, which the broker gives to another consumer, and lets the runs in progress finish, for up to `Config.drainTimeout` milliseconds, 10000 by default. The message of a run that needs longer is delivered again.

### When a message can't be handled

A message can go wrong in two ways. Its run can fail, as when a database is down, and running it again may work. Or it can be **rejected**: its body isn't JSON, its parameters don't fit the workflow's `Params`, and so on, so running it again would only fail again. A message that is rejected goes back to the broker as rejected, and the broker **dead-letters** it: RabbitMQ sends it to the dead-letter exchange of its queue, and ActiveMQ to its dead-letter queue, where someone can look into it. A queue without one drops it.

A route's `onFailure` says what happens to a message whose run fails:

- **`retry`**, the default, loses nothing. A run that fails runs again after a second, then two, four and so on, up to a minute (`retryDelay`, `maxRetryDelay`), until it completes, while the listener holds the message, so that the broker gives it to no one else.
- **`requeue`** hands the message back to the broker at once, counting the failed delivery, and lets the broker's own redelivery decide what comes next: a RabbitMQ quorum queue dead-letters a message after its delivery limit, 20 failed deliveries by default.
- **`reject`** runs a message that failed again, up to `retryCount` times, 3 by default, and then rejects it, for the broker to dead-letter.
- **`skip`** does the same, but then accepts the message, which is lost, as it accepts a rejected message at once.

```text
Route(placed)
  address = "/queues/shop.orders"
  condition = {{ message.subject === "OrderPlaced" }}
  onFailure = "reject"
  retryCount = 2
  …
```

On RabbitMQ, give each queue a dead-letter exchange, with its `x-dead-letter-exchange` argument or a policy, and a queue bound to that exchange, as the example's `definitions.json` does for `shop.orders`. A message RabbitMQ dead-letters has the annotation `x-opt-deaths`, which says where it came from, and why. The app log says what happens to each message: a `message.retried` at `warn` for each run that runs again, and a `message.rejected` or `message.failed` at `error` for a message given up ([AmqpListener events](reference.md#amqplistener-events)).

To test a workflow that sends messages, mock its connector. To test a route, send its listener a message, which runs the route once and says what the listener would do next, without a broker ([Testing a listener](testing.md#testing-a-listener)).

### Reading queues on several instances

Every instance of a service runs its `AmqpListener`, and so does every one of its [workers](#running-on-several-workers). Each is a consumer of the same queues, so the broker shares their messages between them: unlike a schedule or a watched directory, nothing needs turning off.

## Working with gRPC

[gRPC](https://grpc.io) calls the methods of services across a network, as functions are called in code. A service and its methods are declared in a `.proto` file, in the language of [Protocol Buffers](https://protobuf.dev), with the **messages** each method takes and gives: a method takes one request message and gives one response message, or a **status**, such as `NOT_FOUND`, with a message for people. Both ends work from the same `.proto` file, so a call that doesn't fit it is refused before it is sent.

```proto
syntax = "proto3";

package shop.v1;

service Catalog {
  rpc GetProduct(GetProductRequest) returns (Product);
}

message GetProductRequest {
  string sku = 1;
}

message Product {
  string sku = 1;
  string name = 2;
  int64 price_cents = 3;
}
```

Two blocks speak gRPC: a `GrpcListener` serves the methods of services, and runs a workflow for each call, and a `GrpcConnector` calls the methods of a service for workflows. Both read the `.proto` file when the script is read, with `%file(...)%`:

```text
GrpcListener(catalog)
  Config
    port = {{ Number(config.grpc_port) }}
    proto = %file("catalog.proto")%

  Routes
    Route(get-product)
      method = "shop.v1.Catalog/GetProduct"

      Handlers
        Handler
          Workflow(@find-product)
            params
              sku = {{ request.sku }}

          Responders
            Responder(not-found)
              condition = {{ workflow.product === null }}
              code = "NOT_FOUND"
              message = {{ `The shop sells no ${request.sku}` }}
            Responder(found)
              body = {{ workflow.product }}

GrpcConnector(catalog-client)
  Config
    address = {{ config.catalog_address }}
    proto = %file("catalog.proto")%
    service = "shop.v1.Catalog"
```

To try them, run [examples/hello-grpc](../examples/hello-grpc/index.tess). Its listener serves the catalogue, and its HTTP routes call it through its connector, so that the service calls itself and needs nothing else. Its listener serves reflection, so that [grpcurl](https://github.com/fullstorydev/grpcurl) can call it too, and refuses a call without a request id, with a handler of its own that every route runs first.

> The gRPC listener and connector are drafts, described in [the proposal](proposals/grpc.md). They serve and call **unary** methods, which take one message and give one. Streaming methods, which take or give a stream of messages, are not available yet: a listener answers them `UNIMPLEMENTED`, and a connector's step that calls one fails.

### Messages as values

A message is a value of the script, an object, by the JSON names of its fields: `price_cents` is `priceCents`. A listener's handlers read the request message as `request`, such as `request.sku`, and a responder gives the response message as its `body`; a connector's step gives its request message as `body`, and stores the response message as `body`. Values follow [Protocol Buffers' JSON mapping](https://protobuf.dev/programming-guides/json/), so a few aren't what JavaScript would make of them:

- **64-bit integers**, such as `int64 price_cents`, are texts, such as `"650"`, so that none loses its precision. Read one with `Number(…)` when it is small enough to calculate with, as a price in cents is. A number is accepted when one is written.
- **Enums** are the names of their values, such as `"NL"`.
- **`bytes`** are texts in Base64.
- **`google.protobuf.Timestamp`** is a time in RFC 3339, such as `"2026-12-02T10:00:00Z"`, and `Duration` seconds, such as `"1.5s"`.
- **Every field is there** when a message is read: a field the sender didn't set has its default, `0`, `""`, `false` or `[]`, and a message that wasn't set is `null`. So a client that leaves out a required value sends `""` or `0`: give the workflow's `Params` the rules that refuse it, such as `minLength = 1`.

A message to send is checked against its type before it is sent: a field the type doesn't have, or a value of the wrong kind, is refused, with the path of each problem, such as `body.lines[0].quantity`. [Messages of gRPC calls](reference.md#messages-of-grpc-calls) in the Reference has every type.

### Serving methods

A `GrpcListener` listens on its `port`, and serves the services declared in its `proto`, one route for each method: a route's `method` names it as `<package>.<Service>/<Method>`. A method of a service it serves that no route serves is answered `UNIMPLEMENTED`. Each call is handled in an execution of its own, as an HTTP request is, with these in scope:

- `request`: the request message.
- `metadata`: the call's metadata, gRPC's headers, by lower-case name, such as `metadata["x-request-id"]`.
- `session`, `workflow`, `agent` and `vars`, as for an HTTP request.

A route's `Handlers` answer its calls, as an HTTP route's do ([Handlers](#handlers)): each runs its workflow or agent, if it calls one, with `params` from the call, and the first of its `Responders` whose `condition` holds, or that has none, answers. When none of the responders of a handler that calls a workflow or an agent answers, the listener answers `INTERNAL`; when none of those of a handler that calls nothing does, the next handler runs. A responder answers `OK`, with its `body` as the response message, unless it gives another `code`, with a `message` for the client:

```text
Responders
  Responder(unknown)
    condition = {{ workflow.unknown.length > 0 }}
    code = "FAILED_PRECONDITION"
    message = {{ `The shop sells no ${workflow.unknown.join(", ")}` }}
  Responder(quoted)
    body
      totalCents = {{ workflow.totalCents }}
      currency = "EUR"
    metadata
      x-served-by = "catalog"
```

A `body` must fit the method's response type, and gRPC sends one only with `OK`. `metadata` is sent as the response's headers with `OK`, and as its trailers with another status. Choose a status as gRPC's documents describe them ([Status codes of gRPC](reference.md#status-codes-of-grpc)): `NOT_FOUND` for what doesn't exist, `FAILED_PRECONDITION` for a system not in the state the call needs, `ALREADY_EXISTS`, `PERMISSION_DENIED`, and so on.

The listener answers some calls itself, with a message that names only the status:

- **`INVALID_ARGUMENT`**, `Invalid argument`, to a call whose request message can't be read. Nothing runs.
- **`UNIMPLEMENTED`**, `Method not implemented`, to a call of a method that no route serves.
- **`INTERNAL`**, `Internal error`, to a call whose parameters can't be mapped, or don't fit the workflow's `Params`, which is a mistake in the script, whose workflow or `store` failed, that the handler that called its workflow didn't answer, that no handler answered, or whose responder gave a body that doesn't fit.

What went wrong is in the app log, never in the answer. A responder of the listener, in its own `Responders`, replaces one of these answers, named by its id: `invalid-argument`, `unimplemented` or `internal`. It keeps the status unless it gives a `code`:

```text
GrpcListener(catalog)
  …
  Responders
    Responder(invalid-argument)
      message = "Give the product's SKU"
```

A `Session` adds attributes to the session of each call, from `request` and `metadata`, as an HTTP listener's does from the request: `requestId = {{ metadata["x-request-id"] }}` puts the caller's id of the call in every record of it. Each call ends with an event in the app log, `request.completed`, `request.unmatched`, `request.rejected`, `request.failed` or `request.cancelled`, with the status it was answered with ([GrpcListener events](reference.md#grpclistener-events)).

When the service stops, the listener takes no more calls, and lets those in progress finish, for up to `Config.drainTimeout` milliseconds, 10000 by default, after which it cancels them. A call whose client goes away, or whose deadline passes, gets no answer, and ends as `request.cancelled`; its workflow still runs to its end.

### Checking calls with handlers

A check that every route needs, such as one of a caller's token, is a handler of the listener, in its own `Handlers`, with an id. It runs only where a route refers to it, as `Handler(@check-token)`, before the route's own handler. It answers a call that doesn't pass, by itself or with a workflow it calls, and one that does goes on to the next handler. Its `store` keeps what the handlers after it need in `vars`, and a responder of the listener with an id of your own, such as `unauthenticated`, is one that handlers reuse, as `Responder(@unauthenticated)`:

```text
GrpcListener(catalog)
  …
  Handlers
    Handler(check-token)
      // What the handlers after this one need, kept in vars.
      store
        token = {{ metadata.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}

      Responders
        Responder(@unauthenticated)

  Responders
    Responder(unauthenticated)
      condition = {{ !vars.token }}
      code = "UNAUTHENTICATED"
      message = "A bearer token is required"

  Routes
    Route(get-product)
      method = "shop.v1.Catalog/GetProduct"

      Handlers
        Handler(@check-token)
        Handler
          // find-product checks the token first, with a workflow it calls.
          Workflow(@find-product)
            params
              sku = {{ request.sku }}
              token = {{ vars.token }}

          Responders
            Responder
              condition = {{ !workflow.authorized }}
              code = "UNAUTHENTICATED"
              message = "A valid bearer token is required"
            Responder
              body = {{ workflow.product }}
```

The handler that calls `find-product` answers every call it gets, so its own responders say whether the token was valid: handlers don't chain workflows. Another check of the call, without a workflow, has only `Responders`, such as one that refuses a call without a request id with `condition = {{ !metadata["x-request-id"] }}` and `code = "INVALID_ARGUMENT"`. The `.proto` already checks every request message, so a gRPC handler has no validators.

### Health, reflection and TLS

- **Health.** The listener serves [gRPC's health service](https://github.com/grpc/grpc/blob/master/doc/health-checking.md), which says `SERVING` while the listener is started, and `NOT_SERVING` once it stops. Kubernetes' gRPC probes ask it: `grpc: { port: 50051 }` in a probe. `health = false` turns it off.
- **Reflection.** With `reflection = true`, the listener describes the services it serves, so that tools such as grpcurl and Postman can call them without the `.proto`. It describes them to whoever can reach the port, so it is off by default: turn it on where the port isn't public, or the contract is.
- **TLS.** With `tlsCert` and `tlsKey`, the listener serves TLS, as a gRPC server across a network should. With `tlsCa` and `requireClientCert = true` too, it takes only clients with a certificate that `tlsCa` signed: mutual TLS. Read the certificates from files, as `%file("certs/server.pem")%`, and the key from a secret, in the service's `Config`, as `grpc_tls_key = %secret(GRPC_TLS_KEY)%`.

```text
GrpcListener(catalog)
  Config
    port = 50051
    proto = %file("catalog.proto")%
    tlsCert = %file("certs/server.pem")%
    tlsKey = {{ config.grpc_tls_key }}
    tlsCa = %file("certs/clients-ca.pem")%
    requireClientCert = true
```

### Calling methods

A `GrpcConnector` calls the methods of one `service`, at its `address`, as `host:port`. A `ConnectorStep` names the `method`, and gives the request message as `body`:

```text
ConnectorStep(product)
  connector = @catalog-client
  options
    method = "GetProduct"
    body
      sku = {{ params.sku }}
    metadata
      x-request-id = {{ params.requestId }}
    timeout = 2000
```

The step stores the server's answer, whatever its status: `code`, the status, such as `OK` or `NOT_FOUND`; `message`, the status's message; `body`, the response message, with `OK`, and `null` with any other status; and `metadata`, the response's metadata. So a later step reads `state.product.body.name`. A status other than `OK` doesn't fail the step, any more than an HTTP response with status 404 does: the workflow decides what it means. Here, a product the catalogue doesn't have gives the result `{ product: null }`, and any other status is an internal error:

```text
Workflow(show-product)
  …
  Result
    product:
      nullable = true
      name: string
    resolver = {{ state.product.code === "OK" ? { product: { name: state.product.body.name } } : { product: null } }}

  Steps
    ConnectorStep(product)
      …

    // The catalogue answers OK, or NOT_FOUND for a product it doesn't have.
    AssertStep(answered)
      condition = {{ ["OK", "NOT_FOUND"].includes(state.product.code) }}
      message = "The catalogue must answer OK or NOT_FOUND"
      data
        code = {{ state.product.code }}
```

A call that gets no answer fails the step: with `GRPC_UNAVAILABLE` when the server can't be reached or the connection drops, after the retries there are; `GRPC_DEADLINE_EXCEEDED` when its deadline passes; and `GRPC_CANCELLED` when the service stops while it's going. So does a call that can't be made, with `GRPC_INVALID_REQUEST`, before anything is sent, such as one whose message doesn't fit the method's request type. And so does a response that can't be read, with `GRPC_INVALID_RESPONSE`, since it isn't a message of the method's response type.

- **Metadata.** `Config.metadata` is sent with every call, such as a token: `authorization = {{ "Bearer " + config.catalog_token }}`. A step's `metadata` adds to it, and replaces the connector's of the same names.
- **Deadlines.** Each call has a deadline, `Config.timeout` milliseconds, 30000 by default, or the step's own `timeout`, which the server sees too: a call that takes longer fails with `GRPC_DEADLINE_EXCEEDED`.
- **Retries.** A call that ends `UNAVAILABLE`, when the server couldn't take it, is tried again, up to `Config.retryCount` times, 2 by default, but only of a method that its `.proto` marks safe to call twice, with `option idempotency_level = NO_SIDE_EFFECTS;`, or `IDEMPOTENT`. Any other call is never tried again, since whether the server did what it asked isn't known.
- **TLS** is on unless `tls = false`, with the server's certificate checked against the authorities Node.js trusts, or `tlsCa`. `tls = false` suits a server on the same host or a private network only, since metadata, often a credential, go unencrypted. `tlsCert` and `tlsKey` give the connector a certificate of its own, for a server that asks for one.
- **Connecting.** The connector connects when the first call needs it, and again when the connection is lost. With `verify = true`, it connects when the service starts, and a server it can't reach stops the start.

To test a workflow that calls a service, mock its connector: a mock's `Call` gives the `response` the step stores, its `code`, `OK` if you leave it out, `message`, `body` and `metadata`, such as `code = "NOT_FOUND"` for a product the service doesn't have; or an `error` with a code, such as `GRPC_UNAVAILABLE`, for a call that gets no answer. To test a route, send its listener a call, with its `method`, `body` and `metadata`, and check the answer, its `code`, `message` and `body`, without a port ([Testing a listener](testing.md#testing-a-listener)).

### Serving gRPC on several instances

Every instance of a service runs its `GrpcListener`, and so does every one of its [workers](#running-on-several-workers), each connection reaching one of them, as for HTTP. A gRPC client keeps its connection open, and sends all its calls on it, so they all reach the worker and the instance that its connection reached. A load balancer that shares out connections, rather than calls, leaves a busy client on one instance: use one that knows HTTP/2, and shares out calls, or have the clients balance their calls, as gRPC's clients can.

## Working with GraphQL

[GraphQL](https://graphql.org) lets a client ask an API for the data it needs, and only that, in one request. The API declares what it has in a **schema**, in GraphQL's schema language: types with fields, and the fields of `Query`, where reading starts, and of `Mutation`, which make changes. A client sends a **document**, a query or a mutation, that names the fields it wants, with their arguments, and gets back `data` of the same shape, with `errors` for the fields that failed, each with the `path` of its field.

```graphql
type Query {
  product(sku: ID!): Product
}

type Mutation {
  reserve(sku: ID!, quantity: Int!): Reservation!
}

type Product {
  sku: ID!
  name: String!
  price: Float!
  inStock: Int!
}

type Reservation {
  sku: ID!
  quantity: Int!
  remaining: Int!
}
```

Two blocks speak GraphQL: a `GraphqlListener` serves a schema, and resolves its fields with workflows, and a `GraphqlConnector` sends queries and mutations to a GraphQL API for workflows. Both read the schema when the script is read, with `%file(...)%`:

```text
GraphqlListener(catalog)
  Config
    port = {{ Number(config.graphql_port) }}
    schema = %file("catalog.graphql")%

  Queries
    Query(product)
      Workflow(@find-product)
        params
          sku = {{ args.sku }}

      value = {{ workflow.product }}

GraphqlConnector(catalog-client)
  Config
    endpoint = {{ config.catalog_url }}
    schema = %file("catalog.graphql")%

  Queries
    Query(product)
      document = "query Product($sku: ID!) { product(sku: $sku) { name price } }"
```

To try them, run [examples/hello-graphql](../examples/hello-graphql/index.tess), and open `http://localhost:4000/graphql` in a browser, for GraphiQL. Its listener serves the catalogue, and its HTTP routes ask it through its connector, so that the service calls itself and needs nothing else. A resolver of a field of its own gives how many of a product are in stock, only to a request that asks, and a handler of the listener's own checks the API key that its mutation needs.

> The GraphQL listener and connector are drafts, described in [the proposal](proposals/graphql.md). They serve and send queries and mutations, each a `POST` of JSON. Subscriptions are not available yet: a listener answers one with `422`, and a connector's step that sends one fails. Nor are `@defer` and `@stream`, uploads of files, and batches of requests.

### Serving a schema

A `GraphqlListener` listens on its `port`, and serves the schema of its `Config.schema` at its `path`, `/graphql` by default, as [GraphQL over HTTP](https://graphql.github.io/graphql-over-http/draft/) says: each request is a `POST` of JSON, `{ "query", "operationName", "variables" }`, as GraphQL's clients send it. The listener checks the request's document against the schema, and its variables against their types, before anything runs, and then runs its operation, resolving each field the request reads, as GraphQL says.

A **resolver** resolves one field, which its id names, and is written where GraphQL's servers attach theirs, by type: a `Query`, in `Queries`, resolves a field of `Query`, as `Query(product)`; a `Mutation`, in `Mutations`, one of `Mutation`, as `Mutation(reserve)`; and a `Field` of a `Type`, in `Resolvers`, one of another type, as `Field(inStock)` of `Type(Product)`. A resolver runs only for a request that reads its field, and once for each of the field's values that the request reads, such as once for each product of a list. It calls a workflow or an agent, or nothing, with `params` from the field, and its `value` is the field's value, which, without one, is the result of its call. Each run is the field's own, with these in scope:

- `args`: the field's arguments, such as `args.sku`, with the defaults the schema gives them.
- `parent`: the object the field is a field of, as its parent field gave it, such as `parent.sku` for `Product.inStock`; `null` for a field of `Query` or `Mutation`.
- `request`: the request's `method`, `path` and `headers`, by lower-case name, and its `operation`, `query` or `mutation`, and `operationName`.
- `session`, `workflow`, `agent` and `vars`, as for an HTTP request. `workflow`, `agent` and `vars` are the field's own: the fields resolved beside it never see them.

```text
GraphqlListener(catalog)
  …
  Resolvers
    Type(Product)
      // Worked out from the product's priceCents, without a workflow.
      Field(price)
        value = {{ parent.priceCents / 100 }}

      Field(inStock)
        Workflow(@stock-level)
          params
            sku = {{ parent.sku }}

        value = {{ workflow.quantity }}
```

A field without a resolver reads the property of its name of the object its parent field gave: here, `Product.name` is the `name` of the product that `Query(product)` gave, which needn't hold `price` or `inStock`, since resolvers of their own give them. A field of `Query` or `Mutation` without a resolver is answered with the error `Not implemented`, and the listener warns of each when it starts.

A value must fit the field's type, and is never converted: a text for an `Int`, or `null` for a field that can't be `null`, fails the field. A field of an interface or a union takes an object that names its type, with `__typename`. A value can be an object, with an expression for each of its fields:

```text
Query(quote)
  Workflow(@quote)
    params
      lines = {{ args.lines }}

  Errors
    Error(not-sold)
      condition = {{ workflow.unknown.length > 0 }}
      message = {{ `The shop sells no ${workflow.unknown.join(", ")}` }}
      code = "NOT_SOLD"

  value
    total = {{ workflow.totalCents / 100 }}
    currency = "EUR"
```

A resolver's `Errors` are tried after its call, in order: the first whose `condition` holds, or that has none, answers the field with an error, with its `message`, and its `code`, in its `extensions`, which clients tell apart, as they tell HTTP's statuses apart; the `value` isn't read. A field with an error is `null`, and the response's `errors` hold the error, with the field's `path`, so that a client knows which of the fields it read failed, and still gets the others. `null` in a field that can't be `null`, such as `quote: Quote!`, makes its parent `null` in its place, up to the nearest field that can be, as GraphQL says. GraphQL has no codes of its own: those of [Apollo Server](https://www.apollographql.com/docs/apollo-server/data/errors#built-in-error-codes), such as `BAD_USER_INPUT`, `UNAUTHENTICATED` and `FORBIDDEN`, are those many clients know.

The listener gives some errors itself:

- **`Internal error`**, whose code is `INTERNAL_SERVER_ERROR`, for a field whose workflow, `store`, error or value failed, or whose value doesn't fit; and for one whose parameters can't be mapped, or don't fit the workflow's `Params`, which are mistakes in the script.
- **`Not implemented`**, whose code is `NOT_IMPLEMENTED`, for a field of `Query` or `Mutation` without a resolver.

What went wrong is in the app log, in the event `field.failed`, never in the response. An error of the listener, in its own `Errors`, replaces one of these, named by its id, `internal` or `not-implemented`, with a message or a code of its own:

```text
GraphqlListener(catalog)
  …
  Errors
    Error(internal)
      message = "Something went wrong. Try again later"
```

A request the listener can't run is refused before anything runs, with an HTTP status, and GraphQL's errors, which say what is wrong: `400` for a document that can't be parsed, and `422` for one that doesn't match the schema, such as one that asks for a field the schema doesn't have, and for variables that don't fit their types. A request that isn't GraphQL's gets the status HTTP has for it, such as `405` for one that isn't a `POST` ([GraphqlListener](reference.md#graphqllistener) has them all). A response with `errors` has the status `294` for a client that takes `application/graphql-response+json`, as GraphQL's newer clients do, and `200` for one that takes only `application/json`.

- **GraphiQL.** With `graphiql = true`, a browser that opens the listener's path, such as `http://localhost:4000/graphql`, gets [GraphiQL](https://github.com/graphql/graphiql), an editor for GraphQL, in which to read the schema, with its descriptions, and to write queries and mutations, which it completes as you type, and send them, with headers of your own, such as a token. It reads the schema by introspection, which it turns on, so it is for development: take it from the service's config, as `graphiql = {{ config.graphiql === "true" }}`, with `graphiql = %env(GRAPHIQL, "false")%`. Its page loads GraphiQL from esm.sh, which the browser must reach.
- **Introspection.** With `introspection = true`, or `graphiql`, the listener answers introspection, with which tools such as GraphiQL, Postman and Insomnia read its schema, and complete a query as you type it, and its errors suggest the names you might have meant. It shows the whole schema to whoever can reach the port, so it is off by default: turn it on where the port isn't public, or the schema is.
- **Limits.** `maxDepth`, 10 by default, limits how deep a request nests its fields, and `maxBodySize`, 1 MiB by default, how large its body is, so that one request can't ask for more than the service can give.

A `Session` adds attributes to the session of each request, from `request`, as an HTTP listener's does: `requestId = {{ request.headers["x-request-id"] }}` puts the client's id of the request in every record of it. Each request ends with an event in the app log, `request.completed`, with its status and how many errors its response has, `request.unmatched`, `request.rejected`, `request.failed` or `request.cancelled`, or, for GraphiQL's page, `graphiql.served`, and each field that failed has its `field.failed` ([GraphqlListener events](reference.md#graphqllistener-events)).

When the service stops, the listener takes no more requests, and lets those in progress finish, for up to `Config.drainTimeout` milliseconds, 10000 by default, after which it closes their connections. A request whose client goes away gets no answer, and ends as `request.cancelled`; the workflows it started still run to their ends, but no field starts one after it.

### Checking requests with handlers

A check that a resolver needs before its call, such as one of a client's token, is a handler, in its `Handlers`. Handlers run in order, before the resolver's call: each calls a workflow or an agent, or nothing, keeps what the handlers after it and the resolver need in `vars`, with its `store`, and tries its `Errors`, the first of which whose `condition` holds answers the field, so that nothing after it runs. A handler answers only with an error: the field's value is the resolver's. A check that several resolvers need is a handler of the listener, in its own `Handlers`, with an id, which runs only where a resolver refers to it, as `Handler(@check-token)`. An error of the listener with an id of your own, such as `unauthenticated`, is one that resolvers and handlers reuse, as `Error(@unauthenticated)`:

```text
GraphqlListener(api)
  …
  Handlers
    Handler(check-token)
      // What the handlers after this one, and the resolver, need, kept in vars.
      store
        token = {{ request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] }}

      Errors
        Error(@unauthenticated)

  Errors
    Error(unauthenticated)
      condition = {{ !vars.token }}
      message = "A bearer token is required"
      code = "UNAUTHENTICATED"

  Queries
    Query(order)
      Handlers
        Handler(@check-token)

      // get-order checks the token, too.
      Workflow(@get-order)
        params
          orderId = {{ args.id }}
          token = {{ vars.token }}

      Errors
        Error
          condition = {{ !workflow.authorized }}
          message = "A valid bearer token is required"
          code = "UNAUTHENTICATED"

      value = {{ workflow.order }}
```

The check runs for each field whose resolver refers to it, so refer to it from the resolvers of the fields where reading starts, those of `Query` and `Mutation`: a field below them is read only once its parent was. The schema already checks every request's arguments, so a GraphQL handler has no validators; a handler without a call checks what the schema can't, such as an order without lines, with `condition = {{ args.lines.length === 0 }}` and `code = "BAD_USER_INPUT"`.

### Calling a GraphQL API

A `GraphqlConnector` sends queries and mutations to the API at its `endpoint`. Its `Queries` hold the documents its steps send, by id, and with the API's `schema`, it checks each of them when the service starts, so that a field the API doesn't have stops the service there, rather than failing a request later. A `ConnectorStep` names a query, and gives its variables:

```text
ConnectorStep(product)
  connector = @catalog-client
  options
    query = @product
    variables
      sku = {{ params.sku }}
    headers
      x-request-id = {{ params.requestId }}
```

A step may give a `document` of its own instead of a `query`, which is checked the first time it is sent, and an `operationName`, for a document of several operations. With a `schema`, each call's variables are checked before it is sent: one that is missing, `null` where it can't be, or of the wrong kind fails the step with `GRAPHQL_INVALID_REQUEST`, and nothing is sent.

The step stores the API's response, whatever it holds: `status`, the HTTP status; `headers`; `data`, as the operation selects it, `null` when it has none; `errors`, `[]` when it has none; and `extensions`. So a later step reads `state.product.data.product.name`. Errors don't fail the step, any more than an HTTP response with status 404 does: a field that failed is `null`, and its error says why, often with a code in `extensions.code`, so the workflow decides what it means. Here, a product the catalogue doesn't have gives the result `{ product: null }`, and any error is an internal error:

```text
Workflow(show-product)
  …
  Result
    product:
      nullable = true
      name: string
      price: number
    resolver = {{ ({ product: state.product.data.product }) }}

  Steps
    ConnectorStep(product)
      …

    // The catalogue answers with errors only when something went wrong.
    AssertStep(answered)
      condition = {{ state.product.errors.length === 0 }}
      message = "The catalogue must answer without errors"
      data
        codes = {{ state.product.errors.map((error) => error.extensions?.code) }}
```

A call that gets no response fails the step, with `GRAPHQL_CALL_FAILED`, when the API can't be reached or doesn't answer in time, and so does one whose response isn't GraphQL's, such as a proxy's error page, with `GRAPHQL_INVALID_RESPONSE`.

- **Headers.** `Config.headers` are sent with every call, such as a token: `authorization = {{ "Bearer " + config.catalog_token }}`. A step's `headers` add to them, and replace the connector's of the same names.
- **Timeouts.** Each attempt may take `Config.timeout` milliseconds, 30000 by default.
- **Retries.** An attempt that fails, because it timed out or couldn't connect, or its response says it is JSON but can't be parsed, is tried again, up to `Config.retryCount` times, 0 by default, `retryDelay` milliseconds apart, but only of a query, which only reads. A mutation is never tried again, since it may have run before its attempt failed.

To test a workflow that calls an API, mock its connector: a mock's `Call` names the `query`, as a step does, `query = @product`, and gives the `response` the step stores, its `data`, and its `errors` and `status`, such as `294`, for a response with errors; or an `error` with a code, such as `GRAPHQL_CALL_FAILED`, for a call that gets no response. To test a resolver, send its listener a request, with its `query`, `variables` and `headers`, and check the response, its `status`, `data` and `errors`, without a port ([Testing a listener](testing.md#testing-a-listener)).

### Serving GraphQL on several instances

Every instance of a service runs its `GraphqlListener`, and so does every one of its [workers](#running-on-several-workers), each connection reaching one of them, as for HTTP. Nothing is kept between requests, so any instance answers any request.

## Working with SOAP

[SOAP](https://www.w3.org/TR/soap12/) is how many enterprise systems offer their services: those of .NET's WCF, Java's JAX-WS, SAP, banks and governments. A service and its **operations** are declared in a **WSDL**, an XML document, with the XML **messages** each operation takes and gives, in schemas of XML Schema, and the **faults** it may answer with. A call is an XML **envelope**, posted over HTTP, whose body holds the message, and whose header holds **header blocks**, such as WS-Security's credentials. Both ends work from the same WSDL, so a call that doesn't fit it is refused before it is sent.

```xml
<wsdl:portType name="Catalog">
  <wsdl:operation name="GetProduct">
    <wsdl:input message="tns:GetProductIn"/>
    <wsdl:output message="tns:GetProductOut"/>
    <wsdl:fault name="UnknownProduct" message="tns:UnknownProductFault"/>
  </wsdl:operation>
</wsdl:portType>
```

Two blocks speak SOAP: a `SoapListener` serves the operations of a service, and runs a workflow for each call, and a `SoapConnector` calls the operations of a service for workflows. Both read the WSDL, and the schemas it imports, when the script is read, with `%file(...)%`:

```text
SoapListener(catalog)
  Config
    port = {{ Number(config.soap_port) }}
    wsdl = [%file("catalog.wsdl")%, %file("catalog.xsd")%]

  Routes
    Route(get-product)
      operation = "GetProduct"

      Handlers
        Handler
          Workflow(@find-product)
            params
              sku = {{ request.sku }}

          Responders
            Responder(unknown)
              condition = {{ workflow.product === null }}
              fault
                name = "UnknownProduct"
                code = "Sender"
                reason = {{ `The shop sells no ${request.sku}` }}
                detail
                  sku = {{ [request.sku] }}
            Responder(found)
              body = {{ workflow.product }}

SoapConnector(catalog-client)
  Config
    wsdl = [%file("catalog.wsdl")%, %file("catalog.xsd")%]
    address = {{ config.catalog_address }}
```

To try them, run [examples/hello-soap](../examples/hello-soap/index.tess). Its listener serves the catalogue, and its HTTP routes call it through its connector, so that the service calls itself and needs nothing else. It publishes its WSDL, so that SoapUI can call it too, and refuses a call without the shop's WS-Security username token, with a handler of its own that every route runs first.

> The SOAP listener and connector are drafts, described in [the proposal](proposals/soap.md). They speak SOAP 1.1 and 1.2 over HTTP, with WSDL 1.1, document/literal and rpc/literal, WS-Security's username token and timestamp, and WS-Addressing. WS-Security's X.509 signatures and encryption, MTOM's attachments, NTLM and Kerberos, and rpc/encoded are not available yet: a WSDL that needs one is refused when the service starts.

### XML messages as values

A message is a value of the script, an object, by the **local names** of its elements, without their prefixes or namespaces, which the schema says: `<cat:sku>tea</cat:sku>` is `sku: "tea"`. A listener's handlers read the request message as `request`, such as `request.sku`, and a responder gives the response message as its `body`; a connector's step gives its request message as `body`, and stores the response message as `body`. A few values aren't what JavaScript would make of them:

- **An element that may repeat** is always a list, even of one: `<line>` of `maxOccurs="unbounded"` is `line: [{ sku: "tea", quantity: 2 }]`. If there is none, it is `[]`, or left out if it is in a choice.
- **`decimal`**, `long`, `integer` and the other integers that may be large are texts, such as `"6.50"` and `"650"`, so that money keeps its digits and none loses its precision. Read one with `Number(…)` to calculate with it, and write one as a text, such as `(cents / 100).toFixed(2)`. `int` and the smaller integers, `float` and `double` are numbers.
- **Dates and times** are their texts, such as `"2026-12-06"`; `boolean` is a boolean.
- **An attribute** is a key too; one whose name an element has too is `"@name"`, and an element's text beside attributes is `"$value"`.
- **Any other optional element** that is absent is left out, and an element that is `nil` is `null`.

A message to send is checked against its schema before it is sent: a key the type doesn't have, a value of the wrong kind, or a required element left out, is refused, with the path of each problem, such as `body.line[0].quantity`. [Messages of SOAP calls](reference.md#messages-of-soap-calls) in the Reference has every type.

### Serving operations

A `SoapListener` listens on its `port`, and serves every endpoint of its WSDL's service, at the path of its address, or all at `Config.path`, in SOAP 1.1 and 1.2 alike: one route for each operation, by its name. An operation that no route serves is answered with a `Receiver` fault, `Not implemented`. Each call is handled in an execution of its own, as an HTTP request is, with these in scope:

- `request`: the request message.
- `headers`: its SOAP header blocks, by local name, and `httpHeaders`, its HTTP headers, by lower-case name.
- `soap`: its `version`, `"1.1"` or `"1.2"`, its `action`, and the `endpoint` and the `operation` it was dispatched to.
- `security`: its WS-Security `usernameToken`, with `username`, `password` and `passwordType`, and `timestamp`, each `null` without one.
- `addressing`: its WS-Addressing headers, such as `messageId`, or `null`; `client`: with TLS, the certificate its client showed, or `null`.
- `session`, `workflow`, `agent` and `vars`, as for an HTTP request.

A route's `Handlers` answer its calls, as an HTTP route's do ([Handlers](#handlers)): each runs its workflow or agent, if it calls one, with `params` from the call, and the first of its `Responders` whose `condition` holds, or that has none, answers. When none of the responders of a handler answers, the next handler runs, and when none is left, the listener answers with a `Receiver` fault. A responder answers with its `body`, the response message, or with a `fault`, and with `headers`, header blocks, and `httpHeaders`:

```text
Responders
  Responder(unknown)
    condition = {{ workflow.unknown.length > 0 }}
    fault
      name = "UnknownProduct"
      code = "Sender"
      reason = {{ `The shop sells no ${workflow.unknown.join(", ")}` }}
      detail
        sku = {{ workflow.unknown }}
  Responder(quoted)
    body
      total = {{ workflow.total }}
      currency = "EUR"
```

A `body` must fit the operation's output. A fault is one of two kinds ([Faults of SOAP](reference.md#faults-of-soap)):

- **One the WSDL declares**, by its `name`, as the operation's `wsdl:fault` names it, whose `detail` must fit its element, so that the client reads it as a typed value. Its code is `Receiver` unless it gives `code = "Sender"`, for a mistake of the client's.
- **One of SOAP's own**, by its `code`: `Sender`, for a mistake of the client's, or `Receiver`, for one of the service's, with a `reason` for people.

The listener writes it in the call's version, with SOAP's status: `500` for every fault in SOAP 1.1, and in SOAP 1.2 `400` for `Sender` and `500` for the others. A one-way operation, which has no output, is answered `202`, without a body.

The listener answers some calls itself, with a reason that says only what kind of thing went wrong:

- **`Sender`**, to a call whose XML, envelope, operation, header blocks or message can't be read, or don't fit the WSDL, or whose WS-Security timestamp expired. Nothing runs.
- **`MustUnderstand`** and **`VersionMismatch`**, to a call with a header block it must understand and doesn't, or of another version than its endpoint's.
- **`Receiver`**, `Not implemented`, to a call of an operation that no route serves; and `The request could not be answered`, to a call whose parameters can't be mapped, whose workflow or `store` failed, that no handler answered, or whose responder gave an answer that doesn't fit.

What went wrong is in the app log, never in the answer. A responder of the listener, in its own `Responders`, replaces one of these faults, named by its id: `sender`, `receiver`, `not-implemented`, `must-understand` or `version-mismatch`. It reads `problems`, what was wrong with the call, and keeps the fault's code and reason unless it gives its own:

```text
SoapListener(catalog)
  …
  Responders
    Responder(sender)
      fault
        reason = "The request isn't a catalogue request"
```

A `Session` adds attributes to the session of each call, as an HTTP listener's does from the request: `messageId = {{ addressing?.messageId }}` puts the caller's id of the call in every record of it. Each call ends with an event in the app log, `request.completed`, `request.unmatched`, `request.rejected`, `request.failed` or `request.cancelled`, with its HTTP status and the fault's code ([SoapListener events](reference.md#soaplistener-events)).

When the service stops, the listener takes no more calls, and lets those in progress finish, for up to `Config.drainTimeout` milliseconds, 10000 by default, after which it closes their connections. A call whose client goes away gets no answer, and ends as `request.cancelled`; its workflow still runs to its end.

### Security, addressing and TLS

- **A username token.** WS-Security's username token is how most SOAP services are told who calls. The listener reads it as `security.usernameToken`, and refuses a call whose timestamp expired, but checks no password itself: a handler of the listener does, with a secret of the script's, before the route's own handler, as `caller` does in [hello-soap](../examples/hello-soap/index.tess). A password sent as its `digest` can't be checked yet, and a signature or encryption is refused with a `Sender` fault.
- **WS-Addressing.** The listener reads a call's WS-Addressing headers as `addressing`, and answers with `RelatesTo`, as WCF's `wsHttpBinding` needs. It answers only on the call's own connection, so it refuses a reply address that isn't anonymous.
- **Publishing the WSDL.** With `publishWsdl = true`, `GET <path>?wsdl` gives the WSDL, and the schemas it imports, at the address the client called, or at `publicUrl` behind a proxy, so that SoapUI and .NET's and Java's tools can generate a client. It shows the service to whoever can reach the port, so it is off by default.
- **TLS.** With `tlsCert` and `tlsKey`, the listener serves HTTPS, as a service whose calls carry passwords should. With `tlsCa` and `requireClientCert = true` too, it takes only clients with a certificate that `tlsCa` signed: mutual TLS, which the call reads as `client.certificate`.

### Calling operations

A `SoapConnector` calls the operations of one endpoint of its WSDL's service: its `endpoint`, by name, when the service has more than one, such as a SOAP 1.1 and a SOAP 1.2 port, at the address of its `soap:address`, or `Config.address`. A `ConnectorStep` names the `operation`, and gives the request message as `body`:

```text
SoapConnector(crm)
  Config
    wsdl = %file("crm.wsdl")%
    endpoint = "CustomerServiceSoap12"
    address = {{ config.crm.address }}
    security
      usernameToken
        username = {{ config.crm.user }}
        password = {{ config.crm.password }}
    idempotent = ["GetCustomer"]

ConnectorStep(customer)
  connector = @crm
  options
    operation = "GetCustomer"
    body
      customerId = {{ params.customerId }}
```

The step stores the server's answer, whatever it is: `status`, the HTTP status; `body`, the response message, or `null` with a fault, for a one-way operation, or for an answer without an envelope; `fault`, `null`, or the fault, with its `name`, when the WSDL declares it, `code`, `reason` and `detail`, a value of its element; `headers`, the answer's header blocks, or `null` without an envelope; and `httpHeaders`. So a later step reads `state.customer.body.name`. A fault doesn't fail the step, any more than an HTTP response with status 404 does: the workflow decides what it means. Here, a customer the CRM doesn't know gives the tier `unknown`, and any other answer, such as another fault or a proxy's `401`, which has neither a `body` nor a `fault`, is an internal error:

```text
Workflow(customer-tier)
  …
  Result
    tier: string
    resolver = {{ ({ tier: state.customer.body?.tier ?? "unknown" }) }}

  Steps
    ConnectorStep(customer)
      …

    // The CRM answers with the customer, or its CustomerNotFound fault.
    AssertStep(answered)
      condition = {{ state.customer.body !== null || state.customer.fault?.name === "CustomerNotFound" }}
      message = "The CRM must give the customer, or answer CustomerNotFound"
```

A call that gets no answer fails the step: with `SOAP_UNAVAILABLE` when the server can't be reached, the connection drops, or a proxy answers `502`, `503` or `504` without an envelope, after the retries there are; `SOAP_TIMEOUT` when it takes longer than `Config.timeout`, 30000 milliseconds by default, or the step's own `timeout`, and is never tried again; and `SOAP_CANCELLED` when the service stops while it's going. So does a message that doesn't fit the WSDL, with `SOAP_INVALID_REQUEST`, before anything is sent, and an answer that can't be read, with `SOAP_INVALID_RESPONSE`, such as a `200` that isn't SOAP or a response that doesn't fit the WSDL.

- **Security.** `Config.security` adds WS-Security's header to every call: a `usernameToken`, with the password as `text`, the default, or as its `digest`, and a `timestamp`, which the server refuses once its `ttl` has passed. `Config.auth` gives HTTP's Basic authentication instead, or as well. Send a password only over `https:`: the connector warns about one that goes to an `http:` address.
- **Addressing.** `addressing = true` sends WS-Addressing's headers with every call, as WCF's `wsHttpBinding` needs.
- **Headers.** `Config.headers` are SOAP header blocks sent with every call, by local name, and `Config.httpHeaders` HTTP headers. A step's `headers` and `httpHeaders` add to them, and replace the connector's of the same names.
- **Retries.** A call that surely wasn't sent, since the connector couldn't connect, is tried again, up to `Config.retryCount` times, 2 by default. A call that may have been sent, whose connection dropped, is tried again only for the operations listed in `idempotent`, since a WSDL doesn't say which are safe to call twice. A call that times out is never tried again, whatever `Config.retryCount` and `idempotent` say.
- **TLS** is used for an `https:` address, with the server's certificate checked against the authorities Node.js trusts, or `tlsCa`. `tlsCert` and `tlsKey` give the connector a certificate of its own, for a server that asks for one.

To test a workflow that calls a service, mock its connector: a mock's `Call` gives the `response` the step stores, its `status`, 200 if you leave it out, `body` and `fault`, such as a fault with `name = "CustomerNotFound"`; or an `error` with a code, such as `SOAP_UNAVAILABLE`, for a call that gets no answer. To test a route, send its listener a call, with its `operation`, `body` and `security`, and check the answer, its `status`, `body` and `fault`, without a port ([Testing a listener](testing.md#testing-a-listener)).

## Agents

A workflow's steps are written by its author. An **agent** is a workflow whose steps a model chooses while it runs: it gets instructions, a prompt, and tools, which are the service's workflows and other agents. When the model asks for a tool, the agent runs its workflow and gives the model the result. When the model answers, the agent checks the answer against its `Result`, and returns it. The complete example is [examples/hello-agent](../examples/hello-agent/index.tess).

### LLM Models

An agent thinks with a model: a connection to an LLM provider, written in `Service`. Each provider has a block of its own, with the settings it needs:

```text
Config
  anthropic_api_key = %secret(ANTHROPIC_API_KEY)%

AnthropicModel(claude)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = "claude-opus-5-5"
```

Tessere also has `OpenAIModel` and `BedrockModel`, for models on Amazon Bedrock. See the [Reference](reference.md#anthropicmodel) for the settings of all three. Agents refer to a model by its id, so moving an agent to another provider changes `model = @claude` and nothing else.

### An agent

Agents are written in `Service`, as workflows are:

```text
Agent(shipping-assistant)
  description = "Answers questions about shipping costs"
  model = @claude
  instructions = "You answer questions about the cost of shipping parcels. Use the shipping-cost tool for every price, and never guess one."
  prompt = {{ params.question }}

  Params
    question: string

  Result
    answer: string

  Tools
    Workflow(@shipping-cost)
```

- `instructions` tell the model what it is and what it does. They are the same on every run, which lets the provider cache them, so anything that differs per run goes in the `prompt`. Long instructions can be written as Mustache text, `(mus){{ ... }}`, which can span lines, or kept in a [file](#values-from-files).
- `Params` and `Result` work as they do for a workflow. The model is asked for an answer in the shape of the `Result`. An answer that doesn't have that shape gets one more turn, in which the model is told what is wrong with it. Without a `Result`, the answer is text.
- `Tools` lists what the model may call: `Workflow(@id)` for a workflow, and `Agent(@id)` for another agent. There is nothing else to define. The model sees a tool as the workflow describes itself: its id is the tool's name, its `description` is the tool's description, and its `Params` schema is the tool's input. So write a workflow's `description` for the model too, saying what the workflow does and when to call it, or give the tool a `description` of its own.

A run stops after `maxTurns` turns (10 by default) or `timeout` milliseconds (120,000 by default), or when it has spent its `tokenBudget`: the tokens its model calls read and wrote. The budget is checked before each call, so a run can go over it by the last one. A run fails when the model declines to answer.

### Calling an agent

A handler calls an agent as it calls a workflow, with `Agent(@id)` instead of `Workflow(@id)`, and its responders read the result as `agent`:

```text
Handler
  Agent(@shipping-assistant)
    params
      question = {{ request.body?.question }}

  Responders
    Responder
      body
        answer = {{ agent.answer }}
```

A workflow can run an agent with an `AgentStep`, or ask a model a single question, such as to classify or summarize something, with a `PromptStep`. Both store what they get in the state. See the [Reference](reference.md#agentstep).

### Keeping an agent to its task

A model decides what to call and with what. Three things keep it to what the script intends:

- **It can only call its tools.** An agent has no other way to reach a system.
- **The script can fix a tool's parameters.** A tool's `params` are values that the model neither chooses nor sees, such as the customer a request is for, so that it can only look up that customer's orders:

  ```text
  Tools
    Workflow(@find-orders)
      params
        customerId = {{ params.customerId }}
  ```

  A parameter the script fixes stays fixed in a run in which it has no value, such as a `customerId` the request didn't give. The model still can't see or choose it, and a call of the tool fails rather than run without it. To give such a run a value all the same, write the default in the expression, as in `{{ params.region ?? "EU" }}`.

- **Every tool checks its arguments.** A workflow rejects parameters that don't match its `Params`, and the model is told what is wrong.

Tessere can't yet ask a person to approve an action, so give agents tools that only read, or that are safe to repeat.

### Agents that work together

An agent can be another agent's tool, as `Agent(@id)` in its `Tools`: a specialist, perhaps on a cheaper model, which works out its answer with its own instructions and tools, and gives back only that answer. The agents a run calls share its `tokenBudget`, and its `timeout` bounds them: when the run ends, they stop calling their models too, and report that they were cancelled. A `PromptStep` in a workflow that is a tool draws on the budget, and stops, in the same way. The other steps of such a workflow finish on their own. Agents can't call each other in a cycle, and `tessere validate` reports it.

### Streaming a run to a client

A run of an agent takes seconds, and a chat page shouldn't show nothing until it ends. Give the call a `Stream` block, and a client that asks for server-sent events, with `Accept: text/event-stream`, gets the answer as the model writes it:

```text
Agent(@shipping-assistant)
  params
    question = {{ request.body?.question }}

  Stream
    events = ["tool.started", "tool.completed"]
```

The client receives these events, in this order:

- `start`, when the agent has accepted its parameters;
- the answer as it grows: `partial` events for an agent with a `Result`, each holding the whole answer so far, or `text` events for one without, each holding more of the text;
- `result`, last, with the status and body the responders give.

Once the stream has started, the HTTP status is 200 whatever follows: the `result` event holds the status the responders gave. If the run fails, the last event is `error` instead of `result`, with the response the listener gives, such as a 500. An agent with a `Result` whose answer doesn't have its shape sends `retry` before it tries again. While nothing happens, the stream sends a comment, `: keep-alive`, which clients ignore.

A client that doesn't ask for a stream, such as `curl` without the header, gets the JSON response as before, so one route serves both. A request answered before the agent starts gets the usual response, without a stream: a 400 from a validator, or a 500 for parameters the agent rejects.

Nothing about the run itself is sent unless you name it. `events` lists the events a client may see, such as an agent's `tool.started`, or a workflow's `step.completed`, which makes a `Workflow(@id)` call worth streaming too. A `*` stands for one word, as in `tool.*`. An event is sent with only the fields of its data that are safe to show, such as a tool's name or a duration, and never with parameters, results or error messages. The [Reference](reference.md#events) marks them. `tessere validate` reports a name that no block declares.

- **`nested = true`** adds the events of the workflows and agents the call runs, such as the tools of an agent it calls.
- **`nestedText = true`** adds what the models of those agents write. Leave it off unless the client may see everything they see: a nested agent's text can quote what its tools returned and its instructions, and nothing checks it on its way.
- **`Event` blocks** send an event in your own form, under the block's id. Their `data` reads `event`, with all of its data, so a field you send there is your decision:

  ```text
  Stream
    Events
      Event(status)
        on = "tool.started"
        data
          text = "Looking up the price…"
  ```

If the client goes away, the agent stops, and the request is logged as `request.cancelled`. A workflow that is streamed isn't stopped: its steps run to the end. [examples/hello-agent](../examples/hello-agent/index.tess) serves a chat page, [chat.html](../examples/hello-agent/chat.html), which reads the stream with `fetch`.

### Offering workflows and agents over MCP

An `McpListener` offers workflows and agents as tools to agents elsewhere, such as Claude or ChatGPT, over the Model Context Protocol (MCP). It is a listener like any other: it has a port, and each request it gets is handled on its own. Offering a workflow needs no agent or model of your own.

```text
McpListener(shipping-tools)
  description = "Shipping tools for AI agents"

  Config
    port = 8090
    path = "/mcp"

  Session
    clientId = {{ request.headers['x-client-id'] }}

  Tools
    Workflow(@shipping-cost)

    Agent(@packaging-advisor)
      description = "Advises how to pack an item so that it arrives undamaged."

      Progress
        events = ["turn.completed"]
```

A client finds the tools at `http://<host>:8090/mcp`. There is nothing else to define: a tool's name is the id of its workflow or agent, its description is the workflow's or agent's `description`, and its input is the `Params` schema. So write those for the agent that will read them: say what the tool does and when to call it, describe each parameter, and give the tool a `description` of its own where clients need other words. A `Result` that is an object, and isn't nullable, is the tool's output schema, and the result is given to the client as JSON.

As for an agent's own tools, the script can fix a parameter, so that a client neither sees nor chooses it:

```text
Tools
  Workflow(@find-orders)
    description = "Finds a customer's orders"
    params
      customerId = {{ session.clientId }}
```

A tool's `params` read `request`, which holds the request's `headers`, and `session`. A parameter bound this way stays bound for a request in which it has no value, such as one without the header: the call is rejected rather than run without it.

Arguments that a workflow rejects come back to the client with what is wrong with them, so that the calling agent can correct them. A workflow that fails comes back as a failure without details, which are in the app log. A tool's `Progress` block works like a `Stream`: it chooses which of the run's events reach a client that asks for progress.

The listener doesn't check who calls it. Put it behind a gateway that does, or give it a `host` that only trusted clients reach. It does keep web pages out, which a browser on the same machine could otherwise let reach it through DNS rebinding: it refuses a request from a web page whose host isn't `localhost`, `127.0.0.1` or `[::1]`, unless `allowedOrigins` names it, and, while it listens on a loopback address, such as with `host = "127.0.0.1"`, a request for any other host, unless `allowedHosts` names it. Clients that aren't web pages, such as Claude Code, aren't affected. See the [Reference](reference.md#mcplistener), and [examples/hello-mcp](../examples/hello-mcp/index.tess), which needs no API key and says how to add it to an MCP client.

### Using tools from MCP servers

An `McpConnector` goes the other way: it calls the tools of an MCP server elsewhere. A workflow calls one of them with a `ConnectorStep`, whose `options` name the tool and give its `arguments`. An agent offers them to its model with `Connector(@id)` in its `Tools`, beside its workflows:

```text
Config
  shipping_token = %secret(SHIPPING_TOKEN)%

McpConnector(shipping)
  Config
    url = "https://shipping.example.com/mcp"
    headers
      Authorization = "Bearer {{ config.shipping_token }}"

Agent(shipping-assistant)
  // model, instructions, ...
  Tools
    Connector(@shipping)
      include = ["shipping-cost", "delivery-time"]
```

The token is read in the service's `Config`, the only place a placeholder is read, and the header is built from it with a template.

A step names the tool and gives its arguments:

```text
ConnectorStep(cost)
  connector = @shipping
  options
    tool = "shipping-cost"
    arguments
      weight = {{ params.weight }}
      country = {{ params.country }}
```

The step stores what the tool gave: `structuredContent`, an object, if the tool gives one; `text`, the text of its answer; `content`, the answer as MCP holds it; and `isError`. Read `state.cost.structuredContent` for a tool that describes its output, and `state.cost.text` otherwise.

The connector connects to the server the first time it is used, so a server that is down fails that step, not the start of the service. A step's call is made once: `retryCount` tries a call again only for a tool that the server marks as safe to repeat, which the connector learns when an agent lists the tools.

The agent lists the server's tools when a run starts, and the model sees each one as the server describes it. Name the tools the model may use with `include`. Without it, the model gets every tool the server offers, which can change when the server does. A `prefix`, such as `prefix = "shipping_"`, keeps the tools of different servers apart.

A tool that reports a failure is an answer: a `ConnectorStep` stores it with `isError`, and the model is told what the tool said. A server's descriptions and results reach the model, which may follow what they say, so use servers you trust. See the [Reference](reference.md#mcpconnector), and [examples/hello-mcp-client](../examples/hello-mcp-client/index.tess), which uses the tools of hello-mcp.

## Testing scripts

A test runs part of your script, with the systems it calls replaced by mocks you describe, and checks what comes out: one step of a workflow, a whole workflow, an agent, a listener's handling of one event, or an app's command, given a command line. Tests are written in the script language, in files named after what they test, such as `quote-shipping.test.tess` beside `quote-shipping.tess`:

```text
TestSuite
  Test(to-the-netherlands)
    Workflow(@quote-shipping)
      params
        country = "NL"
        weight = 2

    Expect
      result
        cost = 6.95
```

`tessere test --path .` runs every test file under the current directory, each checked as part of the script that holds the file it tests. No test reaches a real system, so a test gives the same result on every run and every machine, needs no credentials, and can run in CI beside `tessere validate`.

[Testing Tessere scripts](testing.md) is the guide to writing and running tests: testing workflows, steps, agents, listeners and commands; mocks of connectors, models, workflows and agents; expectations, fixtures and suites; and the test files of a project of many files.

## Command-line apps

A script can describe a command-line app rather than a service: a tool your team runs in a terminal or in CI, which does what one of your workflows or agents does, once, and exits. Its root block is `App`, and in place of listeners it has **commands**. Each command reads what its command line gives, calls a workflow or an agent with it, and writes what that gives to the terminal, with an exit code that shells and CI read.

Apps run on a distribution of apps, such as the CLI Distribution, which has the connectors, workflows, agents and logging of the Standard Distribution, and no listeners:

```bash
npm install -g @tessere/tessere-cli
tessere-cli run --script hello-app/index.tess -- hello --name Ada
# Hello, Ada!
```

The app's command line comes after `--`. Without one, the app shows its help, which it writes from the descriptions of its commands, arguments and options. [examples/hello-app](../examples/hello-app/index.tess) is the smallest app:

```text
App
  name = "Hello, app"
  // What users type, which the help shows.
  command = "hello-app"
  version = "1.0.0"

  Command(hello)
    description = "Greets someone"

    Arguments
      Argument(name)
        description = "Who to greet"
        directives = ["-n", "--name"]

    Options
      Option(shout)
        description = "Greets in capitals"
        type = "switch"
        directives = ["-s", "--shout"]

    Workflow(@greet)
      params
        name = {{ command.arguments.name }}
        shout = {{ command.options.shout }}

    Outputs
      Output(text)
        stdout = {{ workflow.greeting }}

  Workflow(greet)
    ...
```

- **Arguments and options.** An `Argument` must be given by every line that runs its command; an `Option` may be, and has its `default` when it isn't. Each is a `value`, the text after its directive, a `switch`, `true` when it is given, or an `enum`, one of its `values`. Expressions read them as `command.arguments` and `command.options`, as text, so convert them in `params`, as `Number(command.options.weight)`. The app's own `Options` are taken by every command, and every app has `--quiet`, `--nocolor`, `--version` and `--help`.
- **Outputs.** A command writes the first of its `Outputs` whose `condition` holds: text to `stdout` or `stderr`, as it is, with color tags such as `<error>` shown on a terminal and left out elsewhere, or anything else as JSON, and an `exitCode`. Without an output that holds, it writes nothing, and exits with 0. Outputs that several commands share go in the app's `Outputs`, and a command refers to one as `Output(@id)`.
- **When a command fails,** it writes its `Output(failed)`, or the app's, which read why as `error.message`, or else `hello-app hello: <why>` to stderr, and exits with 1. A line the app can't read, such as one without a required argument, gets the command's help, and runs nothing.
- **Testing and debugging.** `tessere-cli test` runs the tests of an app's workflows and agents, as for a service, and of its commands: `Command(@hello)`, with `args = ["--name", "Ada"]`, runs the command with that line, and the test checks its `reply`, its `exitCode` and what it wrote to `stdout` and `stderr`, without color ([Testing a command](testing.md#testing-a-command)). `tessere-cli debug --script <file> -- <line>` runs the app once in debug mode, for VS Code, with breakpoints on its commands, calls and outputs. The log goes to stderr, from `warn` up; `LOG_LEVEL=info` shows a record for each command.

The [Reference](reference.md#app) lists everything an app and its commands take.

## Logging

A Tessere service writes two logs:

- The **system log** is about the service itself, such as a listener starting or a port in use. It is for the people who run the service, and Tessere sets it up.
- The **app log** is about what your application does, such as each request it answers or a step that failed. It is for you. The blocks of your script report it as **events**, such as `request.completed`, and the logger writes them as records.

Written as JSON, an app record looks like this:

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
  "session": { "id": "…" },
  "trace": { "id": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "00f067aa0ba902b7", "sampled": true }
}
```

- `stream` says which log a record belongs to.
- `component` is the block that reported it.
- `session.id` ties together the records of one request.
- `workflow`, where it applies, names the workflow and the step that was running.
- `trace`, while [traces](#traces-and-metrics) are on, names the trace and the span of the code that wrote the record.

### Finding a request's records

Tessere gives each request's session only its `id`. To find a request's records by something you know, such as the id it came in with or the tenant it belongs to, give the listener a `Session` block, which takes those values from the request:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
  // ...
```

Every record of the request then holds them in its `session`, beside the `id`, as in `"session": { "id": "…", "requestId": "…" }`. The `id` is Tessere's, so `tessere validate` refuses a `Session` that gives one. Nothing else of the request reaches the log, so leave out anything that shouldn't be logged, such as an `authorization` header. Workflows can't read the session: pass what a workflow needs through the handler's `params`.

While [telemetry](#traces-and-metrics) is on, every span of the request's run carries the session's `id` as `tessere.session.id`, and each of its values as `tessere.session.<name>`, without the script naming them: the listener's span, its routes', and those of the workflows, steps, agents and connectors that the request runs. So a trace is found by such a value, and every span of it can be searched by it:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
    tenant = {{ request.headers["x-tenant-id"] }}
  // ...
```

Both `requestId` and `tenant` are then on every span of the request. Values are recorded as a [`Telemetry`](#naming-values-telemetry) value is, and a value that is null adds nothing. A span takes at most 16 values and 4 KiB of their text, the first ones in the order the `Session` gives them. What doesn't fit is left out, and `tessere.session_dropped` counts it. A request that a workflow sends to the same service is a new run with its own session, so a span carries the session of the run it starts in. Every record that an [`OpenTelemetrySink`](#logs-and-traces-together) exports carries the same attributes, so a backend finds a request's records and its trace by the same value. Metrics carry none of it.

What you put in the session goes on every span and every exported record, and both leave the service. Keep credentials out of it, and personal data you don't want in traces or in the log backend.

Every listener also takes a [`Telemetry`](#naming-values-telemetry) block, of values of your own, each an expression, as a workflow does, and so does an app's `Command`. Their values go on the span of the request, the call, the message or the run as `tessere.telemetry.<name>`, and those of what is a route to the listener on its own span: a route's, a GraphQL `Query`'s, `Mutation`'s or `Field`'s, a `Schedule`'s or a `Watcher`'s. An MCP tool's `Telemetry` goes on the span of the request that called it, since a tool has no span of its own:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
  // On the span of each request: which client sent it.
  Telemetry
    client = {{ request.headers["x-client"] }}
  Routes
    Route(order)
      method = GET
      path = "/orders/{id}"
      // On the route's span: which order.
      Telemetry
        order = {{ Number(request.params.id) }}
      // ...
```

The listener's `Telemetry` reads what its `Session` reads, the event as it came in, such as `request`, and `session`; a route's, a field's, a schedule's, a watcher's or a command's also reads what it called, `workflow` or `agent`, a route's `request` as its handlers read it, and a command's `error`, and an MCP tool's only `request` and `session`. None reads `vars`. A value that reads a part of `workflow` or `agent` that the `Result` of what was called marks `sensitive` is recorded as `‹sensitive›`, as a step's value is in a workflow's `Telemetry`. So is one that reads a part that the `Result` doesn't describe, without one or as `any`, such as an agent's text answer, when what was called holds anything `sensitive`, in its `Params`, its `Result`, or, for an agent, what its tools give, since the model may repeat it. `tessere validate` refuses a value that reads a header that holds credentials or a client's address, such as `authorization`, `cookie` or `x-forwarded-for`, or all the headers, such as all of `request.headers`, a gRPC call's `metadata` or a Kafka message's `message.headers`: read the header you need by its name. So it does a query parameter that holds credentials or a signature, such as `token`, or all of `request.query`, an OpenAPI route's cookie, such as `request.cookies.session`, and, where a value may read either, one whose reads it can't tell, such as a Mustache template with a section. A value you copy from a credential header into the `Session`, such as `token = {{ request.headers.authorization }}`, is yours to keep: it goes on every span of the run, and a `Telemetry` value that reads `session.token` records it too, so keep credentials out of the session. The [Reference](reference.md#telemetry) lists what each listener's `Telemetry` reads.

### Levels

Each record has a level: `trace`, `debug`, `info`, `warn`, `error` or `fatal`. A log is written from a minimum level up. Each event has a fixed level, which the Reference lists with [every event](reference.md#events). `LOG_LEVEL` sets the system log's level, `info` by default. For the app log:

- at `info`, you get one record for each request, and records of what went wrong;
- at `debug`, you also get each workflow and each step, with what it produced.

### One log by default

Until a script sets up its app log, both logs go to the same place, at the same level. That is stdout, at the level `LOG_LEVEL` gives: in a terminal, as lines for reading, in color, and in a file, a pipe or a container's log, as JSON lines. So a plain `tessere run` shows the engine and the application together, with nothing to set up. `LOG_FORMAT` picks one format wherever the log goes: `json`, `pretty` or `auto`, the default.

### The Logger block

To give the app log a level and a destination of its own, add a `Logger` block to the service:

```text
Logger
  level = {{ config.app_log_level }}

  Sinks
    ConsoleSink
      output = "stderr"
      format = "pretty"
```

`level` is the app log's level, and `Sinks` lists where its records go. A `ConsoleSink` writes them to stdout or stderr, as JSON lines (`format = "json"`), in a format for reading in a terminal (`format = "pretty"`), which is in color when the terminal can show it (`color = false` turns that off), or, by default, in whichever of the two suits where they go (`format = "auto"`). Leave out `level` to keep the system log's, or `Sinks` to keep its sinks. A script can't change the system log.

### More detail for one workflow or step

`logLevel` on a `Workflow` or a step replaces the app log's level while it runs, for everything it does, including the calls its connectors make. Set it to `debug` on a step you are investigating, and the step's records show even when the app log is at `info`:

```text
ConnectorStep(stock)
  logLevel = "debug"
  connector = @warehouse
  options
    …
```

If both the workflow and the step set a level, the step's wins.

### Records of your own

A `LogStep` writes one record, with a level, a message and data that you choose. With a `condition`, it writes only when the condition holds:

```text
LogStep(order_refused)
  condition = {{ params.quantity > state.stock }}
  level = "warn"
  message = "Order for {{ params.item }} refused: not enough stock"
  data
    item = {{ params.item }}
    wanted = {{ params.quantity }}
```

The message, like the data, is worked out each time the step runs, so it can say which order a record is about: write it as plain text, as a template like this one, or as an expression that gives text. The level is the same for every record of the step. The record is written if its level is at or above the level that applies where the step runs. A log step produces no value: it leaves the state and the workflow's result as they were.

### Shaping records with a layout

A `Logger` block's `layout` shapes each app record into the fields your organization's logging standard asks for. Its values are evaluated for each record. They can read `log`, the record itself (`log.workflow` names the workflow and step it belongs to), and also `session`, `workflow`, `vars` and `config`. A field whose value is undefined is left out:

```text
Logger
  layout
    "@timestamp" = {{ log.timestamp }}
    message = {{ log.message }}
    request_id = {{ session?.requestId }}
    step = {{ log.workflow?.stepId }}
```

A layout can't read the request itself: take what the log needs from it in the listener's `Session` block. A script can't change the system log's layout.

Every sink of the app log gets what the layout gives. A `ConsoleSink` writes it in place of the record. An `OpenTelemetrySink` takes the timestamp, level, message and trace from the record itself, and exports each field of the layout as an attribute beside its own, so the layout also says what more of a request leaves the service over OTLP ([Logs and traces together](#logs-and-traces-together)). Whatever the layout, it exports the session's `id` and each of its values, as the spans carry them.

### When a sink fails

Logging never slows a request down or fails it: records are delivered after the code that wrote them has moved on. A sink that can't deliver, such as an `OpenTelemetrySink` whose collector is down, keeps the records to try again, up to 2048 of them. Beyond that it drops the least important: debug records before warnings and errors, and of records at the same level, the latest, so that the start of the problem is kept.

The service says so in its system log, at most once a minute for each sink, or on stderr if the sink that fails is the system log's only one:

```json
{
  "timestamp": "2026-11-11T09:30:12.418Z",
  "level": "WARN",
  "stream": "system",
  "message": "A log sink failed to deliver records",
  "event": {
    "name": "sink.failed",
    "sink": "OpenTelemetrySink",
    "streams": ["app"],
    "error": "connect ECONNREFUSED 10.0.4.7:4318",
    "failures": 1,
    "held": 12
  }
}
```

A `records.dropped` record, at `error`, says how many records were lost, and a `sink.recovered` one, at `info`, that the sink delivers again. When the service stops, its sinks have 5 seconds to deliver what they hold. What they haven't delivered by then is reported on stderr.

[examples/logging](../examples/logging) puts all of this together, and shows what each log contains.

## Traces and metrics

A log says what happened. A **trace** shows where the time of one request went: it is a tree of **spans**, one for each piece of work, such as the request, the workflow its handler ran, each step of the workflow, and each call a step made, each with when it started, how long it took and how it ended, inside the span of the work that started it. A trace follows a request into the services it calls, and on into theirs, as long as they record traces too. **Metrics** count and time the same work over all requests, such as how long requests take, so that a dashboard can show a service's latency and its errors.

Tessere records both with [OpenTelemetry](https://opentelemetry.io), the open standard that most monitoring backends accept, and exports them over its protocol, OTLP, to an OpenTelemetry Collector or straight to a backend. Telemetry is off until you turn it on, and costs nothing while it is off.

### Turning it on

Set `TESSERE_TELEMETRY` to `true`, and say where to send the telemetry with OpenTelemetry's own variables:

```sh
TESSERE_TELEMETRY=true
OTEL_SERVICE_NAME=orders
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
tessere run --script service/index.tess
```

When the service starts, it writes what it exports, and where, to the system log:

```text
2026-11-29T09:30:12.418Z INFO  system Telemetry is on {"service":"orders","instance":"9fc88217-…","traces":"http://otel-collector:4318/v1/traces (http/protobuf)","metrics":"http://otel-collector:4318/v1/metrics (http/protobuf)","logs":"http://otel-collector:4318/v1/logs (http/protobuf)","sampler":"parentbased_always_on","propagators":"tracecontext"}
```

- `OTEL_SERVICE_NAME` names the service in the backend. Without it, the service is named for the `name` of the script's `Service`, and its `version` is the service's version.
- `OTEL_EXPORTER_OTLP_ENDPOINT` is where OTLP is sent, `http://localhost:4318` by default, over HTTP as protobuf. `OTEL_EXPORTER_OTLP_PROTOCOL=http/json` sends JSON instead. gRPC isn't available.
- `OTEL_EXPORTER_OTLP_HEADERS` gives each export headers, such as the key a hosted backend asks for: `OTEL_EXPORTER_OTLP_HEADERS=x-api-key=…`.
- `OTEL_RESOURCE_ATTRIBUTES` describes the service further, such as `deployment.environment.name=production`.

The variables can be in the `.env` file beside the script too. The [Reference](reference.md#telemetry) lists every variable the service reads.

To try it on your machine, run a backend that receives OTLP and shows traces, metrics and logs, such as Grafana's `grafana/otel-lgtm` image, and open Grafana on port 3000:

```sh
docker run --rm -p 3000:3000 -p 4318:4318 grafana/otel-lgtm
TESSERE_TELEMETRY=true tessere run --script service/index.tess
```

With `OTEL_TRACES_EXPORTER=console`, the spans are written to stdout instead, among the log's lines.

[examples/hello-telemetry](../examples/hello-telemetry) runs a service whose logs, traces and metrics go through a collector to Loki, Jaeger and Prometheus, with Grafana on top.

### What is recorded

A trace mirrors the script. Each block that acts while an event is handled has a span, named as the script writes the block, nested as the blocks nest, so that a span is found in the script by its name. This request to a service that has a `Route(order)`, whose handler calls a workflow, gives:

```text
HttpListener(api)                    server
└─ Route(order)
   └─ Handler
      ├─ Validator                   tessere.validator.passed = true
      ├─ Workflow(@order)
      │  ├─ DataStep(order)
      │  ├─ HaltStep(unknown)        tessere.condition = false
      │  ├─ ConnectorStep(stock)
      │  │  └─ HttpConnector(@warehouse)   client
      │  └─ DataStep(result)
      ├─ Responder(unknown)          tessere.condition = false
      └─ Responder(found)
```

- **A block's span is named as the script writes it:** `Route(order)`, and `Handler` for a block without an id. A block the script reaches through a reference has an `@`, as in the debugger's call stack: a handler's `Workflow(@order)` is the run of `Workflow(order)`, and a step's `HttpConnector(@warehouse)` the call of `HttpConnector(warehouse)`. A call block and what it runs are one span. A name never holds anything of a request, such as its path or an item's index.
- **Blocks that only hold others have none:** `Routes`, `Handlers`, `Steps`, and the `Service` itself, which is the resource: `service.name`, which a trace view shows in front of each row. Nor have `Session` and `Telemetry`, which hold values rather than act: the session's id and values are attributes of every span of the run, and a block's `Telemetry` values attributes of its own span.
- **The span of an event is the outermost of the service's work:** an `HttpListener(api)`, `OpenApiListener`, `GrpcListener`, `SoapListener`, `GraphqlListener` or `McpListener` span for a request or a call, a `KafkaListener` or `AmqpListener` span for a message, and a `ScheduleListener`, `FilesystemListener` or app `Command` span, which starts a trace of its own, for a run. It keeps what the protocol's conventions call it by in attributes: `http.request.method` and `http.route`, `rpc.service` and `rpc.method`, `graphql.operation.name`, `messaging.destination.name`, `mcp.method.name`. A Kafka or AMQP listener's span holds a span for each route it tried, and a message no route took has the listener's span too, holding only a `Route` span for each route of its topic, whose `tessere.condition` is false.
- **A call to another system is the innermost span of the call**, `client` or `producer`: `HttpConnector(@warehouse)`, `OpenApiConnector(@stock)`, `McpConnector(@github)`, `GrpcConnector(@stock)`, `SoapConnector(@crm)`, `RedisConnector(@cache)`, `KafkaConnector(@bus)`. A connector with declared queries, such as a PostgresConnector's, has a span for the call, `PostgresConnector(@db)`, which covers its retries, and `Query(@order-by-id)`, the client span of each attempt, with `db.operation.name` and `tessere.query.id`. A connector gives a span for each attempt it makes, a Kafka or an AMQP connector one for each send, since neither sends again.
- **A step that runs, and its workflow**, such as `Workflow(@order)` and `ConnectorStep(stock)`, with the file and the line where the script writes them, `code.file.path` and `code.line.number`; the line counts from 1, as your editor does. A switch's span is `SwitchStep(price)`, which names the case it took in `tessere.step.case`, and holds the span of the case that ran, `Case(premium)` or `Default`. A for-each's span holds the span of each run of its step, told apart by `tessere.step.index`.
- **An agent** is `Agent(@support)`, a call to a model is `AnthropicModel(@claude)`, with the tokens it used, and each tool it calls is the span of what the tool starts, `Workflow(@find-order)` or `McpConnector(@github)`, which carries `gen_ai.tool.name`.
- **A GraphQL request** has a span for each field that the script resolves, `Query(orders)` and `Field(Order.customer)`, one for each field by its path, however many items a list has, with `tessere.field.count` for how many it resolved.

**Conditions.** A block whose condition is evaluated has a span, with the result as `tessere.condition`. A span whose condition is false ends at once, and doesn't fail: a step skipped, a responder that didn't hold, an app's output that doesn't apply. So a trace shows what a request was tried against, and why a block didn't run. A block that was never tried has no span, such as the responders after the one that answered. A validator's `condition` is a check, so its span has `tessere.validator.passed` instead. A switch's cases that don't run have none.

**Failures.** A span that failed says so, with the error's code. An error is recorded on the span of the block where it occurred, such as the connector's call that was refused, and fails the spans it passes through, such as the step, the workflow and the handler, up to the block that handles it. A request answered with a 5xx fails its route's span and the listener's; one answered with a 4xx doesn't, since the fault is the client's. A run whose parameters are refused is a failed call: its `Workflow(@order)` span has the error, `WORKFLOW_INVALID_PARAMS`, and no steps. A condition or a mapping of a route that throws fails the route's span with its own error.

The metrics follow OpenTelemetry's conventions where it has them: `http.server.request.duration`, `http.client.request.duration`, `db.client.operation.duration`, `gen_ai.client.operation.duration` and `gen_ai.client.token.usage` among them, with Tessere's own beside them, such as `tessere.workflow.duration`. Durations are exported in seconds, as the conventions measure them. The [Reference](reference.md#telemetry) lists them all.

What a trace holds by default: the blocks that ran, their outcomes and timings, the script's ids, and a request's session. It holds no bodies, headers or query strings of requests and responses, and never a URL's user and password, no values of a statement's parameters, no messages, documents or files, no workflow parameters, results or state, no prompts or answers, and of a session its `id` and its values, which every span carries ([Finding a request's records](#finding-a-requests-records)). The bodies, headers, query strings, statement parameters, messages and file paths of a connector's calls are the exception, when the operator captures `calls`, the query, headers and bodies of an HTTP or OpenAPI listener's requests and responses, when the operator captures `requests`, and a model's prompts and answers and the arguments and results of tool calls, when the operator captures `prompts`. Traces are often kept longer, and read by more people, than logs. The script adds values to the span of a workflow, an agent, a step, a listener or a route with [`Telemetry`](#naming-values-telemetry), and the operator adds payloads for an incident with [capture](#capturing-values-for-an-incident), which is off by default.

A span that failed carries its error's message, which may quote what another system answered, but never a secret of the script: the values that its `%secret(NAME)%` placeholders read are recorded as `‹secret›` wherever they appear in what a span records, its attributes and its error's message among them. A secret is masked as it is written, so some copies of it aren't caught: a value made from a secret, such as a header of Basic authentication, a token signed with a secret, or one fetched while the service runs; a secret that another system's error quotes escaped, such as inside JSON; and the secrets of a service written in TypeScript, which has no script to give them.

### Naming values: Telemetry

By default a span holds no value of a request. To find a trace by what a request was about, and to see what a block worked on, a workflow and its steps can name values for their span, in a `Telemetry` block. It is a block of Tessere's, written as `Config` and `Session` are, with its values below it. Each entry is an expression or a literal, and goes on the span as `tessere.telemetry.<name>`:

```text
Workflow(order)
  // ...
  // On the span of each run: which order, and what stage it was at.
  Telemetry
    order = {{ params.id }}
    stage = {{ state.order?.status }}
  Steps
    DataStep(order)
      // ...
    ConnectorStep(stock)
      condition = {{ state.order.status === "awaiting stock" }}
      // ...
      // Which item the warehouse was asked for.
      Telemetry
        item = {{ state.order.item }}
```

Every step type of `@tessere/workflow` takes `Telemetry`, and so does the workflow. So do an `Agent` and the steps of `@tessere/agent`, `AgentStep` and `PromptStep`. So do every listener and what is a route to it ([Finding a request's records](#finding-a-requests-records)): the routes of an HTTP, OpenAPI, gRPC, SOAP, Kafka or AMQP listener, a GraphQL listener's `Query`, `Mutation` and `Field` blocks, an MCP listener's tools, a schedule listener's `Schedule` blocks and a filesystem listener's `Watcher` blocks; and so does an app's `Command`. The session's values need no naming: every span of the run carries them.

- **When it runs.** The expressions are evaluated once the block's work is done, also when it failed, and only while telemetry is on and the span is recording: with telemetry off, or in a trace that isn't sampled, nothing is evaluated. A step whose `condition` is false has nothing to report, and a run whose parameters are refused has none either, since `params` doesn't hold what its `Params` promise.
- **What they read.** A workflow's `Telemetry` reads `config`, `params` and `state`, which holds what its steps left. A step's reads the same, with its own value under its id: `state.ask.status` in `ConnectorStep(ask)` is its answer. Inside a ForEachStep, a step also reads `item` and `index`. A step that failed has no value under its id, so write `state.ask?.status`. A step without an id, such as a case's step, has no value of its own. An agent's `Telemetry` reads `config`, `params` and `result`, its answer, which a run that failed doesn't have, so write `result?.answer`. There is no `vars`.
- **Names.** A name has no dot, which `tessere validate` refuses, as it does an expression that reads `vars`.
- **One type for each name.** A trace view searches `tessere.telemetry.order = 3` as a number, so a block that gave `"3"` as text wouldn't be found by it. Give a name one type wherever it appears, with `Number(…)` where it is needed. `tessere validate` warns of a name that gets two types, where it can tell: from a literal, a template, or an expression that only reads a path whose schema gives its type.
- **What is recorded.** A value is converted as the session's values are: text, numbers and booleans as they are, a list of them as a list, and anything else as its JSON text. A value that is `undefined` or `null` adds nothing. Text is cut at 4096 characters, ending with `…`, and the script's secrets are masked as `‹secret›`.
- **Sensitive values.** A value whose expression reads something that a schema marks `sensitive`, such as a property of `Params`, of a step's `Result` or of a for-each's `Item`, is recorded as `‹sensitive›`, whole, as is one that contains or may hold such a value. A literal is recorded as it is, and a template is masked only when one of its expressions is. A step's value or an `item` may hold a copy of a sensitive one, so while the workflow marks anything `sensitive`, the value of a step without a `Result`, `item` in a for-each without an `Item`, and a part of either whose schema is `any`, `Result: any` included, are masked too: give them a schema that describes what you record. An agent's answer may repeat what the model read, its parameters and what its tools gave: so while its `Params`, its `Result`, or a workflow or an agent among its tools marks anything `sensitive`, a part of the answer that its `Result` doesn't describe, a text answer without one included, is masked too, in the agent's own `Telemetry`, and in a step's or a route's that reads what the agent gave. An expression whose reads the engine can't tell counts as reading everything in its scope. `tessere validate` warns of an expression that reads a sensitive `params` or `item` path, and of one whose reads it can't tell where a sensitive value is in scope, so that you see that the value is there and that it is masked. It doesn't know what an agent's tools give, so it warns of fewer values than are masked.
- **When an expression fails.** An expression that throws, such as `{{ state.order.item }}` when `state.order` is null, records nothing under its name, and never fails the block: `Telemetry` describes the work, and doesn't change it. The workflow, or the agent for its own `Telemetry`, writes a `warn` record, `telemetry.failed`, with the `block`, such as `ConnectorStep(stock)`, the `name`, the `location` of the expression, as `file:line:column`, and the `error`'s message. It writes it the first time that block's name fails, and not again. The metric `tessere.telemetry.failures`, by `tessere.block.type`, `tessere.block.id` and `tessere.telemetry_name`, counts every failure.
- **The old `traced`.** A script written before `Telemetry` named these values in a lower-case `traced`, and a listener's or a command's list of the session's values, such as `traced = ["requestId"]`. `tessere validate` refuses both, with a fix: rename the first to `Telemetry`, its values unchanged, and remove the list, since every span carries the session's values.
- **In tests.** `tessere test` runs each test with telemetry on, through a handle that exports nothing, so that `Telemetry` is evaluated. A test whose run writes a `telemetry.failed` warning fails, and points at the expression, also when the block's `logLevel` leaves warnings out of the log.

### Capturing values for an incident

During an incident you want more of a failed request than its blocks and their outcomes: what the request held, what a workflow was given and gave back, what each step produced, and what a call to another system sent and got back. The operator can turn that on for the whole service, with these settings:

```sh
TESSERE_TELEMETRY=true
TESSERE_TELEMETRY_CAPTURE=params,results,outputs,calls,requests,conditions
TESSERE_TELEMETRY_CAPTURE_WHEN=failed
TESSERE_TELEMETRY_CAPTURE_HEADERS=content-type,x-request-id
```

`TESSERE_TELEMETRY_CAPTURE` is a comma-separated list of kinds. It is empty by default, so that nothing is captured:

| Kind         | What a span captures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params`     | A workflow's or an agent's parameters, also those that were refused, masked by its `Params`, as `tessere.params` on the span of the run, `Workflow(@order)` or `Agent(@support)`; and an app's command's arguments and options, on the span of its run, `Command(quote)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `results`    | Its result, masked by its `Result`, also one that its `Result` refused, such as an agent's answer that didn't have its shape, as `tessere.result` on the same span; and what a command wrote, and its exit code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `outputs`    | Each step's value, as `tessere.output` on the step's span, a case's step and each run of a for-each included. It is masked as the step's `step.completed` event masks it: by the step's `Result`, and by that of the workflow or the agent it calls, also when its `Result` refused it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `calls`      | What a connector sent and got back, on the span of each attempt, send or operation, such as `HttpConnector(@shop)`: an HTTP call's URL with its query, as `url.full`, the headers you name, as `http.request.header.<name>` and `http.response.header.<name>`, and the bodies, as `http.request.body.content` and `http.response.body.content`, a GraphQL call's document and variables among them; a statement's parameters, as `db.query.parameter.<name>`; a gRPC or SOAP call's metadata, headers and messages; a Kafka or AMQP message's key, body and headers; a file operation's request and response; and, for a call that failed, what its error holds, as `tessere.error.causes`, such as `connect ECONNREFUSED 10.0.0.7:443`. The [Reference](reference.md#capturing-values) says what each connector captures                                                                                                                                                                                                                                                                                                                                                                    |
| `requests`   | What a listener received and answered, on the span of the request, the call or the message, such as `HttpListener(api)`. Of an HTTP or OpenAPI request, its query, as `url.query`, the headers you name, as `http.request.header.<name>` and `http.response.header.<name>`, the request's body as the listener parsed it, as `http.request.body.content`, and the body it answered with, as `http.response.body.content`, or `‹stream text/event-stream›` for a stream, which is never read. Of a GraphQL request, the same, with its document and variables as `graphql.document` and `tessere.graphql.variables`. Of a gRPC or SOAP call, the metadata or HTTP headers you name, and the messages it received and answered with, SOAP's header blocks among them. Of an MCP request, its query and the headers you name, not a tool's arguments or result. Of a Kafka or AMQP message, its key, its body and the headers or application properties you name; and of a filesystem listener's run, the change it was told about, with its path                                                                                                                                               |
| `conditions` | Why a branch was taken: what a block's condition read, as `tessere.condition.reads` on the block's span, a map from each path the condition read to its value, such as `{"state.order.status":"awaiting stock"}`, for a step with a `condition` of any type, an `AssertStep`'s assertion among them, an HTTP or OpenAPI validator and responder, a GraphQL error, a gRPC or SOAP responder, a Kafka or AMQP route and an app's output; and the value a `SwitchStep` switched on, as `tessere.switch.value`. A path of `vars`, of a header or a query parameter that holds credentials, and of a cookie is `REDACTED`, and one that a schema marks `sensitive`, as a `Telemetry` value that read it would be, `‹sensitive›`. A condition whose expression engine can't tell all it reads gives `REDACTED`, whole. A condition is captured also when it fails. Under `failed`, a block's span captures it when the block failed, or answered a request that a route took with the client's fault, such as a responder that answered with a 4xx or a GraphQL error that answered a field; a condition that is false fails nothing, so it is captured only if its block fails for another reason |
| `prompts`    | Experimental, as OpenTelemetry's conventions for generative AI are, whose attributes and shapes may change with them. On a model's span, such as `AnthropicModel(@claude)`, what a call sent and got back, in the JSON shapes of those conventions: the instructions, as `gen_ai.system_instructions`, the messages, as `gen_ai.input.messages`, a user's and an assistant's text, the tools the model called and what they gave back, and the reply, as `gen_ai.output.messages`, with why it ended. On the span of a tool call, the arguments and the result, as `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result`: an agent's call, on the run of the workflow or agent it calls, such as `Workflow(@find-order)`, or on a connector's call, such as `McpConnector(@github)`; an McpListener's, on the span of its `tools/call` request; and an McpConnector's, on the span of each `tools/call` attempt, whether an agent or a step makes it. The result is that of a call that completed, but an McpConnector records what the server answered, a tool's own report of a failure, `isError`, included                                                                          |
| `all`        | Every kind that the engine implements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

A kind that isn't one of these, such as `condition`, stops the service from starting, as does a typo, so that a setting never silently captures nothing. A scheduled run receives nothing, so it captures nothing under `requests`, and an app's command neither: its line and what it wrote are its `params` and `results`. Not captured are a Redis key or reply, or the rows, records and documents that a database gives back.

`TESSERE_TELEMETRY_CAPTURE_HEADERS` names the headers that `calls` and `requests` capture, comma-separated, in any case: one list for what a call or a request sends and what it gets back. Without it, no header is captured. The headers that hold credentials or a client's address are never captured, even when you name them, and the engine warns of those it leaves out: `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `forwarded`, `x-forwarded-for`, `x-real-ip`, `x-api-key`, `api-key`, `x-auth-token`, `x-goog-api-key` and `ocp-apim-subscription-key`. In a URL, and in a request's query, the values of the query parameters that commonly hold a signature or a credential, such as `token`, `key`, `code`, `password` and `X-Amz-Signature`, are recorded as `REDACTED`, and a user and a password as `REDACTED:REDACTED`. The [Reference](reference.md#capturing-values) lists them. A body is recorded from what the connector has already read: capture never reads a body again, nor a stream, and binary data is recorded as its type and size.

`TESSERE_TELEMETRY_CAPTURE_WHEN` says on which spans:

- **`failed`**, the default, captures only on spans that failed, or that their protocol refused. A request that succeeds stays lean, and the detail is there for what went wrong. A span qualifies by its own outcome, since a span can't change once it ends: a step that succeeded before a later one failed carries no output, and the failed workflow's span carries its parameters. To see what an early step found, name it in its `Telemetry`. A request that a route took and that was answered with a status from 400 to 499 was refused: it doesn't fail, as HTTP's conventions say, but it captures what it received and answered, so that you see why a client's requests are refused. A request that no route takes, answered with 404 or 405, isn't refused, since anyone can send one: it is captured only under `always`.
- **`always`** captures on every span. It is for a test environment, or for a service whose traces stay with its owners.

When the service starts, the system log's record that telemetry is on says what the engine captures, and which headers. The engine warns if the settings are set while telemetry is off, since nothing is captured then. It warns too, whether telemetry is on or not, when `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` or `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` is set, which OpenTelemetry's instrumentations for generative AI read: Tessere ignores them, and only `TESSERE_TELEMETRY_CAPTURE` says whether its spans hold prompts. A distribution whose own telemetry provider can't capture records no values, and the service warns at start when telemetry is on, the provider can't capture, and the setting is set or a script has a `Telemetry`.

What is captured is masked and bounded before it is recorded. A value that a schema marks `sensitive` is recorded as `‹sensitive›`, the script's secrets as `‹secret›`, text is cut at 4096 characters (or at `OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT` if that is smaller), and a span captures at most 32 attributes and 32 KiB of text. `tessere.capture.dropped` on a span says how many values didn't fit.

**Before you turn it on.** Captured values may be personal data, and a trace leaves the service:

- Ask who reads the traces, and how long they are kept. Traces are often kept longer, and read by more people, than logs.
- Consider the OpenTelemetry Collector's `redaction` processor as a second line, to mask or hash more, by key or by pattern.
- Prefer `failed`. `always` sends every value to the backend, including those of requests that went well, and a backend may charge by volume.

**What isn't masked.**

- A value derived from a secret, such as a header of Basic authentication, a signed token, or a secret fetched while the service runs, since a secret is masked as it is written.
- A secret inside another system's error text, when it is escaped, such as inside JSON.
- The secrets of a service written in TypeScript, which has none of its own unless it gives them to the engine.
- What has no schema can't be masked by one: a step without a `Result`, and a `Result: any`, are recorded with only the script's secrets masked. Mark what is `sensitive` in a `Result` to keep it off the trace.
- What a call sends and gets back has no schema either: a body, a header you name, and a query parameter other than those that are redacted are recorded with only the script's secrets masked. A token that another system gives back in a body, such as an OAuth token response, is recorded as it is: don't capture `calls` for a service whose calls carry such values, or remove them with the Collector's `redaction` processor.
- A copy of a credential header's value, or of a redacted query parameter's, that the script puts elsewhere, such as in a body.
- A model's messages are masked by the schemas of the agent or the prompt step that sends them: a tool call's arguments by its workflow's or agent's `Params`, its result by its `Result`, an agent's parameters, which are its prompt when it has no `prompt`, by its `Params`, and an answer by the agent's or the step's `Result`. A `prompt` the script writes, the `instructions`, a text answer and the earlier turns that `messages` gives are text that no schema describes, and are recorded with only the script's secrets masked: a prompt that puts a `sensitive` parameter in its text shows it. So are the arguments and results of a connector's tools, such as an MCP server's, and what an McpConnector sends and gets back. Keep sensitive values out of what a prompt writes, or don't capture `prompts` for that service.
- A model's answer is captured as it was put together once its stream ended: nothing reads the stream for the trace, so a call that fails while its answer streams records only what it sent. What a provider gives of its reasoning, such as Claude's thinking, is left out.
- What a listener answers and what a command writes have no schema: a field that a workflow's `Result` marks `sensitive`, which the script puts in a response's body or a command's output, is recorded under `requests` or `results` with only the script's secrets masked. Leave it out of the response or the output, or don't capture `requests` or `results` for that service.

A step's output at `debug` in the log and in a trace is the same data, exported twice. The log leaves out what a schema marks `sensitive`, and the trace records `‹sensitive›` in its place.

### Operations in a trace view

A trace view that lists a service's operations by the names of its server spans shows one for each listener, `HttpListener(api)`, and not one for each route. To see each route's figures:

- **Use Tessere's own metrics**, which don't change: `http.server.request.duration` by `http.route` gives each route's rate, errors and latency.
- **Search by attribute**, which names the route: `http.route`, `tessere.route.id`, `rpc.method` or `messaging.destination.name`, such as `{ span.http.route = "/orders/{id}" }` in TraceQL. A list of traces that shows each trace by its first span shows `HttpListener(api)` for each request: search by `http.route`, or by `tessere.schedule.id` for a schedule.
- **Make an attribute a dimension of span metrics**: `http.route` among the `dimensions` of the Collector's spanmetrics connector, or of Tempo's metrics-generator. Where a backend reads internal spans too, such as Jaeger's Monitor tab with its span kind set to Internal, `Route(order)` is an operation.
- **Name the spans as OpenTelemetry's conventions do, in the Collector:** the transform processor's `set_semconv_span_name` gives server, client, database and messaging spans such as `GET /orders/{id}`, and keeps Tessere's name in an attribute. The block spans have none of those attributes, so they keep their names.

```yaml
processors:
  transform/semconv:
    trace_statements:
      - set_semconv_span_name("1.37.0", "original_span_name")
```

What a trace has moved: whatever is keyed on a span's name, such as sampling rules, TraceQL queries, saved searches and alerts on span metrics by name. Key it on `http.route`, `tessere.route.id`, `tessere.workflow.id` or `tessere.step.id` instead, which don't change when a block is renamed. Blocks without ids share a name, so every `Handler` is one entry of an operation list: `tessere.component.id` and `code.line.number` tell them apart.

A trace holds more spans than one that only names the protocol's calls, a span for each block that acts, and a large GraphQL response a large trace. There is no setting to leave the block spans out: sample whole traces to record less ([Sampling](#sampling)).

### Traces across services

A request that comes with a `traceparent` header, [W3C Trace Context](https://www.w3.org/TR/trace-context/)'s, continues the caller's trace, and every call the service makes on its behalf, through an HTTP, OpenAPI or MCP connector, carries the trace on. So a trace shows the work of every service a request passed through that records traces. Baggage, the values a caller may send beside the trace, isn't forwarded unless `OTEL_PROPAGATORS=tracecontext,baggage`, since the service would hand whatever its callers sent to every system it calls.

### Sampling

A busy service can record one trace in so many, which `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG` choose:

```sh
# One trace in ten, unless the caller's trace is sampled already.
OTEL_TRACES_SAMPLER=parentbased_traceidratio
OTEL_TRACES_SAMPLER_ARG=0.1
```

A trace that isn't sampled is still carried on to the services it calls, so that theirs agree. To keep every trace that failed, whatever the rate, sample in the collector, once the traces have ended. A rule that matches a span by its name, such as `GET /orders/{id}`, matches its `http.route` attribute instead.

### Logs and traces together

While telemetry is on, each record written while a span is current has a `trace`, with the ids of its trace and span, so that a backend can show a request's records beside its trace. A [layout](#shaping-records-with-a-layout) reads them as `log.trace`, for a sink that writes the layout, such as a `ConsoleSink`:

```text
Logger
  layout
    message = {{ log.message }}
    trace_id = {{ log.trace?.id }}
    span_id = {{ log.trace?.spanId }}
```

To send the app log over OTLP too, give the `Logger` block an `OpenTelemetrySink`, which exports where the traces go:

```text
Logger
  Sinks
    ConsoleSink
    OpenTelemetrySink
```

A platform that also collects the service's stdout, as most container platforms do, then gets each record twice: keep one of the two.

The sink ties each record to its trace and span itself, and exports the layout's fields as attributes beside its own, so over OTLP a field such as `trace_id` repeats what the record already has. It also gives each record the session's `id`, as `tessere.session.id`, and each of its values, as `tessere.session.<name>`, the names the spans give them ([Finding a request's records](#finding-a-requests-records)), so a backend finds a request's records and its trace by the same attribute, such as the id the request came in with, without a layout:

```text
HttpListener(api)
  Session
    requestId = {{ request.headers["x-request-id"] }}
  // ...

Logger
  Sinks
    OpenTelemetrySink
```

Each record of the request then has `tessere.session.requestId`. As on a span, a record takes at most 16 of the session's values and 4 KiB of their text, the first ones in the order the `Session` gives them, with the script's secrets masked, and `tessere.session_dropped` counts what was left out. These names are the sink's: a layout's field named `tessere.session.<name>` or `tessere.session_dropped` is left out, so a layout can't change or add a session's value. What a layout adds is what a backend can't find otherwise, under names of its own. What you put in the session leaves the service on every exported record, so keep credentials out of it.

### When something goes wrong

An export that fails, such as one to a collector that is down, never fails a request. It is reported on stderr, once a minute at most for each kind of failure, and never to the log, which may itself be exported:

```text
Telemetry failed to export: connect ECONNREFUSED 10.0.4.7:4318
```

When the service stops, it exports what it still holds, after the last records of its log. If the collector can't be reached, the exporters try again for up to `OTEL_EXPORTER_OTLP_TIMEOUT`, 10 seconds by default, which the service waits for before it exits. Lower it where stopping fast matters more.

### On several workers

Each worker records and exports its own telemetry, under an instance id of its own, `service.instance.id`, so that a backend tells their metrics apart.

> **Not available yet.** Spans of requests still in progress when the service stops are lost. Exporting over gRPC, and exporters that a backend pulls from, such as Prometheus's, are planned.

## Running in production

What works today:

- **Configuration** comes from environment variables, through the service's `Config`. Give every value that differs between environments a placeholder, and give no default to a value the service can't do without.
- **Logs** go to stdout as JSON lines, as containers expect, unless the script's `Logger` sends the app log elsewhere. If the container runs with a terminal attached, set `LOG_FORMAT=json`: otherwise the log is written for people to read.
- **Stopping**: on `SIGTERM`, the service stops accepting requests, lets those in progress finish within each listener's `drainTimeout`, and flushes its logs.
- **More than one instance**: every instance runs every schedule and sees every file change, so turn those listeners off on all but one ([schedules](#running-schedules-on-several-instances), [files](#watching-files-on-several-instances)).
- **More than one CPU**: a service runs on one CPU unless `TESSERE_WORKERS` gives it more workers, as [Running on several workers](#running-on-several-workers) describes.
- **Traces and metrics** go to an OpenTelemetry Collector or a backend over OTLP, once `TESSERE_TELEMETRY` is `true`, as [Traces and metrics](#traces-and-metrics) describes.

- **A service image** is the Standard Distribution's image, or your distribution's, with your script in `/app/script`. By default, the image validates `/app/script/index.tess` and runs it, and stops with the problems if it has any. The Dockerfile needs two lines:

  ```dockerfile
  FROM ghcr.io/tesserehq/tessere:latest
  COPY ./service /app/script
  ```

  The image has the latest release of Node.js 24 at the time it was built, and no npm. If yours needs npm packages, install them in a build stage of its own, from `node:24-slim`, and copy them in.

  Run it as any other image, with the environment variables its `Config` reads: `docker run -p 8080:8080 -e PG_PASS my-service`. `docker stop` sends `SIGTERM`, and the service stops as above.

> **Not available yet.** Images of released versions, health and readiness endpoints, and secrets managers are planned.

### Running on several workers

A service runs its JavaScript on one CPU, however many the machine has. To use more, set `TESSERE_WORKERS`, or give `tessere run` `--workers`, and the service runs on that many **workers**: processes on the same machine, each of which runs the whole service, while the process `tessere run` started shares each listener's port between them and hands each new connection to the next worker.

```sh
TESSERE_WORKERS=0 tessere run --script service/index.tess
```

`4` runs four workers, `0` one for each CPU, and `50%` half of the CPUs, rounded down; it is never fewer than one, and by default it is one, which runs the service in a single process, as before. The CPUs are counted as `process.cpus` counts them. A container without a CPU limit, such as a Kubernetes pod with a CPU request but no limit, may use every CPU of its machine, and `0` then starts a worker for each: give a number there. [Running on several workers](reference.md#running-on-several-workers) in the reference has the details.

What changes on several workers:

- **Listeners that run once.** The HTTP, OpenAPI and MCP listeners run in every worker. A `ScheduleListener` and a `FilesystemListener` run in the first worker only, so that each schedule still runs once and each file is still handled once. A script with only such listeners gains nothing from more workers, and runs one.
- **Connections and memory** are each worker's own. Four workers with a `PostgresConnector` whose `poolSize` is 10 can open 40 connections. Divide what the service may have between its workers with `process.workers`, as in [Values about the process](#values-about-the-process), and give the container memory for each of them.
- **Crashes.** A worker that crashes is replaced by a new one with the same number. If workers crash five times within a minute, the service stops, and its orchestrator, such as Kubernetes, can start it again.
- **The log.** Every worker writes to the same stdout. The records of a request name its session, and the system log's records of the service starting and stopping name the `worker`. To name it in the app log too, give `worker = {{ process.worker }}` in `Config` and `worker = {{ config.worker }}` in the `Logger` block's `layout`.
- **Not instances.** Several workers run on one machine. Several instances, such as the replicas of a Kubernetes deployment, each run their own workers, and still run each schedule once each ([schedules](#running-schedules-on-several-instances)).

## Testing and debugging

What helps today:

- **`tessere validate`** in CI catches mistakes before a service is deployed.
- **`tessere test`** runs your tests, with mocks in place of the systems a script calls ([Testing Tessere scripts](testing.md)).
- **`tessere debug`** and **`tessere test --debug`** pause requests, messages and tests at breakpoints in VS Code, and show what each definition sees ([Debugging](#debugging)).
- **`logLevel = "debug"`** on a workflow or a step shows each step and what it produced ([More detail for one workflow or step](#more-detail-for-one-workflow-or-step)).
- **A `LogStep`** records a value or an outcome at the point you choose ([Records of your own](#records-of-your-own)).
- **The `pretty` format** of the `ConsoleSink` makes the app log easy to read in a terminal ([The Logger block](#the-logger-block)).

### Debugging

`tessere debug` runs a service as `tessere run` does, but in debug mode: a debugger, such as VS Code with the Tessere extension, can pause each request, message or other event that a listener takes at a breakpoint, step through what it runs, and show what each definition sees.

```bash
tessere debug --script index.tess
# Waiting for a debugger on 127.0.0.1:4711
```

It waits for a debugger to set its breakpoints before it starts its listeners, so that no request goes past one; `--no-wait` starts them at once. It runs in one process, whatever `TESSERE_WORKERS` says, and stops on Ctrl+C or when the debugger stops it.

**In VS Code**, open the script and press F5: the extension runs `tessere debug` in a terminal of its own, with the `tessere` that checks the script, or the image that `tessere.image` names, and attaches to it. **Tessere: Debug Script**, in the Command Palette and the editor's Run menu, does the same. To give the launch its variables, or to attach to a service that runs elsewhere, add a configuration of type `tessere` to `launch.json`, as [the extension's README](../packages/vscode/README.md#debugging) shows. Any other editor whose debugger speaks the Debug Adapter Protocol can attach to the address too.

**Breakpoints** go on routes, the `Workflow` or `Agent` a handler calls, responders, workflows, agents and their tools, and steps, and in test files on tests and mocks: click beside the line of the definition. One on any other line, such as an attribute's, stays hollow, and says where breakpoints go. A breakpoint on a route pauses when the route takes a request, a message, a schedule's run or a file; on a responder, before the response it gives is sent; on a call, a workflow or an agent, before it runs; on an agent's tool, before the tool runs; and on a step, before the step runs. A breakpoint can have a condition, an expression as you would write it between `{{ }}`, such as `params.amount > 100`, which pauses only where it is true. Write `(mus){{ … }}` for another engine. It can have a hit count too: `3` pauses from the third time it is reached on, `== 3` the third time only, and `% 10` every tenth time. A logpoint writes a message to the Debug Console in place of pausing, with expressions between `{ }`, such as `Order {params.id} for {params.amount}`.

**What a paused request shows.** Each request, message or other event is a thread, named after it, such as `GET /orders/42`, or `orders[3]@12` for the Kafka message at offset 12 of partition 3, and pauses by itself: the service goes on with the others. Its call stack goes from where it is paused down to its route, such as `Workflow(@round)` at a step, `Workflow(@convert)` at the step that runs it, and `Route(convert)` at its call. Each frame shows what its definition sees, by the names its expressions use: `request`, `message`, `schedule` or `file` at a route; `params` and `state` at a step; an agent's `params`, and at each of its turns the `request` sent to its model and the model's `reply`; a connector call's `request`, and its `response` after it; and **Config**, the service's config. The Debug Console and watches evaluate expressions against them, written as in a condition.

**Stepping.** Step Over goes to the next definition of the same workflow, from one turn of an agent to the next, or to the route once the workflow is done. Step Into goes into the workflow a handler calls, a sub-workflow, an agent's tools, the steps of a bundle, or a step's connector or model call. Step Out goes back to what ran it. The steps of a concurrent bundle, and the tools an agent runs at once, each run on a thread of their own, which Step Into pauses too.

**The app log.** The Debug Console shows the app log as the service writes it, from `info`, or from the level of the configuration's `logLevel`, each record linked to where its execution was. The app log's sinks get it too, as without a debugger.

**Failures.** Tick **Failures** in the Breakpoints view to pause where a failure is first reported, such as the step whose expression failed, with its error, before the request fails. It pauses there once: not again where the failure is passed on.

**What goes on while a request is paused.** Other requests, and the other steps of a concurrent bundle, go on. An agent's run leaves the time it spends paused out of its `timeout`. The clocks of other systems go on, though: a client waiting for the reply may give up, and its connection then closes, as it would after a slow workflow; and a message from Kafka or AMQP stays unacknowledged, so that if the listener loses its partition or its connection meanwhile, the message is delivered again.

**Secrets.** The values of the script's secrets, `%secret(NAME)%`, show as `‹secret›` wherever they appear, and values a schema marks `sensitive` as `‹sensitive›`. A value made from a secret, such as a part of it, isn't caught, so take care with what you evaluate.

**Keep it to development.** Whoever can connect to the session can evaluate expressions in the service. So it listens on `127.0.0.1` unless `--debug-host` says otherwise, and takes one debugger at a time. Set `TESSERE_DEBUG_TOKEN` to make a debugger give a token first, as the `token` of its attach configuration; a launch from VS Code gives the session a token of its own. `tessere run`, and a distribution's image by default, never debug.

**Debugging tests.** `tessere test --debug` runs tests in debug mode, as `tessere debug` runs a service: once a debugger has attached and set its breakpoints, one at a time, in one process, with the same `--debug-host`, `--debug-port` and token. Each test is a thread, named after it, whose frame, `Test(id)`, holds what its call runs, so a breakpoint on a test pauses before its call, on a mock when it answers, with what it was given and its `answer`, and on a step or a route that the call runs, as in a service. Stepping over a test's call goes to its expectations, each with the outcome it checks, such as `result`, `state`, `error` or `reply`. In VS Code, press F5 with a test file open, or run **Tessere: Debug Tests**, on the test file open, or on a test file or a folder in the Explorer. Stopping the debugger ends the run: the tests that hadn't started fail, with `Not run: the debugger ended the tests`.

```bash
tessere test --debug --path tests/quote.test.tess
```

**In a container**, run the image with `debug` in place of `run`, listening on the container's addresses, with the port published to the host's loopback only:

```bash
docker run --rm -p 127.0.0.1:4711:4711 -e TESSERE_DEBUG_TOKEN ghcr.io/acme/orders:1.4 \
  debug --script /app/script/index.tess --debug-host 0.0.0.0
```

Then attach, with `pathMappings` from your folder to `/app/script`, so that your breakpoints are found in the container's files. The [Docker script](#with-docker) does this itself for `tessere debug` and `tessere test --debug` when `TESSERE_NETWORK` isn't `host`, with your folders at their own paths, so that no mapping is needed, and the extension runs a `tessere.image` the same way.

## Troubleshooting

| What you see                                                                                             | What to do                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'gret'`                                        | Check the id. The message lists the ids that are available                                                                                                                                                                                    |
| `DSL_UNKNOWN_ATTRIBUTE: Responder has no 'statuscode'`                                                   | Check the name and its case. The message lists what the block accepts                                                                                                                                                                         |
| `DSL_UNKNOWN_NAME`                                                                                       | The expression reads a name that isn't in scope there, such as `request` in a step. Pass what a workflow needs as a parameter                                                                                                                 |
| `DSL_UNKNOWN_CONFIG_KEY`                                                                                 | Define the key in `Config`. In `Config` itself, define it above the key that reads it                                                                                                                                                         |
| `The environment variable 'X', read at ..., is not set`                                                  | Set the variable, in the environment or in `.env`, or give the placeholder a default                                                                                                                                                          |
| `Config.port must be an integer, not 'abc'`                                                              | A value, often from an environment variable, doesn't fit what the block expects                                                                                                                                                               |
| `The HTTP listener 'api' cannot listen on 0.0.0.0:8080: ... address already in use`                      | Stop the other service on that port, or set another port                                                                                                                                                                                      |
| Requests get 400                                                                                         | The app log's `request.rejected` record names the validator that refused the request, if it has an id, and says why in its `problems`, such as a value that is missing or of the wrong type                                                   |
| Requests get 500                                                                                         | The app log's `request.failed` record gives the `reason`: `mapping` or `parameters` for a handler whose parameters don't fit its workflow, with what is wrong; or the workflow failed, no responder matched, or something failed unexpectedly |
| A `call.failed` record with `The body of a request whose content-type is 'application/xml' must be text` | A connector step's body is an object, but its content type is for text. Build the text, such as with a template, or send JSON                                                                                                                 |

The Reference lists [every diagnostic code](reference.md#diagnostics).

## Extending Tessere

A script can only use the blocks that Tessere offers, and those come from [components](#components). When you need a block that doesn't exist, such as a connector to one of your organization's own systems, you extend Tessere by building a **distribution**: Tessere packaged with a chosen set of components, your own included, and published as an npm package that provides the `tessere` command. Tessere has no plugins, so a distribution runs only the components built into it.

What you installed is the **Standard Distribution**, which has the components listed in [Components](#components). Scripts are written the same way for every distribution, but a script can only use the blocks of the distribution it runs on.

Building components and distributions is beyond the scope of this guide: [Internals](internals.md) covers [writing a component](internals.md#writing-a-component), and [Building a distribution](distro.md) covers distributions.

## Where to go next

- The [Reference](reference.md): every block, attribute, command and event.
- [Testing Tessere scripts](testing.md), to test a script before you run it.
- The examples: [hello](../examples/hello/index.tess), the smallest service; the [tutorial's script](index.tess), with its [tests](index.test.tess); [logging](../examples/logging); [tea-shop](../examples/tea-shop), for bundles, sub-workflows and delays, and a project of many files; and [extended](../examples/extended/index.tess), which shows every feature, including some that don't run yet.
- The smallest example of each feature: [hello-schedule](../examples/hello-schedule/index.tess), [hello-files](../examples/hello-files/index.tess), [hello-agent](../examples/hello-agent/index.tess), [hello-mcp](../examples/hello-mcp/index.tess), [hello-mcp-client](../examples/hello-mcp-client/index.tess), [hello-openapi](../examples/hello-openapi/index.tess) and [hello-openapi-client](../examples/hello-openapi-client/index.tess).
- [Internals](internals.md), to build components and distributions.
- The [specification](../SPEC.md), for the whole design and what is planned.
