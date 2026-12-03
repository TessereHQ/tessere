# Proposal: testing scripts

Status: accepted and implemented, 2026-12-03. The specification now holds its requirements: TEST-001 to TEST-015 in the [test SPEC](../../packages/components/test/SPEC.md); the kinds `suite`, `test` and `mock` in CORE-019, `IInjectable` as CORE-048, and the test root in CORE-023, in the [Core SPEC](../../packages/core/SPEC.md); `response`, `inject`, `schemaOf`, and `$target` in `keysOf`, in the [manifest SPEC](../../packages/components/manifest/SPEC.md); DSL-133 and DSL-134, with DSL-062 and DSL-063 amended, in the [DSL SPEC](../../packages/components/dsl/SPEC.md); FW-018, the builder's substitutes, in [section 4.3 of SPEC.md](../../SPEC.md#43-instantiating-components); WF-047 and WF-048 in the [workflow SPEC](../../packages/components/workflow/SPEC.md); LHTTP-020 and LMCP-008, `inject` in the HTTP and MCP listeners, which the listeners whose own proposals are drafts implement too; CLI-004 and NFR-008, which refer to the test SPEC; [OQ-11](../../SPEC.md#oq-11-testing-scripts), resolved; and the open questions of section 16 as [OQ-48](../../SPEC.md#oq-48-ids-that-differ-on-every-run) to [OQ-60](../../SPEC.md#oq-60-tests-in-parallel). Where the implementation differs from this text, the specification is authoritative. Accepting it made one open question of the two on matchers, and one of the two on what `tessere validate` could check of a test file.

Implementing it changed the first draft in these ways, which the text below holds:

- **A test builds only what it uses**, rather than the whole service: its call's target, what that refers to, its mocks, and the workflows a listener calls, when it calls them. A definition the test doesn't reach, such as a listener whose type doesn't work yet, can't fail it. The runtime's `Builder` gives a build session for this, `Builder.session`, rather than building nodes beside the root.
- **`schemaOf`** is a new option of `x-tessere`, rather than a form of `requestOf`: it gives a value the schema that the type of the definition the nearest block written `Type(@id)` refers to declares as `request`, `response`, `event` or `reply`, with every property optional for `partial`. `keysOf` takes `$target`, the id of that definition, for a mock's `params` and `result`.
- **The test root** is named in a distribution's service definition as `testRoot: TestSuite`, beside `root`.
- **The script's `Logger`** is replaced by `TestSuite/Log`, which does nothing, and the runtime gives the app log a sink of its own, which records each test's records.
- **`--only`** takes several ids, separated by commas, since the CLI takes each option once, and the id of a suite runs every test in it.
- **Suites nest**, as Jest's `describe` does: a `TestSuite` holds `TestSuite` blocks as well as `Test` blocks, at any depth, each with its own `Mocks` and `env` for the tests inside it (section 2).
- **Fixtures**: values by name, written once on a test, a suite or the file, which a test's mocks, calls and expectations read as `fixtures.<name>`, so that a value a mock gives and a test expects back isn't written twice (section 2).
- **A test file tests the file of its name**, `quote.test.tess` the `quote.tess` beside it, rather than every test file being checked against the script that `--script` names. Its script is found: the main files of the nearest directory, from the test file's own up, that has any, which hold that file by importing it or being it. So a script split into files, as [examples/tea-shop](../../examples/tea-shop) is, can have a test file beside each, and `tessere test --path` runs those of a directory, or one of them (sections 2 and 11).
- **A level's calls are tried before those around it**, rather than replacing them: a suite's or a test's mock of a connector, a workflow or an agent adds its calls to those of the mocks of the same definition around it, so that each level gives only what differs. `replace = true` replaces them, and a model's mock replaces the one around it as a whole (section 5).
- **A check's failure** is reported as `Check within-the-rates: expected greater than 30, got 12.5`, by its id or its line, rather than by the text of its expression.
- **The MCP listener's reply** is a type of its own, `McpReply`, so that its declarations don't need the SDK's, which need Node's.

This proposal adds tests that the authors of a script write themselves, in the DSL, and `tessere test`, which runs them. A test runs one step of a workflow, a workflow, an agent, or a listener's handling of one event. The systems the script calls are replaced by mocks that the test describes, and the test checks what comes out. The proposal answers [OQ-11](../../SPEC.md#oq-11-testing-scripts), and is the design of `tessere test` (CLI-004) and of testing scripts without the real systems (NFR-008).

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 17 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Test files](#2-test-files)
3. [Testing a workflow](#3-testing-a-workflow)
4. [Testing a step](#4-testing-a-step)
5. [Mocking a connector](#5-mocking-a-connector)
6. [Mocking a workflow or an agent](#6-mocking-a-workflow-or-an-agent)
7. [Testing an agent](#7-testing-an-agent)
8. [Testing a listener](#8-testing-a-listener)
9. [Expectations](#9-expectations)
10. [Determinism](#10-determinism)
11. [Running tests](#11-running-tests)
12. [How it works](#12-how-it-works)
13. [Changes to existing packages](#13-changes-to-existing-packages)
14. [Alternatives considered](#14-alternatives-considered)
15. [Phases](#15-phases)
16. [Open questions](#16-open-questions)
17. [Accepting the proposal](#17-accepting-the-proposal)

## 1. Summary

Tessere's first goal is that BAs, EAs and SMEs define, change, test and debug services without writing general-purpose code (G1). `tessere validate` tells an author that a script is well formed. Nothing tells them that it does what they meant: that a rule rejects a parcel that is too heavy, that a resolver turns an API's errors into the result's, or that a route answers 401 without a token. Today the only way to find out is to run the service against the real systems. That is slow, needs their credentials, and can give a different answer each time.

The proposal adds:

- **Test files**, named `<name>.test.tess` and written in the DSL beside the script. The root block of a test file is `TestSuite`, which holds `Test` blocks, and suites of its own, nested as Jest's `describe` nests tests. A test file doesn't name the script it tests: `tessere test` checks each test file as part of the script. A test that refers to a workflow the script doesn't have, or gives it a parameter it doesn't take, is an error before anything runs.
- **Tests at every level**:
  - one step of a workflow, given the state the steps before it would leave;
  - a workflow, from its parameters to its result;
  - an agent;
  - a listener, from an event to its reply. The event goes through the listener's own session mapping, handlers and responders, without a port, a timer or a file watcher.
- **Mocks**, which replace a definition of the script by its id:
  - a connector, whose calls the mock answers by their request;
  - a workflow or an agent, whose result the mock gives;
  - a model, whose replies the mock scripts, including the tools it asks for.

  A mock's request and response are checked against the connector's, and a mock's result against the `Result` of what it replaces. A mock can't describe a call the connector couldn't make, or an answer the real one couldn't give.

- **No real systems, ever.** Every connector and model that no mock replaces refuses every call. The script's log sinks are replaced, and listeners never start. The environment that the script's `Config` reads is the test file's, never the machine's.
- **Expectations**, in an `Expect` block. They check the outcome, the result, a step's value, the state, a listener's reply or an error, by example: an object checks only the keys it gives. `Check` blocks compare one value with matchers, as Jest's `expect` does: greater or less than, a length, an entry that a list contains, a pattern, and more. An expression checks what no matcher says.
- **`tessere test`**, which runs every test file of a project. For a test that fails, it reports what was expected, what came, where in the test file, and the app log of the run, so that the author can see which steps ran.

Core gains an optional contract for listeners, three kinds, and two fields of a type's manifest. The runtime's `Builder` can build a substitute in place of a definition. The DSL can check a test file as part of a script. A new component, `@tessere/test`, holds the tests' types. The other changes are in the components that take part, as section 13 lists.

## 2. Test files

A test file lives beside the script it tests, such as `index.test.tess` beside `index.tess`. Its examples, in this proposal, test the definitions of the [extended example](../../examples/extended/index.tess):

```text
// Tests of index.tess. Every test runs against the script's own
// definitions: @shipping-cost is the script's workflow, and its params are
// checked against that workflow's Params.
TestSuite
  description = "The shop's workflows and its HTTP API"

  // The environment the script's Config reads, in place of the machine's:
  // every variable it reads without a default. Those that only connectors
  // read are never used, since every connector is mocked.
  env
    MODE = "TEST"
    SECRET = "FOO"
    APP_LOG_LEVEL = "info"
    SPLUNK_TOKEN = "unused"
    ANTHROPIC_API_KEY = "unused"
    OPENAI_API_KEY = "unused"
    PG_PASS = "unused"
    MYSQL_PASS = "unused"
    MONGODB_URI = "mongodb://unused"

  Test(quotes-a-parcel)
    description = "A 2 kg parcel to the Netherlands costs the base rate and 1 euro a kilogram"

    Workflow(@shipping-cost)
      params
        weight = 2
        country = "NL"

    Expect
      result
        cost = 6.5
        currency = "EUR"
```

The rules of a test file:

- **Its name** ends in `.test.tess`, after the convention for files that hold one kind of block (DSL-087), and says what it tests: `quote.test.tess` tests `quote.tess`, beside it. `tessere run` and `tessere bundle` never read test files, so they are not part of the service.
- **Its script** is the one that holds the file it tests. A file that a script imports isn't a script of its own (DSL-081), so its test file is checked against the main files that import it, as editor tooling checks the file itself (DSL-086). They are looked for in the test file's directory, then in each one above, until a directory has main files, those whose block is the root type: of these, those that import the file, at any depth, or are it. A test file whose name matches no file is checked against every main file of that directory. `--script` names the script instead (section 11).
- **Its root block** is `TestSuite`. It holds:
  - a `description`;
  - `env`;
  - `Mocks` for every test in the file (section 5);
  - its `Test` blocks, and `TestSuite` blocks nested in it, written directly in it, in the order they run.

  A nested `TestSuite` holds the same, and takes an id. Each level can also give `fixtures`. A `Test` holds:
  - a `description`;
  - an `env` and `fixtures` of its own;
  - `Mocks` of its own;
  - one call, of a workflow, an agent or a listener;
  - `Expect`.

  The ids of the tests and the nested suites are unique in the file, at any depth, so that a report and `--only` name one.

- **It is checked as part of the script.** `tessere test` validates the script with each test file's `TestSuite` as a block of its `Project`. Its references therefore resolve to the script's definitions (DSL-062), a call's `params` are checked against the `Params` of what it calls (DSL-063), and every key of `config` that an expression of the test reads must be in the script's `Config`. This is how an imported file is checked: in its place, as part of the script (DSL-081). Only `tessere test` lets `Project` hold a `TestSuite`, and a problem names its line in the test file.

  A script with a problem runs no tests. A test file with a problem runs none of its own tests, and the other files still run.

- **Suites nest.** A test gets the `env` and the `Mocks` of every suite around it, out to the file's. A suite's or a test's `env` replaces the values of those around it with the same names, and its mocks add to theirs (section 5). Suites group the tests that share what they need, as Jest's `describe` does:

  ```text
  TestSuite
    env
      API_URL = "http://api.test"

    Mocks
      Connector(@my-http-api-connector)
        Call(fetch)
          request
            method = "GET"
            path = "/test"
          response
            status = 200
            data
              key = "abc"

    TestSuite(my-workflow)
      description = "Fetches a resource, and submits its key"

      Mocks
        Connector(@my-http-api-connector)
          Call(submit)
            request
              method = "POST"
              path = "/submit"
            response
              status = 200

      Test(updates-the-resource)
        Workflow(@my-workflow)
          params
            firstname = "Ada"
            email = "ada@example.com"
        Expect
          result
            status = "success"
  ```

- **Fixtures** are values by name, written once, that a test reads as `fixtures.<name>`: in its mocks, its call and its expectations. A value a mock gives, which the test expects back, is then written once:

  ```text
    Test(prices-and-packs)
      fixtures
        answer = "It costs €6.50. Wrap the vase in bubble wrap, in a double-walled box."

      Mocks
        Model(@claude)
          Reply
            calls
              - tool = "shipping-cost"
                input
                  weight = 2
                  country = "NL"
          Reply
            answer
              answer = {{ fixtures.answer }}

      Agent(@shipping-assistant)
        params
          question = "What does it cost to send a 2 kg glass vase to the Netherlands?"

      Expect
        result
          answer = {{ fixtures.answer }}
  ```

  A test gets the fixtures of every level around it, merged by their names, as `env` is: the innermost values win. A fixture is a literal, or a file, such as `rates = %json("fixtures/rates.json")%`; a level may also read all of its fixtures from one file, if no other level around a test gives any. Where a test file gives data, such as a mock's `response`, a call's `params` or an example of `Expect`, an expression can read `fixtures` and `config`. One evaluated when the test's service is built, such as an example, gives plain data before the call runs; a run-time one, such as a `response` of the `request`, reads them as it reads the `request`. An expectation never reads a mock's value itself: a fixture names what both are about.

- **It can import files**, as any script can (DSL-080). Mocks that several test files share can be written once, such as in `http-api.mock.tess`, and imported into each file's `Mocks`.
- **`env`** holds the values of the environment variables and secrets that the script's placeholders read (DSL-052). They are its only source. `tessere test` reads neither the machine's environment nor a `.env` file for them, so a test gives the same result on every machine, and can't use a production secret by mistake. A placeholder that has neither a value in `env` nor a default fails the test, as it would stop the service from starting. The system log's settings, such as `LOG_LEVEL`, still come from the machine, since they are the distribution's rather than the script's.
- **`process`** holds values of `process`, which the script's `Config` reads (CORE-045), in place of the machine's with the same names, such as `cpus = 4`, so that a `Config` that sizes a pool to the machine gives the same result on every machine. Unlike `env`, the values it doesn't give stay the machine's: they are facts about the process that runs the tests, not the script's settings, and a test pins only those its expectations depend on. A name the distribution doesn't give fails the test.

## 3. Testing a workflow

A test calls a workflow as a handler does, with `Workflow(@id)` and its `params`, and the workflow runs with every step. It runs in an execution of its own (EXC-003), with the `Config` that the test's `env` gives:

```text
  Test(france-weight-limit)
    description = "A parcel to France weighs at most 20 kg"

    Workflow(@shipping-cost)
      params
        weight = 25
        country = "FR"

    Expect
      outcome = "rejected"
      error
        problems
          - rule = "france-weight"
            path = "weight"
            error
              code = "TOO_HEAVY"
```

A workflow's run ends in one of three outcomes:

| `outcome`   | When                                                                                        | What the test can check |
| ----------- | ------------------------------------------------------------------------------------------- | ----------------------- |
| `completed` | The workflow returned its result, checked against its `Result` (WF-008).                    | `result`, `state`       |
| `rejected`  | The parameters don't match the `Params`, or one of its rules doesn't hold (WF-002, WF-045). | `error`                 |
| `failed`    | A step failed, or the result doesn't match the `Result`.                                    | `error`, `state`        |

An `Expect` without an `outcome` expects `completed`. `state` is the value of each step that ran, by its id, as the `Result`'s resolver reads it. After a failure, it holds the steps that ran before the one that failed. `error` is the error the run ended with: its `message`, its `code` if it has one, and the other fields it holds. For instance, a `WorkflowParamsError` holds `problems`: the schema's problems, or the error of each rule that doesn't hold (WF-045).

## 4. Testing a step

A test can run one step of a workflow by its id, given the state the steps before it would have left. Each of the tests below runs one step of `my-workflow`:

```text
  Test(new-data-is-the-key)
    Workflow(@my-workflow)
      step = "new_data"
      params
        firstname = "Ada"
        email = "ada@example.com"
      state
        resource_data
          status = 200
          data
            key = "abc"

    Expect
      value = "abc"

  Test(halts-when-the-fetch-failed)
    Workflow(@my-workflow)
      step = "check"
      params
        firstname = "Ada"
        email = "ada@example.com"
      state
        resource_data
          status = 503

    Expect
      outcome = "halted"
      result
        status = "error"
        message = "Failed to fetch resource data"

  Test(goes-on-when-the-fetch-worked)
    Workflow(@my-workflow)
      step = "check"
      params
        firstname = "Ada"
        email = "ada@example.com"
      state
        resource_data
          status = 200

    Expect
      outcome = "skipped"
```

- **`step`** names a step of the workflow, at any depth: a workflow's step ids are unique at every depth (WF-022). `tessere test` checks the id before any test runs. The step runs as its workflow would run it: its condition first, then the step, with its events and the check of its `Result`, if it has one. A step that holds steps, such as a `BundleStep`, runs them.
- **`state`** holds the values the steps before it would have stored, by their ids. Only those its expressions read are needed. Each key must be the id of a step of the workflow.
- **`params`** are checked against the workflow's `Params`, as they are for the whole workflow, so a step can't be tested with parameters that no run could have.

A step's run ends in one of four outcomes:

| `outcome`   | When                                                                         | What the test can check |
| ----------- | ---------------------------------------------------------------------------- | ----------------------- |
| `completed` | The step ran and stored its value.                                           | `value`                 |
| `skipped`   | Its condition gave `false`, so it stored `null`.                             | `value`                 |
| `halted`    | A `HaltStep` ended the workflow, with a result checked against the `Result`. | `result`                |
| `failed`    | The step failed, or its value doesn't match its `Result`.                    | `error`                 |

## 5. Mocking a connector

A test never calls a real system. Every connector of the script is replaced when the test builds the service: by a mock that the test, a suite around it or its file gives, or else by a mock that refuses every call. The mock of a connector says, call by call, which requests it answers and with what:

```text
  Test(updates-the-resource)
    Mocks
      Connector(@my-http-api-connector)
        Call(fetch)
          request
            method = "GET"
            path = "/test"
          response
            status = 200
            data
              key = "abc"

        Call(submit)
          times = 1
          request
            method = "POST"
            path = "/submit"
            body = "abc"
          response
            status = 200

    Workflow(@my-workflow)
      params
        firstname = "Ada"
        email = "ada@example.com"

    Expect
      result
        status = "success"
        message = "Successfully updated"
```

How a mock answers:

- **Order.** Each call the connector gets is answered by the first `Call`, in order, whose `request` matches the call, whose `condition` holds, and that isn't used up.
- **`request`** is an example of a request, matched as an expectation is (section 9): every value it gives must be equal to the request's, and an object checks only the keys it gives. It is checked against the `request` that the connector's type declares, as a `ConnectorStep`'s `options` are, but with every property optional. So a mock can't expect a request the connector could never get. It can refer to what a step's options can, such as a query of the connector the mock replaces, `query = @order-by-id`.
- **`condition`** is a run-time expression with `request` in scope, for a match that an example can't say, such as `{{ request.body.items.length > 10 }}`.
- **`response`** is what the connector returns. It is a value, or an expression with `request` in scope, such as `{{ ({ status: 201, data: { id: request.body.id } }) }}` for an API that echoes an id.
- **`error`**, written in place of `response`, makes the call fail with its `message` and, if given, its `code`, as the connector would fail. The step fails as it would then.
- **`times`.** A call without `times` answers any number of requests, none included. A call with `times = n` must answer exactly `n` requests by the end of the test, or the test fails. Once a call is used up, the next call that matches answers. So a status that changes, for a workflow that polls, is two calls:

  ```text
        Call(pending)
          times = 2
          request
            path = "/status"
          response
            status = 202
        Call(done)
          request
            path = "/status"
          response
            status = 200
  ```

- **A request that no call answers** fails, with the request and, for each call, why it didn't match. A connector without a mock answers no request at all. A test can't reach a real system, whatever the script holds, and a call the test left out says so, rather than waiting for a timeout. A connector that is replaced is never created, so it opens no connection and checks no queries, as `PostgresConnector` does when the service starts.

The `response` is checked against the `response` that the connector's type declares, with its defaults applied. This is a new field of a connector type's manifest, beside `request`:

| Connector type        | `response`                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `HttpConnector`       | `status`; `statusText`, `headers` and `data`, which default to `""`, `{}` and `null`                |
| `PostgresConnector`   | `rows`, `rowCount` and `row`                                                                        |
| `MysqlConnector`      | `rows`, `rowCount` and `row`; `insertId`                                                            |
| `MongodbConnector`    | `documents`, `document` and `count` for what reads; `insertedId` and `insertedIds` for what inserts |
| `FilesystemConnector` | One for each operation, such as `path`, `content`, `size` and `modified` for `read`                 |
| `McpConnector`        | `content`, `structuredContent`, `isError` and `text`                                                |

A connector type that declares no `response` can still be mocked, but its responses are not checked. Every connector of the Standard Distribution declares one.

A mock answers with what the connector would give the step, never with what the system sends on the wire. Here a workflow that reads PostgreSQL stops when the order isn't there:

```text
  Test(no-such-order)
    description = "An order that isn't there is an answer, not a failure"

    Mocks
      Connector(@my-postgres-connector)
        Call
          times = 1
          request
            query = @order-by-id
            params
              id = 42
          response
            rows = []
            rowCount = 0
            row = null

    Workflow(@order-details)
      params
        id = 42

    Expect
      result
        found = false
```

The MySQL and MongoDB connectors that `order-details` also uses have no mock in this test, so they refuse every call. The test therefore also shows that the workflow stops at `missing`, before it reaches them.

Mocks at several levels, the file, the suites nested in it and a test, add up. For the same connector, a test's calls are tried first, then those of each suite around it, from the innermost out, and the file's last; its other entries, such as `tools`, replace those around it. Each level gives only what differs from the levels around it. A test of the error the API gives for `submit` gives only that call, and the `fetch` that a suite around it answers still answers:

```text
    Test(reports-the-errors-of-the-api)
      Mocks
        Connector(@my-http-api-connector)
          Call(refused)
            request
              method = "POST"
              path = "/submit"
            response
              status = 422
```

A mock that says `replace = true` replaces the mocks of the same definition around it, for a test that must give every call itself. A call with `times` is checked in every test that gets it, so a call that several tests share, in a suite or the file, usually leaves `times` out. The workflows and agents of the script are never replaced unless a mock names them. They are the script's own logic, which a test is about.

## 6. Mocking a workflow or an agent

A workflow or an agent can be mocked too. Then a test of what calls it doesn't depend on it: a workflow that runs an agent, a route that calls workflows, or an agent whose tools are other agents.

```text
  Test(answers-a-shipping-ticket)
    Mocks
      // The triage: the model that PromptStep(triage) asks (section 7).
      Model(@gpt)
        Reply
          answer
            team = "shipping"

      // The agent that AgentStep(reply) runs, replaced by its answer.
      Agent(@shipping-assistant)
        Call
          times = 1
          params
            question = "Can I send a glass vase to France?"
          result
            answer = "Yes, wrapped in bubble wrap, in a double-walled box."

    Workflow(@handle-ticket)
      params
        text = "Can I send a glass vase to France?"

    Expect
      result
        answer = "Yes, wrapped in bubble wrap, in a double-walled box."

  Test(drops-spam)
    Mocks
      Model(@gpt)
        Reply
          answer
            team = "spam"

    Workflow(@handle-ticket)
      params
        text = "You have won a cruise"

    Expect
      result = null
```

- **`Workflow(@id)` and `Agent(@id)`** hold calls, as a connector's mock does. A call's `params` is an example of the parameters it answers, and its `result` is checked against the `Result` of what it replaces. A call can give an `error` instead of a `result`, and `times` works as for a connector.
- **The mock replaces the definition everywhere**: in a `WorkflowStep`, an `AgentStep`, an agent's `Tools`, a listener's call, and an MCP listener's tools. Its id, description and `Params` stay the original's, so an agent describes it to its model as before.

## 7. Testing an agent

An agent can be tested at two depths:

- **Around the agent:** a workflow or a route that uses the agent's answer, with the agent mocked as in section 6. This tests what the script does with the answer.
- **The agent itself,** with a mock of its model that replies as the test says. This tests what the author wrote of the agent: its tools, the parameters it gives them, what it does with their results, the check of its `Result`, and its limits. A mock reply can check what the agent tells the model.

```text
  Test(prices-and-packs)
    description = "The assistant prices with shipping-cost and asks packaging-advisor how to pack"

    Mocks
      Agent(@packaging-advisor)
        Call
          times = 1
          params
            item = "a glass vase"
          result
            advice = "Wrap it in bubble wrap, in a double-walled box."

      Model(@claude)
        // The first turn: the model asks for both tools.
        Reply
          calls
            - tool = "shipping-cost"
              input
                weight = 2
                country = "NL"
            - tool = "packaging-advisor"
              input
                item = "a glass vase"

        // The second turn, which the agent asks with the tools' results.
        // shipping-cost ran for real, with the rates of the Config.
        Reply
          condition = {{ util.lodash.last(request.messages).results[0].output.includes('6.5') }}
          answer
            answer = "It costs €6.50. Wrap the vase in bubble wrap, in a double-walled box."

    Agent(@shipping-assistant)
      params
        question = "What does it cost to send a 2 kg glass vase to the Netherlands, and how do I pack it?"

    Expect
      result
        answer = "It costs €6.50. Wrap the vase in bubble wrap, in a double-walled box."
```

A model's mock holds a `Reply` for each time the model is asked: each turn of an agent, and each attempt of a `PromptStep`. Replies are given in order. A model's mock in a test or a suite replaces one around it as a whole, since its replies are one conversation.

- **`answer`** is an answer of the shape of the `Result`, given as structured output. The mock sends it as JSON text, which the agent reads and checks as it would a provider's. A reply whose answer doesn't match the `Result` makes the agent ask once more, so a test can check that turn too.
- **`text`** is text, for a model asked without a `Result`, or for text before the tools it asks for.
- **`calls`** are the tools the model asks for, each with its `tool`, the tool's name, which for a workflow or an agent is its id, and its `input`. The agent runs them, for real or mocked, and gives their results to the model in the next request.
- **`stop`**, if given, is why the model stopped: `max_tokens` or `refusal`, to test how the agent fails.
- **`usage`**, if given, is the tokens the reply counts, to test `tokenBudget`. Without it, a reply counts none.
- **`condition`** is a run-time expression with `request` in scope: what the agent gives the model, its `instructions`, `messages` and `tools`. A reply whose condition doesn't hold fails the run.
- **More requests than replies.** A request after the last reply fails the run. A reply left unused fails the test.

A test like this shows that the agent offers its tools, runs them with the model's input, gives the model their results, and returns an answer of the shape of its `Result`. It doesn't show that a real model would ask for those tools, or answer well. That is evaluation, which needs real models and judgement rather than an expected value, and is not this proposal's (section 16).

The mock of a connector whose system offers tools, such as an `McpConnector`, that an agent offers with `Connector(@id)`, also gives `tools`: what the connector would list, each with its `name`, `description` and `input`. It answers each call of a tool as a call with the request `{ tool, arguments }`.

## 8. Testing a listener

`Listener(@id)` sends the listener an `event`, and the test checks its `reply`. The listener handles the event as it would one from outside, in an execution of its own (LSN-007), through its session mapping, routes, handlers and responders, and gives back what it would have sent. It is never started: there is no port, timer or file watcher, and the event comes from the test. The workflows and agents it calls run, unless they are mocked.

```text
  Test(unauthorized-without-a-token)
    description = "A request without a bearer token is answered with 401"

    Listener(@my-http-listener)
      event
        method = "POST"
        path = "/api/v1/resource"
        body
          firstname = "Ada"
          email = "ada@example.com"

    Expect
      reply
        statusCode = 401
        body
          message = "Unauthorized"

  Test(creates-the-resource)
    Mocks
      Workflow(@my-workflow)
        Call
          times = 1
          params
            firstname = "Ada"
            email = "ada@example.com"
          result
            status = "success"
            message = "Successfully updated"

    Listener(@my-http-listener)
      event
        method = "POST"
        path = "/api/v1/resource"
        headers
          authorization = "Bearer 0f8fad5b-d9cb-469f-a165-70867728950e"
          x-request-id = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
        body
          firstname = "Ada"
          email = "ada@example.com"

    Expect
      reply
        statusCode = 200
        body
          message = "Successfully updated"
```

The first test runs `validate-auth-header` for real. The second runs both validation workflows for real and mocks `my-workflow`, so that it is about the route: its handlers in order, the parameters they map from the request, and its responders. A test of a schedule checks the parameters a schedule gives the workflow it runs:

```text
  Test(daily-report-is-about-yesterday)
    Mocks
      Workflow(@shipping-report)
        Call
          times = 1
          params
            day = "2026-11-23"
          result
            sent = true

    // 07:00 in Amsterdam, on Tuesday 24 November.
    Listener(@jobs)
      event
        schedule = "daily-shipping-report"
        time = "2026-11-24T06:00:00Z"

    Expect
      reply
        outcome = "completed"
```

Each listener type declares in its manifest what a test sends it and what it replies (`inject`), as a connector type declares its `request`. `tessere test` therefore checks a test's `event` before the test runs:

| Listener type                        | `event`                                                                                                                                                        | `reply`                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `HttpListener` and `OpenApiListener` | `method`, `path`, `query`, `headers` and `body`. An object or a list is sent as JSON, unless `headers` give another `content-type`.                            | `statusCode`, `headers` and `body`, parsed when it is JSON                    |
| `ScheduleListener`                   | `schedule`, the id of one of its schedules, and `time`, when it is due                                                                                         | `outcome`: `completed` or `failed`; and `result`                              |
| `FilesystemListener`                 | `event` (`created`, `changed` or `deleted`), `path`, relative to the root, and, unless it was deleted, `size` and `modified`; `time`, when the change was seen | `watcher`, the id of the watcher that handled it, if any; `outcome`; `result` |
| `McpListener`                        | `tool`, `arguments` and `headers`                                                                                                                              | `content`, `structuredContent` and `isError`                                  |

- **The HTTP and OpenAPI listeners** run the request through the same server they listen with, routes, parsing and limits included. An `OpenApiListener` checks the request against its document, and answers one that doesn't match with its 400. With `checkResponses`, it checks the response too.
- **The schedule listener** gives the schedule's run the values it would have when due, its `date` included, in the schedule's time zone. It refuses a `time` that the schedule's cron expression doesn't give, so a test can't describe a run that can't happen.
- **The filesystem listener** picks the watcher as it would for a real change: by its patterns and the change's `event`, first match first. A change that no watcher takes is answered without a `watcher` or an `outcome`. `file.name`, `dir` and `ext` follow from `path`.

## 9. Expectations

`Expect` holds what the test checks:

| Entry     | What it checks                                                                    |
| --------- | --------------------------------------------------------------------------------- |
| `outcome` | How the call ended (sections 3 and 4). `completed` if not given.                  |
| `result`  | A workflow's or an agent's result, or a halting step's.                           |
| `value`   | A step's value.                                                                   |
| `state`   | The values of the steps that ran, by their ids.                                   |
| `reply`   | A listener's reply.                                                               |
| `error`   | The error a run ended with.                                                       |
| `Check`   | One value, with matchers, such as greater than, a length or what a list contains. |
| `that`    | An expression of all of these, which must give `true`, for what no matcher says.  |

### Examples

A value in `Expect` is an example of the value that came, matched by these rules:

- **An object checks the keys it gives, and only those.** `result` with `cost = 6.5` passes whatever else the result holds. A result checked by every key would fail whenever a key is added that the test isn't about, and an HTTP reply holds headers, such as `content-length`, that no test means to check. Whether a result has the right shape is already checked, against its `Result` (WF-008).
- **A list has as many entries as the example**, and each entry is checked in turn by the same rules.
- **Any other value must be equal.** `6.5` is equal to the number 6.5, and `"6.5"` is not. `null` is equal only to `null`.

### Checks

An example says what a value is. A `Check` says what is true of it, as Jest's `expect` does: that a number is greater than another, that a list has so many entries or contains one, that a text matches a pattern. `Check` blocks are written directly in `Expect`, beside the examples:

```text
  Test(prices-a-heavy-parcel)
    Workflow(@shipping-cost)
      params
        weight = 18.5
        country = "DE"

    Expect
      result
        currency = "EUR"

      // A range, rather than the price to the cent.
      Check(within-the-rates)
        value = {{ result.cost }}
        greaterThan = 30
        lessThanOrEqual = 50
```

And, for a run of `my-workflow` whose update the API refused:

```text
    Expect
      result
        status = "error"

      Check(the-missing-resource)
        value = {{ result.errors }}
        length = 1
        contains
          type = "NOT_FOUND"
          code = "330"

      Check
        value = {{ result.message }}
        defined = false
```

- **`value`** is a run-time expression of what the call gave: the names of the table above, and `config`. It is the value the matchers are about, like the argument of Jest's `expect(...)`.
- **The matchers** are the other attributes of the check. Each must hold, and a check without one is an error of the test file. Their values are literals, checked when the test file is validated, such as that `greaterThan` is a number and `matches` is a valid regular expression.
- **No conversion.** A matcher given a value of another type fails rather than converts it: `greaterThan = 5` fails for the text `"6"`, as `cost = 6.5` isn't equal to `"6.5"`.
- **An id**, if given, names the check in the report. Otherwise its line does.

| Matcher                                                            | Holds when the value                                                                                                                   | In Jest                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `equals`                                                           | Is equal to it entirely: an object has exactly its keys, and a list exactly its entries                                                | `toEqual`                                                                          |
| `like`                                                             | Matches it as an example, by the rules above                                                                                           | `toMatchObject`                                                                    |
| `oneOf`                                                            | Is equal to one of the values of its list                                                                                              | `expect([...]).toContain(value)`                                                   |
| `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual` | Is a number greater than it, or less than it                                                                                           | `toBeGreaterThan`, `toBeGreaterThanOrEqual`, `toBeLessThan`, `toBeLessThanOrEqual` |
| `closeTo`                                                          | Is a number that differs from it by less than `tolerance`, which is 0.005 if not given                                                 | `toBeCloseTo`                                                                      |
| `length`                                                           | Is a list with that many entries, or a text with that many characters                                                                  | `toHaveLength`                                                                     |
| `contains`                                                         | Is a list with an entry that matches it as an example, or a text that holds it                                                         | `toContain`, `toContainEqual`, `expect.arrayContaining`, `expect.stringContaining` |
| `matches`                                                          | Is a text that matches it, a regular expression that must match the whole text, as a schema's `pattern` does (SCH-005)                 | `toMatch`, which also matches part of a text                                       |
| `startsWith`, `endsWith`                                           | Is a text that starts, or ends, with it                                                                                                | `expect.stringMatching`                                                            |
| `type`                                                             | Is of that type: `string`, `number`, `integer`, `boolean`, `object` or `array`, as the schema language names them (SCH-002), or `null` | `expect.any(...)`                                                                  |
| `defined`                                                          | Is anything but `undefined`, with `true`. With `false`, is `undefined`, as a key that is missing is                                    | `toBeDefined`, `toBeUndefined`                                                     |
| `not`                                                              | Matches none of the matchers it holds, such as `contains` below it                                                                     | `.not`                                                                             |

The comparisons take numbers. A time is compared as one, such as `value = {{ util.date(result.order.created_at).valueOf() }}`.

`that` remains for what no matcher says, such as a condition on every entry of a list: `{{ result.items.every(item => item.price > 0) }}`. It can only say that it gave `false`, so a check, which says what came, is better wherever a matcher fits.

When an expectation fails, the report gives the path of the value, what was expected, what came, and the line of the test file that expected it (DSL-014). For an example, that is `result.cost: expected 6.5, got 7.5`. For a check, it is `Check within-the-rates: expected greater than 30, got 12.5`, named by its id, or else by its line.

## 10. Determinism

A test must give the same result on every run, on every machine:

- **No real systems.** Every connector and model is a mock (section 5), and no listener starts.
- **No environment of the machine.** The script's placeholders read the test's `env` only (section 2).
- **Workflows are deterministic already.** Their expressions can't read the clock or a random value (DSL-102, EXJS-011), so a workflow is given a time as a parameter, as `shipping-report` is given its day. Events that carry a time, such as a schedule's or a file's, take it from the test's `event`.
- **Each test from scratch.** Each test builds what it uses afresh, with its own mocks, so nothing one test does reaches another. Tests run one after another.
- **What is still open.** `util.uuid()` in a session mapping and the session's id differ on every run, so a test shouldn't expect them. A `DelayStep` waits for real. Both are open questions (section 16).

## 11. Running tests

```bash
tessere test --path .
tessere test --path examples/tea-shop
tessere test --path src/workflow/web/quote-shipping.test.tess
tessere test --path test --script src/index.tess --root .
```

- `--path` names the tests to run: a directory's test files, at any depth, outside `node_modules`, or one test file. A path to any other file, such as the `.tess` file a test file tests, is refused, with its test file named. It is required, so that `tessere test` alone shows how to use it: `.` is the current directory.
- `--script` names the script every test file is checked against, in place of those that hold the files they test (section 2).
- `--root` is that of `tessere validate` (CLI-001), for every script; the search for a test file's script doesn't go above it.
- `--only <ids>` runs only the tests with those ids, separated by commas, and every test of the suites with those ids, at any depth.

The report names each file by the description of its suite, then its path, and each test under the suites that hold it, indented one step for each, and after each file the script it was checked against, if the files were checked against more than one. The results go to stdout and the system log to stderr (CLI-008). `tessere test` exits with 0 when every test passes, and with 1 otherwise, including when the script or a test file has a problem, so that it can run in CI. Here three of the tests of the extended example run, and `creates-the-resource` fails, as it does without its `x-request-id` header: the handler `validate-request-id` answers with 400, and `my-workflow` is never called. The `params` of `validate-auth-header` are empty in its event, since its `Params` mark `auth` sensitive:

```text
$ tessere test --path index.test.tess --only quotes-a-parcel,france-weight-limit,creates-the-resource
The shop's workflows, agents and listeners (index.test.tess)
  ✓ quotes-a-parcel: A 2 kg parcel to the Netherlands costs the base rate and 1 euro a kilogram
  ✓ france-weight-limit: A parcel to France weighs at most 20 kg
  ✗ creates-the-resource
      reply.statusCode: expected 200, got 400 (index.test.tess:381)
      reply.body.message: expected "Successfully updated", got "Request requires a valid x-request-id header" (index.test.tess:381)
      The call 1 of the mock of @my-workflow must be made 1 time, but was made 0 times (index.test.tess:362)
      The app log of the run:
        debug request.received     The request was received {"route":"my-http-route","method":"POST","path":"/api/v1/resource"}
        debug workflow.started     The workflow started [validate-auth-header] {"params":{}}
        debug workflow.completed   The workflow completed [validate-auth-header] {"result":true,"duration":0.1}
        debug workflow.started     The workflow started [validate-request-id] {"params":""}
        debug workflow.completed   The workflow completed [validate-request-id] {"result":false,"duration":0.1}
        info  request.completed    The request was answered {"route":"my-http-route","handler":"validate-request-id","workflow":"validate-request-id","method":"POST","path":"/api/…

1 file, 3 tests: 2 passed, 1 failed
```

OQ-11 asks how results are reported to authors who aren't engineers. A test's id and description say what it is about in the author's terms. A failure says which expectation failed, where in the test file, and what the run did, in the app log's events, which the author knows from running the service. The app log of a test is kept at every level, and shown only for a test that fails. The VS Code extension can show the same results, test by test, once `tessere test` writes them as data (section 16).

## 12. How it works

```text
tessere test ──> Dsl: the script, with each test file in its Project ──> one service model
                                                                                 │
     ┌───────────────────────────────── for each test ────────────────────────────┘
     ▼
planTests: which node is built in place of which ──> Builder.session: what the test uses, mocks in place
     │                                                         │
     └──> the Test runs its call: a workflow, a step, an agent or inject(event) ──> Expect ──> report
```

- **Finding.** `TestFileFinder` in the runtime selects the test files of the path, and finds each one's scripts. `Dsl.isMainFile` tells a main file from a file of blocks to import by its first block's type alone, so that a main file with a mistake further on is still found and its problems reported. `Dsl.files` loads a script without checking it, and gives its files, so that the finder knows which main files hold a file. A main file that can't be loaded might hold any file, so it does: the test files near it are reported as not run, with its problems, rather than as having no script.
- **Checking.** `Dsl.process(script, { attach })` validates the script with each test file's root block as a child of the script's root, which the root type accepts only with this option. Every check of the DSL then applies to the test file unchanged: references, `keysOf`, the keys of `config`, scopes and expressions. The runner takes the `TestSuite` out of the model before it builds the service.
- **The component.** `@tessere/test` declares the types:
  - `TestSuite`, of kind `suite`;
  - `Test`, of kind `test`, whose calls `Workflow`, `Agent` and `Listener` are its nested types;
  - `Expect`;
  - `Mocks`, a type of its own, whose nested types `Connector`, `Workflow`, `Agent` and `Model` are of kind `mock`. `Mocks` is its own type so that a mock's `Workflow` and a test's `Workflow` are different types, since a block's type is the nearest one of its name.

  Its classes are:
  - `ConnectorMock`, an `IConnector` and an `IToolProvider`, since an agent's `Connector(@id)` tools list their tools;
  - `ModelMock`, an `IModel`;
  - `WorkflowMock`, an `IWorkflow`, which gives the signature of the workflow it replaces, its `$target`.

  It also holds the matching and the matchers of section 9, and the report.

- **Substitutes.** For each test, `@tessere/test` works out from the model which node is built in place of which:
  - each mock of the test, of the suites around it and of its file, for the same definition merged into one node, whose calls are the test's, then each suite's, from the innermost out, and the file's;
  - a mock that refuses every call, for each other connector and model;
  - `TestSuite/Log`, which does nothing, in place of the script's `Logger`.

  The runtime's `Builder.session` evaluates the script's `Config`, and builds a node when it is asked for, with what it needs, once. It builds a node's substitute in its place, before it looks the node up among those it built. Every reference to the node therefore gets the mock: a step's `connector`, an agent's `model` and its tools, and the workflows a listener calls by id, which the session builds when they are called. The real connector is never instantiated, and its `Config`, with its placeholders, is never evaluated. The `Test` is built in the same session, so that it shares the `Config` and the mocks' instances, whose `times` it checks at the end. A block written `Type(@id)` gets the definition it refers to only if its type takes `$target`, so that a mock of a connector doesn't build the connector it replaces.

- **Running.** A workflow or an agent runs in an execution of its own, as the `Processor` runs a listener's call. The `Processor`'s `ListenerContext` is made by a function of the runtime that both use. A step runs with the workflow's `runStep`, so that it has the workflow's events, scope and formats.
- **The workflow's state.** `@tessere/workflow` adds a run that returns the state with the result or the error. It keeps the values of the steps that ran before a halt or a failure, which `run` drops today.
- **`inject`.** Core adds `IInjectable`, `inject(context, event): Promise<unknown>`, which a listener type may implement, as a connector type may implement `IToolProvider`. A listener type that does declares the shapes of its event and reply in its manifest, as `inject`:
  - The HTTP listener builds its server as `start` does, without listening, and sends the event with Fastify's `inject`, which runs the same hooks, parsers and routes as a request on a socket.
  - The OpenAPI listener uses its HTTP listener's `inject`.
  - The schedule listener handles the run as when it is due.
  - The filesystem listener picks a watcher and handles the change, without its queue.
  - The MCP listener runs the tool's call in an execution, as a `tools/call` request does.

  Each returns what it would send, or for the schedule and filesystem listeners, the outcome of the run, which their `handle` returns for it.

- **The log.** For each test, the runtime gives the shared logger's app log a sink that records every event, at every level, and flushes it before the next test. Without it, a script with no `Logger` would write its app log with the system log. Nothing reaches the script's sinks, and the report can show a failed test's records. The system log is configured as the distribution configures it, from `LOG_LEVEL`, which `tessere test` sets to `error` if it is not set.
- **Fixtures.** `planTests` merges the fixtures of a test's levels by their names. The runtime gives them to the test's build session as `fixtures` (`Builder.session`'s `given`), which evaluates them once the `Config` is, so that a fixture can read a file. An expression evaluated at instantiation reads them where the manifest's new `x-tessere.instantiationScope` names them, as `TestSuite`'s `Mocks` and `Tests` do, and a run-time one where its `scope` names `fixtures`, as a mock's `response` does. The example of a request takes no timing from the request's schema, since it is evaluated where it is written.
- **Two environments.** The service locator is created with the machine's environment, which configures the system log (`LOG_LEVEL`), and the `Builder` with the test's `env`, which the script's placeholders read.

## 13. Changes to existing packages

| Package                                                                             | Change                                                                                                                                                                                                                                                                             | Files                                                                                                |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@tessere/core`                                                                     | `IInjectable` and its guard; the kinds `suite`, `test` and `mock`, which have no Core interface (CORE-019)                                                                                                                                                                         | `src/Listener.ts`, `SPEC.md`                                                                         |
| `@tessere/manifest`                                                                 | `inject` and `response` in a type; `x-tessere.schemaOf`, the schema another type declares, partial or whole; `x-tessere.instantiationScope`, the names an expression evaluated at instantiation reads besides `config`; `$target` in `keysOf`; `fieldSchemaOf` and `partialSchema` | `src/Manifest.ts`, `SPEC.md`                                                                         |
| `@tessere/dsl`                                                                      | `attach`; `isMainFile` and `files`, which tell main files and the files of a script; checking a mock's `request` and `response` and a listener test's `event` with `schemaOf`, references in them included, such as `query = @order-by-id`; the names of `instantiationScope`      | `src/Dsl.ts`, `src/Validator.ts`, `src/ServiceModelBuilder.ts`, `SPEC.md`                            |
| `@tessere/runtime`                                                                  | `Builder`'s `substitutes` and `session`, which builds each node when it is asked for, with values `given` by name; a block's `target` built only for a type that takes `$target`; `$source`; `listenerContext`, from any source of workflows; `testRoot`                           | `src/Builder.ts`, `src/Processor.ts`                                                                 |
| `@tessere/test`                                                                     | New: the types of sections 2 to 9, the mocks, the matching and the report                                                                                                                                                                                                          | `packages/components/test`                                                                           |
| `@tessere/workflow`                                                                 | A run that returns the state with the result or the error; `runStep`                                                                                                                                                                                                               | `src/index.ts`, `src/Runner.ts`, `SPEC.md`                                                           |
| `@tessere/listener-http`                                                            | The server built apart from listening; `inject`                                                                                                                                                                                                                                    | `src/HttpListener.ts`, `manifest.yaml`, `SPEC.md`                                                    |
| `@tessere/listener-openapi`                                                         | `inject`, through its HTTP listener                                                                                                                                                                                                                                                | `src/OpenApiListener.ts`, `manifest.yaml`, `SPEC.md`                                                 |
| `@tessere/listener-schedule`                                                        | `inject`; `handle` returns the outcome of the run                                                                                                                                                                                                                                  | `src/ScheduleListener.ts`, `manifest.yaml`, `SPEC.md`                                                |
| `@tessere/listener-filesystem`                                                      | `inject`; `handle` returns the outcome; its root is opened when it starts, rather than when it is built, since a test builds it without starting it                                                                                                                                | `src/FilesystemListener.ts`, `manifest.yaml`, `SPEC.md`                                              |
| `@tessere/listener-mcp`                                                             | `inject`, with a reply of its own, `McpReply`                                                                                                                                                                                                                                      | `src/McpListener.ts`, `manifest.yaml`, `SPEC.md`                                                     |
| `@tessere/connector-http`, `-postgres`, `-mysql`, `-mongodb`, `-filesystem`, `-mcp` | `response` in their manifests                                                                                                                                                                                                                                                      | `manifest.yaml`                                                                                      |
| `@tessere/tessere`                                                                  | `tessere test`; `TestFileFinder`, which finds the test files of a path and the scripts that hold the files they test; `Runtime.test`, which runs the steps of section 12 in order, as `start` does; the Standard Distribution includes `@tessere/test` and names its test root     | `src/Runtime.ts`, `src/bin.ts`, `services.yaml`, `package.json`, `tsconfig.json`, `SPEC.md`          |
| Examples                                                                            | A test file for the extended example, and the lint step `examples` runs the test files of the examples                                                                                                                                                                             | `examples/extended/index.test.tess`, `examples/extended/services.yaml`, `scripts/check-examples.mjs` |
| Documentation                                                                       | Testing scripts, in the User Guide and the Reference, which say today that `tessere test` is not available; the Internals, on implementing `inject` and `response`                                                                                                                 | `docs/user-guide.md`, `docs/reference.md`, `docs/internals.md`                                       |

The `Processor` and the expression engines don't change. The change to Core is a new minor version of every package (VER-008).

## 14. Alternatives considered

- **Intercepting the network, with nock or undici's `MockAgent`.** The connector's own code would run too, so a test would also check the URL it calls and the headers of its `Config`. But only the components that use `fetch` over HTTP/1.1 could be intercepted this way: the HTTP and MCP connectors, and the Anthropic and OpenAI models. nock intercepts `fetch` only from version 14. The PostgreSQL, MySQL and MongoDB drivers speak protocols of their own over TCP, and the Bedrock SDK uses HTTP/2, so they would need another way anyway. The author would also have to describe what they never wrote: the full URL, the headers as sent, the body as it is encoded, and for a model, its provider's stream of server-sent events. And interception patches globals of the process, which every test shares. A mock of the connector answers the request the author wrote in a step's `options`, in the same way for every connector. Checking what the HTTP connector sends is an open question (section 16).
- **Tests in TypeScript, with Jest and a library of helpers.** Engineers can already test this way, with the runtime (FW-009). Authors who don't write code couldn't (G1), and their scripts and tests would be in two languages.
- **Recorded requests and responses as the form of tests**, one of the options of OQ-11. Recording is quick, but a recording is hard to read and review, holds real data and sometimes secrets, and goes stale silently when the system changes. Recording could later write mocks in this form (section 16).
- **Tests in the script**, as a block of `Project`. There would be one file fewer, but the tests would be deployed with the service, and a mock would be a block that a production script could hold.
- **Listeners started on real ports.** The listeners wouldn't change, but ports collide, a test has to wait for a listener to start, and a schedule's timers and a watcher's changes can't be driven. Fastify's `inject` runs the same routes, hooks and parsers.
- **Checking a test file against the script's model**, given to the DSL as a base. References resolve to the root's definitions as the validator knows them while it checks a script (DSL-062), which a finished model doesn't hold, and every check that reads a definition, such as `keysOf`, would need a second path. Attaching the test file to the script reuses all of them.
- **Replacing a connector after the service is built,** or through a service locator that wraps `instantiate`. A connector's `Config`, with its placeholders, is evaluated before the connector is instantiated, and some connectors reach their system when they are built, as Postgres checks its queries. A substitute is built in the real connector's place, so the real one never exists.
- **A level's mock replacing those around it as a whole**, as the first draft had it. Everything a test's mock answers is then in one place, but a test that changes one call must give every other call again, as two tests of the extended example did with the same `fetch`. Adding a level's calls before those around it lets each level give only what differs, and `replace` keeps the first draft's way where a test needs it.
- **Expectations that refer to a mock's value**, such as the answer of the second reply of `@claude`. The test would read backwards, expecting whatever the mock said, and would depend on the mock's layout: which reply, and where in it. Only mocks would gain from it, while a fixture serves anything a test writes twice, such as a key an API gives and a workflow stores, or a message a mocked workflow gives and a listener answers with.
- **Suites only as files**, one file for each group of tests. A file is already a level of mocks, but a group of a few tests would need a file of its own, and groups couldn't nest.
- **Calls required by default,** as nock's interceptors are. Then a mock that a file gives every test would fail each test that doesn't make its calls, and each test would have to repeat its mocks. A call that must happen says so, with `times`.
- **Mocks that pass on the calls they don't answer** to the real system. A test that sometimes reaches a real system isn't deterministic, and can change its data.
- **Expected values checked exactly.** See section 9.
- **Comparisons as schemas**, with `Expect` holding a schema that the value must match, such as `minimum`, `maxItems` or `pattern`. Authors know the schema language from `Params`, and its engine already words each problem (SCH-030). But a schema says what a value may be on every run rather than what it is on this one, its keywords don't read as comparisons (`exclusiveMinimum` for "greater than"), and without combinators it can't say that a list contains an entry (SCH-003).
- **Matchers as helpers of expressions**, as Jest's asymmetric matchers, such as `cost = {{ match.greaterThan(30) }}`, which would let a matcher stand inside an example. Every expression engine would have to provide them, which is the question of helpers from the distribution ([OQ-26](../../SPEC.md#oq-26-helpers-from-the-distribution)), and `tessere validate` couldn't check their arguments as it checks a check's literals.
- **Operators as keys**, as MongoDB's `"$gt" = 30` below the value. They would be written where the value's own keys are, so a key of the data could be taken for an operator.

## 15. Phases

| Phase                                | Contents                                                                                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Workflows and steps               | `@tessere/test` with `TestSuite`, `Test`, the calls of workflows and steps, `Expect` with its examples and checks; the mocks of connectors, workflows and agents; the mocks that refuse; `env`; `attach`, `requestOf`, `substitutes` and `response`; `tessere test` and its report |
| 2. Listeners                         | `IInjectable` and `inject` in the HTTP, OpenAPI, schedule, filesystem and MCP listeners; `Listener(@id)` tests                                                                                                                                                                     |
| 3. Models and agents                 | The mocks of models, with their replies, for `PromptStep` and agents; `Agent(@id)` tests; the tools of a connector's mock                                                                                                                                                          |
| 4. Distribution, examples and guides | The Standard Distribution includes `@tessere/test`; the extended example's test file, which the lint step runs; the User Guide, the Reference and the Internals                                                                                                                    |
| Later                                | Section 16                                                                                                                                                                                                                                                                         |

Each phase is tested as the rest of the repository is: the packages' unit tests run scripts and test files of their own, written in the tests (NFR-018), and never reach a real system (NFR-017).

## 16. Open questions

- **Ids that differ on every run.** `util.uuid()` in a session mapping or a handler's `params`, and the session's id, can't be expected by a test. Should `tessere test` give them in a sequence, which would need the JavaScript engine to take its source of ids from the execution?
- **Time in tests.** A `DelayStep` waits for real, and a mock can't answer slowly to test a timeout. A clock that the delay step and the timeouts read through the execution, which `tessere test` would make one that doesn't wait, would solve both.
- **Responses that repeat themselves.** A Postgres response's `rowCount` and `row` follow from its `rows`, and a mock must give all three. Should a connector type be able to complete a mock's response, as it builds its own?
- **Recording mocks**, as CLI-004's "recorded responses": a mode of `tessere test` that runs against real systems and writes the calls they answered as mocks. A recording would have to leave out secrets, as events do (LOG-025), and personal data, which the author would have to point out.
- **What the HTTP connector sends**: whether a test should be able to check the URL and the headers of the `Config`, by intercepting the connector's `fetch`, as an option of its mock.
- **Expecting events**, such as that a `LogStep` wrote its warning: a list of events that must have happened, in order, among the others.
- **Matchers inside examples**, as Jest's `expect.any(String)` can stand for a value inside `toMatchObject`, such as an id in a reply's body that can be any text. The DSL has no form of a value that says "a matcher" rather than "this value", so a `Check` names such a value instead.
- **Matchers in mocks.** A mock's call matches a request by example, and by an expression for the rest (section 5). `Check` blocks with `request` in scope could do the same with matchers, such as a request whose `body.total` is greater than 100.
- **Coverage of a script**: the routes, handlers, responders and steps that no test ran.
- **Evaluating agents**, with real models and judgement rather than expected values, apart from tests.
- **Results as data**, such as JUnit for CI and JSON for the VS Code extension's Test Explorer (EXT-002).
- **The names of fixtures in `tessere validate`.** The DSL checks that `config.x` names a key of `Config`, but not that `fixtures.x` names a fixture. A name that isn't one reads `undefined`, which an example then expects to be missing.
- **Step ids in `tessere validate`.** `tessere test` checks a test's `step` before it runs. The DSL could check it if `within` could reach the steps of a workflow at every depth.
- **Streamed replies.** An HTTP test that asks for server-sent events gets them as the body's text. Should its reply hold the events instead?
- **Tests in parallel.** The executions of a service share one store, so tests run one after another.

## 17. Accepting the proposal

If the proposal is accepted:

- A new component SPEC, for `@tessere/test`, gives a section of requirements, `TEST-`, for test files and how they are checked, tests and their calls, mocks and their matching, expectations, the environment and the report. They get their ids then, since ids are never reused.
- OQ-11 is resolved, and CLI-004 and NFR-008 refer to the component's SPEC.
- CORE-019 adds the kinds `suite`, `test` and `mock`. The Core SPEC adds `IInjectable`, the type fields `inject` and `response`, and the test root of a service definition (CORE-023).
- The DSL SPEC adds `attach`, and the manifest SPEC adds `schemaOf` and `$target` in `keysOf` (CORE-018).
- The runtime's section of the specification adds `Builder`'s substitutes.
- The workflow SPEC adds the run that returns its state and `runStep`. The SPECs of the HTTP, OpenAPI, schedule, filesystem and MCP listeners add `inject`, and the runtime SPEC adds `tessere test`.
- The User Guide and the Reference describe testing scripts, and the extended example has a test file.
- The open questions of section 16 become open questions of the specification.
