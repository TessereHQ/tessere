# Tessere tutorial

This tutorial builds a small service, a piece at a time: a route, a workflow that answers it, responders, configuration from the environment, a check of each request, and tests. It takes about an hour, and needs nothing but the `tessere` command and `curl`. Each step is a script you can run, and what the tutorial shows of a command's output is what the command prints.

The finished script is [`index.tess`](index.tess), with its tests in [`index.test.tess`](index.test.tess). When you want more on a subject, the [User Guide](user-guide.md) explains it, and the [Reference](reference.md) has every detail.

## 1. Set up

You need the `tessere` command. The repository's [README](../README.md#installing) gives the three ways to get it: a script that runs it with Docker, the npm package `@tessere/tessere`, or a checkout of the repository. Check that it works:

```bash
tessere --version
```

The tutorial writes its commands as `tessere`. In a checkout of the repository, build it first, and run the [`tessere`](../tessere) script in the repository's root in its place, as `./tessere`, or by its full path from another folder:

```bash
source "$HOME/.nvm/nvm.sh" --no-use && nvm use
npm install
npm run build
./tessere --version
```

Make a folder for the service, and work in it:

```bash
mkdir greeter
cd greeter
```

## 2. The smallest service

Save this as `index.tess`. It is a whole service: it listens on port 8080, and answers `GET /`.

```text
Project
  title = "Greeter"

  HttpListener(api)
    Config
      port = 8080

    Routes
      Route(hello)
        method = "GET"
        path = "/"

        Handlers
          Handler
            Responders
              Responder
                body
                  message = "Hello from Tessere"
```

A script is made of **blocks**. A block's type starts with a capital letter, and its id, if it has one, goes in parentheses: `HttpListener(api)`. What a block holds is on the lines below it, indented by two more spaces: there are no braces. There, `name = value` sets an **attribute**, such as `port = 8080`, and a capitalized name is a child block, such as `Config`, or a collection of blocks, such as `Routes`. An attribute's value can be an object, written as its name with one `key = value` below it per line, as `body` is here.

Read from the top, the script says: a project with one **listener**, which receives HTTP requests on port 8080. The listener has one **route**, which matches `GET /`. The route has one **handler**, whose **responder** sends the response.

Check the script, without running it:

```bash
tessere validate --script index.tess
# index.tess is valid
```

Then start the service:

```bash
tessere run --script index.tess
```

In another terminal, call it:

```bash
curl localhost:8080/
# {"message":"Hello from Tessere"}

curl -i localhost:8080/nope
# HTTP/1.1 404 Not Found
# {"message":"Not Found"}
```

The second request matches no route, so the listener answers it itself. The terminal that runs the service shows its log, with a line for each request ([Logs](#9-logs) says how to read them):

```
2026-11-27T19:33:18.208Z INFO  system The HTTP listener started {"listener":"api","host":"0.0.0.0","port":8080}
2026-11-27T19:33:18.208Z INFO  system The service started {"project":"Greeter","listeners":["api"]}
2026-11-27T19:33:19.733Z INFO  app    The request was answered (component=api session.id=dbf387c1-…) {"name":"request.completed",…}
2026-11-27T19:33:19.740Z INFO  app    No route matches the request (component=api session.id=9fe53710-…) {"name":"request.unmatched",…}
```

Stop the service with Ctrl+C. Requests in progress finish first, and then the log is flushed. A script is read when the service starts, so to try the changes you make in the sections that follow, start it with `--watch`, which restarts it each time you save a file it reads ([Restarting on changes](reference.md#restarting-on-changes)):

```bash
tessere run --watch --script index.tess
```

## 3. A route that runs a workflow

A responder alone can only send what the script already knows. What a service does is written as a **workflow**: a list of steps that takes parameters and returns a result. Replace the route, and add a workflow to the project:

```text
Project
  title = "Greeter"

  HttpListener(api)
    Config
      port = 8080

    Routes
      Route(greet)
        method = "GET"
        path = "/greet/{name}"

        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.params.name }}

            Responders
              Responder(greeting)
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    description = "Greets someone by name."

    Params
      name: string

    Result
      message: string

    Steps
      DataStep(reply)
        resolver = {{ ({ message: `Hello, ${params.name}!` }) }}
```

```bash
curl localhost:8080/greet/Ada
# {"message":"Hello, Ada!"}
```

Four things are new.

**A path parameter.** `{name}` in the route's path matches one part of the path, and the handler reads it as `request.params.name`. The request also has `query`, `headers`, `body`, `method` and `path`.

**A call.** `Workflow(@greet)` in the handler calls the workflow whose id is `greet`, with the parameters that `params` gives. `@greet` is a **reference**: it points to the block `Workflow(greet)`, which is written directly in `Project`, as the listener is. The handler's block is the call, not the workflow itself. A workflow knows nothing about HTTP, which is why the handler passes it what it needs from the request.

**Expressions.** `{{ ... }}` is an expression, which computes a value. It is JavaScript, limited to what is safe in a script: a single expression, or statements with a `return`. An expression reads only the names that are in scope where it is written:

| Where                                   | Names in scope                                              |
| --------------------------------------- | ----------------------------------------------------------- |
| A route's handlers and their responders | `config`, `request`, `session`, `workflow`, `agent`, `vars` |
| A workflow's `Steps` and `Result`       | `config`, `params`, `state`                                 |

`workflow` is the result of the workflow the handler ran, which is how the responder reads `workflow.message`. `tessere validate` reports an expression that uses a name that isn't in scope, such as `request` in a step.

**Schemas.** `Params` and `Result` say what the workflow takes and what it returns: here, each is an object with one property, its name, a colon and its type. The workflow checks its parameters before it runs any step, and its result when it ends. A step's `resolver` computes a value, and the workflow's result is the value of its last step.

## 4. Steps, state and conditions

Make the workflow do a little more: it can shout, and it refuses strangers. Replace the handler's call and responders, and the workflow:

```text
          Handler
            Workflow(@greet)
              params
                name = {{ request.params.name }}
                shout = {{ request.query.shout === "true" }}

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
      HaltStep(stranger)
        condition = {{ params.name === "stranger" }}
        resolver = {{ ({ message: "I don't talk to strangers", refused: true }) }}

      DataStep(text)
        resolver = {{ `Hello, ${params.name}!` }}

      DataStep(reply)
        resolver = {{
          return {
            message: params.shout ? state.text.toUpperCase() : state.text,
            refused: false
          }
        }}
```

```bash
curl localhost:8080/greet/Ada                  # {"message":"Hello, Ada!"}
curl 'localhost:8080/greet/Ada?shout=true'     # {"message":"HELLO, ADA!"}
curl -i localhost:8080/greet/stranger          # HTTP/1.1 403 Forbidden, {"message":"I don't talk to strangers"}
```

- **A default.** `shout: boolean = false` has a default, which fills the parameter in when it isn't given. A property without one must be given, unless a `?` follows its name, as in `note?: string`.
- **State.** The steps run in order. A `DataStep` computes a value, which the workflow stores in its **state** under the step's id, so that later steps read it as `state.<id>`: `reply` reads `state.text`.
- **A condition.** Any step can have a `condition`, and runs only when it gives `true`. A step that is skipped stores `null`.
- **A halt.** A `HaltStep` ends the workflow when it runs, with what its `resolver` gives as the workflow's result. Here its condition says when: for a stranger. Otherwise it is skipped, and the workflow goes on.
- **Responders in order.** The handler tries its responders from the top, and the first whose `condition` holds sends the response, so the most specific one goes first. A responder without a condition always matches. `statusCode` is 200 unless you set it. A `body` that is an object or a list is sent as JSON, and a string as text.

The query string arrives as text, so the handler compares `request.query.shout` with `"true"` to get a boolean. [Section 6](#6-check-each-request) does that better.

## 5. Configuration

A service's settings come from its environment, through the project's `Config` block. Add one above the listener, and read it where the values are used:

```text
Project
  title = "Greeter"

  Config
    port = %env(PORT, "8080")%
    greeting = %env(GREETING, "Hello")%

  HttpListener(api)
    Config
      port = {{ Number(config.port) }}
```

```text
      DataStep(text)
        resolver = {{ `${config.greeting}, ${params.name}!` }}
```

`%env(GREETING, "Hello")%` reads an environment variable when the service starts, and gives `"Hello"` if it isn't set. Without a default, as in `%env(GREETING)%`, the service doesn't start when the variable isn't set, which is what you want for a value the service can't do without. `%secret(NAME)%` reads a secret the same way, and can't have a default, which would put the secret in the script.

Only the project's `Config` reads the environment. Every expression reads its keys as `config.<key>`, so the values a service depends on are in one place. An environment variable is always text, so the listener converts the port with `Number(...)`.

```bash
GREETING=Hi tessere run --script index.tess
```

```bash
curl localhost:8080/greet/Ada
# {"message":"Hi, Ada!"}
```

Instead of setting variables on the command line, you can put them in a file named `.env` in the folder you run `tessere` from, one `NAME=value` per line. Variables already set in the environment take precedence over it. Keep `.env` out of version control, since it often holds secrets.

## 6. Check each request

Two things about the route aren't right yet. `?shout=yes` is quietly read as no shout, and `/greet/`, with an empty name, is answered with `Hello, !`. A **validator** says what a request must look like, and answers one that doesn't. Add one to the handler, above its call, and let `shout` read the query as it is:

```text
          Handler
            Validators
              Validator(valid-request)
                Path
                  name: string
                    minLength = 1
                Query
                  shout: boolean = false

                Responder
                  body
                    message = "The request is not valid"
                    errors = {{ errors }}

            Workflow(@greet)
              params
                name = {{ request.params.name }}
                shout = {{ request.query.shout }}
```

`Path` and `Query` are schemas, as `Params` is: one for the path parameters, one for the query string. `minLength = 1` is a **keyword**, written below the property it limits. A handler checks its validators before it calls anything. A request that doesn't pass is answered by the validator's `Responder`, with 400 unless it sets another status, and the workflow never runs:

```bash
curl 'localhost:8080/greet/Ada?shout=loud'
# {"message":"The request is not valid","errors":[{"in":"query","name":"shout","path":"","pointer":"/shout",
#  "problems":[{"code":"type","message":"shout must be true or false"}]}]}

curl -i localhost:8080/greet/
# HTTP/1.1 400 Bad Request
```

`errors` holds what the validator found wrong, one entry for each value. A request that passes reaches the rest of the handler with its values as the schemas declare them: `request.query.shout` is now the boolean `true` for `?shout=true`, and `false`, its default, without it. That is why the call's `params` no longer compares it with `"true"`.

A validator states what your API accepts from a client. The workflow's `Params` state what the workflow needs from whoever calls it, which can also be a schedule, another workflow or an agent. Both are checked.

Your script now does what [`index.tess`](index.tess) does.

## 7. Test it

A test runs part of a script and checks what comes out, without starting the service. Tests are written in the script language, in a file named after the one it tests. Save this as `index.test.tess`, beside `index.tess`:

```text
TestSuite
  description = "The tutorial's greeter"

  // A workflow, called with params: no listener, and no port.
  Test(greets-by-name)
    Workflow(@greet)
      params
        name = "Ada"

    Expect
      result
        message = "Hello, Ada!"
        refused = false

  Test(shouts)
    Workflow(@greet)
      params
        name = "Ada"
        shout = true

    Expect
      result
        message = "HELLO, ADA!"

  // One step: the halt, which ends the workflow for a stranger.
  Test(halts-for-a-stranger)
    Workflow(@greet)
      step = "stranger"
      params
        name = "stranger"

    Expect
      outcome = "halted"
      result
        refused = true

  // The listener, from a request to its response.
  Test(a-stranger-gets-403)
    Listener(@api)
      event
        method = "GET"
        path = "/greet/stranger"

    Expect
      reply
        statusCode = 403
        body
          message = "I don't talk to strangers"

  Test(shout-must-be-a-boolean)
    Listener(@api)
      event
        method = "GET"
        path = "/greet/Ada"
        query
          shout = "loud"

    Expect
      reply
        statusCode = 400
```

```bash
tessere test --path .
```

```
The tutorial's greeter (index.test.tess)
  ✓ greets-by-name
  ✓ shouts
  ✓ halts-for-a-stranger
  ✓ a-stranger-gets-403
  ✓ shout-must-be-a-boolean

1 file, 5 tests: 5 passed, 0 failed
```

Each `Test` makes one call, and says in `Expect` what the call must give:

- `Workflow(@greet)` runs the workflow with `params`, and `Expect` checks its `result`. With `step`, it runs that one step only.
- `Listener(@api)` hands the listener one request, as its `event`, and `Expect` checks its `reply`. The listener handles it as it would a request from outside, validator and responders included, but no port is opened.
- What `Expect` gives is an example: an object checks only the keys it names. `shouts` says nothing of `refused`, so it isn't checked there.

A test reads no environment of your machine, so `config.greeting` is its default, `Hello`, on every machine. When a test fails, the report says what differs, with the line of the test file, and shows the app log of its run. With `shouts` expecting `"Hello, Ada!"`:

```
  ✗ shouts
      result.message: expected "Hello, Ada!", got "HELLO, ADA!" (index.test.tess:24)
      The app log of the run:
        debug workflow.started     The workflow started [greet] {"params":{"name":"Ada","shout":true}}
        debug step.skipped         The step was skipped [greet.stranger] {"type":"HaltStep"}
        debug step.started         The step started [greet.text] {"type":"DataStep"}
        debug step.completed       The step completed [greet.text] {"output":"Hello, Ada!","duration":0.1}
        debug step.started         The step started [greet.reply] {"type":"DataStep"}
        debug step.completed       The step completed [greet.reply] {"output":{"message":"HELLO, ADA!","refused":false},"duration":0}
        debug workflow.completed   The workflow completed [greet] {"result":{"message":"HELLO, ADA!","refused":false},"duration":0.3}
```

`tessere test` exits with 1 when a test fails, so it can run in CI beside `tessere validate`. A service that calls other systems tests the same way: a test replaces each of them with a mock that you describe. [Testing Tessere scripts](testing.md) is the guide.

## 8. When something is wrong

`tessere validate` reports every problem it finds in a script, with its file, line and column, a code, and often the alternatives. With `Workflow(@gret)` in the handler and `statuscode` in a responder:

```
index.tess:49:13: error DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'gret'. Available: greet
index.tess:59:17: error DSL_UNKNOWN_ATTRIBUTE: Responder has no 'statuscode'. Available: condition, statusCode, headers, body
```

It exits with 1 if there are errors. `tessere run` validates first, and doesn't start a script that has any.

Some problems only show when the service starts, and name the block and its place too. With `greeting = %env(GREETING)%`, without a default, and `GREETING` not set:

```
Cannot evaluate config.greeting in Config at index.tess:15:3: The environment variable 'GREETING', read at index.tess:17:16, is not set
```

The first place is the key in `Config`, the second the `%env(GREETING)%` itself.

When a request goes wrong while the service runs, the client gets little: a 400 or a 500 with `{"message":"Bad Request"}` or `{"message":"Internal Server Error"}`. The reason is in the log, never in the response.

## 9. Logs

The service writes one record per line to stdout. In a terminal, each line is for reading: the time, the level, the stream and the message, then where the record comes from, and the details as JSON:

```
2026-11-27T19:33:22.183Z INFO  system The service started {"project":"Greeter","listeners":["api"]}
2026-11-27T19:33:23.671Z INFO  app    The request was answered (component=api session.id=22b387c4-…) {"name":"request.completed","type":"HttpListener","data":{"route":"greet","workflow":"greet","responder":"greeting","method":"GET","path":"/greet/Ada","statusCode":200,"duration":3.9}}
2026-11-27T19:33:23.683Z INFO  app    The request was rejected (component=api session.id=1bf9bc1d-…) {"name":"request.rejected","type":"HttpListener","data":{"route":"greet","validator":"valid-request","reason":"validation",…}}
```

There are two streams, told apart by `stream`:

- The **system log** is for the people who run the service: a listener starting, a port in use.
- The **app log** is for you, the author: what happens to your application. The blocks of your script report it as **events**, such as `request.completed`, and the logger writes them as records.

Each request ends in one event that says how it ended, such as `request.completed`, `request.rejected` or `request.failed`, with the route, the status and how long it took. `session.id` is the same in every record of one request.

When the output goes to a file, a pipe or a container's log, each record is one JSON object instead, for the programs that collect logs. `LOG_FORMAT=json` writes JSON in a terminal too:

```json
{
  "timestamp": "2026-11-27T19:41:02.732Z",
  "level": "INFO",
  "stream": "app",
  "message": "The request was answered",
  "event": {
    "name": "request.completed",
    "type": "HttpListener",
    "data": {
      "route": "greet",
      "workflow": "greet",
      "responder": "greeting",
      "method": "GET",
      "path": "/greet/Ada",
      "statusCode": 200,
      "duration": 3.7
    }
  },
  "component": "api",
  "session": { "id": "7fa0e6e5-7821-409a-a7cb-d3fdb6484e7d" }
}
```

`LOG_LEVEL` sets from which level records are written: `trace`, `debug`, `info`, `warn`, `error` or `fatal`. The default is `info`, which gives one record for each request. At `debug`, the workflow also reports each step, with what it produced:

```bash
LOG_LEVEL=debug tessere run --script index.tess
```

```
… DEBUG app    The request was received (component=api session.id=950fd965-…) {"name":"request.received",…}
… DEBUG app    The workflow started (component=greet session.id=950fd965-… workflow.id=greet) {"name":"workflow.started","type":"Workflow","data":{"params":{"name":"Ada","shout":false}}}
… DEBUG app    The step was skipped (component=greet … workflow.id=greet workflow.stepId=stranger) {"name":"step.skipped","type":"Workflow","data":{"type":"HaltStep"}}
… DEBUG app    The step completed (component=greet … workflow.id=greet workflow.stepId=text) {"name":"step.completed","type":"Workflow","data":{"output":"Hello, Ada!","duration":0.1}}
… DEBUG app    The workflow completed (component=greet … workflow.id=greet) {"name":"workflow.completed",…}
… INFO  app    The request was answered (component=api session.id=950fd965-…) {"name":"request.completed",…}
```

The script can do more:

- **A level for one workflow or step.** `logLevel = "debug"` on a `Workflow` or a step shows everything it does, while the rest of the service stays at `info`.
- **A record of your own.** A `LogStep` writes one record with your level, message and data, if its `condition` holds:

  ```text
  LogStep(greeted)
    level = "info"
    message = "Greeted someone"
    data = {{ params.name }}
  ```

  It doesn't change the state or the workflow's result.

- **An app log of its own.** A `Logger` block in `Project` says from which level the app log is written, and in its `Sinks`, where to. What it leaves out stays as the system log's:

  ```text
  Logger
    level = "debug"

    Sinks
      ConsoleSink
        output = "stderr"
        format = "pretty"
  ```

The [User Guide](user-guide.md#logging) covers logging in full.

## 10. Where to go next

The service you built receives requests and computes its answers itself. Most services also do one or more of these, each with a small example to run and a chapter of the User Guide:

| To                                                          | Use                                                       | Example                                                                                                                                                           | Read                                                                                           |
| ----------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Call an HTTP API from a workflow                            | `HttpConnector`, `ConnectorStep`                          | [tea-shop](../examples/tea-shop)                                                                                                                                  | [Calling other systems](user-guide.md#calling-other-systems)                                   |
| Serve, or call, an API by its OpenAPI document              | `OpenApiListener`, `OpenApiConnector`                     | [hello-openapi](../examples/hello-openapi/index.tess), [hello-openapi-client](../examples/hello-openapi-client/index.tess)                                        | [Serving an OpenAPI document](user-guide.md#serving-an-openapi-document)                       |
| Read and write a database                                   | `PostgresConnector`, `MysqlConnector`, `MongodbConnector` | [hello-postgres](../examples/hello-postgres/index.tess), [hello-mysql](../examples/hello-mysql/index.tess), [hello-mongodb](../examples/hello-mongodb/index.tess) | [Working with a database](user-guide.md#working-with-a-database)                               |
| Read and write a graph, and give an agent a query as a tool | `Neo4jConnector`                                          | [hello-neo4j](../examples/hello-neo4j/index.tess)                                                                                                                 | [Working with a graph](user-guide.md#working-with-a-graph)                                     |
| Keep carts, caches, counters and locks in Redis             | `RedisConnector`                                          | [hello-redis](../examples/hello-redis/index.tess)                                                                                                                 | [Working with Redis](user-guide.md#working-with-redis)                                         |
| Run a workflow at set times                                 | `ScheduleListener`                                        | [hello-schedule](../examples/hello-schedule/index.tess)                                                                                                           | [Running workflows on a schedule](user-guide.md#running-workflows-on-a-schedule)               |
| React to files, and read and write them                     | `FilesystemListener`, `FilesystemConnector`               | [hello-files](../examples/hello-files/index.tess)                                                                                                                 | [Working with files](user-guide.md#working-with-files)                                         |
| Send messages to Kafka, and handle them                     | `KafkaConnector`, `KafkaListener`                         | [hello-kafka](../examples/hello-kafka/index.tess)                                                                                                                 | [Working with Kafka](user-guide.md#working-with-kafka)                                         |
| Send messages to RabbitMQ or ActiveMQ, and handle them      | `AmqpConnector`, `AmqpListener`                           | [hello-amqp](../examples/hello-amqp/index.tess)                                                                                                                   |
| Serve, or call, the methods of gRPC services                | `GrpcListener`, `GrpcConnector`                           | [hello-grpc](../examples/hello-grpc/index.tess)                                                                                                                   |
| Serve a GraphQL schema, or call a GraphQL API               | `GraphqlListener`, `GraphqlConnector`                     | [hello-graphql](../examples/hello-graphql/index.tess)                                                                                                             |
| Serve, or call, the operations of SOAP services             | `SoapListener`, `SoapConnector`                           | [hello-soap](../examples/hello-soap/index.tess)                                                                                                                   | [Working with SOAP](user-guide.md#working-with-soap)                                           |
| Let a model choose the steps                                | `Agent`, with a model                                     | [hello-agent](../examples/hello-agent/index.tess)                                                                                                                 | [Agents](user-guide.md#agents)                                                                 |
| Offer workflows as tools to agents elsewhere                | `McpListener`                                             | [hello-mcp](../examples/hello-mcp/index.tess)                                                                                                                     | [Offering workflows and agents over MCP](user-guide.md#offering-workflows-and-agents-over-mcp) |
| Split a script into files, and bundle it                    | `import`, `tessere bundle`                                | [tea-shop](../examples/tea-shop)                                                                                                                                  | [Splitting a script into files](user-guide.md#splitting-a-script-into-files)                   |
| Test a service that calls other systems                     | `Mocks` in a test file                                    | [tea-shop](../examples/tea-shop)                                                                                                                                  | [Testing Tessere scripts](testing.md)                                                          |

And to look something up:

| To find                                            | Read                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Every block, attribute, event and diagnostic       | The [Reference](reference.md)                                                                    |
| Every entry of an HTTP listener, in its place      | [An HttpListener at a glance](reference.md#an-httplistener-at-a-glance)                          |
| A script that uses every feature                   | [`examples/extended/index.tess`](../examples/extended/index.tess)                                |
| How the code turns a script into a running service | [Internals](internals.md#following-one-request-through-the-code), for those who build components |
