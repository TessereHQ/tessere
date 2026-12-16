# Testing Tessere scripts

This guide is for people who write Tessere scripts and want to know that they work before they run them. It shows how to write tests for a script, run them, and read what they report. It assumes you know how scripts are written, from the [User Guide](user-guide.md). The [Reference](reference.md#testsuite) lists every block of a test file in detail.

Its examples are the tests of [examples/tea-shop](../examples/tea-shop), a small shop whose script is split into files; for agents, those of [examples/extended](../examples/extended/index.test.tess); and for a command-line app, those of [examples/hello-app](../examples/hello-app/index.test.tess).

> Tessere is in early development. This guide describes what works today, and marks what is planned as **Not available yet**.

## Contents

- [What a test is](#what-a-test-is)
- [Your first test](#your-first-test)
- [Test files](#test-files)
- [Running tests](#running-tests)
- [Testing a workflow](#testing-a-workflow)
- [Testing a step](#testing-a-step)
- [Expectations](#expectations)
- [Mocks](#mocks)
- [Fixtures](#fixtures)
- [Testing an agent](#testing-an-agent)
- [Testing a listener](#testing-a-listener)
- [Testing a command](#testing-a-command)
- [Environment and determinism](#environment-and-determinism)
- [Troubleshooting](#troubleshooting)
- [What doesn't work yet](#what-doesnt-work-yet)
- [Where to go next](#where-to-go-next)

## What a test is

A test runs part of your script and checks what comes out. It can run one step of a workflow, a whole workflow, an agent, a listener's handling of one event, or an app's command, given a command line. The systems the script calls are replaced by mocks that the test describes:

- **No test reaches a real system.** Every connector and model that no mock replaces refuses every call, so a test can't send a request or spend tokens by mistake.
- **No listener starts.** A test sends a listener its event directly, so no port is opened and no timer or file watcher runs.
- **Nothing is logged to the script's sinks.** The app log of each test is recorded instead, and shown for a test that fails.

So a test gives the same result on every run and every machine, needs no credentials, and can run in CI beside `tessere validate`.

A test file is made of these parts, which the sections below describe one by one:

- **`TestSuite`**, the root block of a test file, which holds its tests.
- **`Test(id)`**, one test: a call, and what it must give.
- **The call**: `Workflow(@id)`, `Agent(@id)`, `Listener(@id)` or `Command(@id)`, which says what the test runs, with what.
- **`Expect`**, what the call must give.
- **`Mocks`**, what stands in for the script's connectors, models, workflows and agents.
- **`env`**, the environment variables and secrets the script reads, and **`fixtures`**, values by name that the test file reads.

## Your first test

The tea shop's `quote-shipping` workflow, in `src/workflow/web/quote-shipping.tess`, works out what shipping a parcel costs. It looks up the rate of the country, or the default rate, in the shop's data, and adds a base price to a price per kilogram:

```text
Workflow(quote-shipping)
  description = "What shipping a parcel to a country costs."

  Params
    country: string
    weight: number
      description = "Kilograms"
      minimum = 0

  Result
    country: string
    weight: number
    cost: number
      description = "Euros"

  Steps
    DataStep(rate)
      resolver = {{ config.shop.shipping[params.country] ?? config.shop.shipping.default }}

    DataStep(quote)
      resolver = {{
        const cost = state.rate.base + state.rate.perKg * params.weight
        return {
          country: params.country,
          weight: params.weight,
          cost: Math.round(cost * 100) / 100
        }
      }}
```

The rates are in `src/data/shop.yaml`, which the script's `Config` reads as `config.shop`:

```yaml
shipping:
  NL: { base: 4.95, perKg: 1 }
  US: { base: 14.95, perKg: 4 }
  default: { base: 19.95, perKg: 5 }
```

So a 2 kg parcel to the Netherlands costs 4.95 + 2 × 1 = 6.95 euros. This test says so. It is the first of `src/workflow/web/quote-shipping.test.tess`, beside the workflow:

```text
TestSuite
  description = "What shipping a parcel costs"

  Test(to-the-netherlands)
    description = "The base rate and 1 euro a kilogram"

    Workflow(@quote-shipping)
      params
        country = "NL"
        weight = 2

    Expect
      result
        country = "NL"
        weight = 2
        cost = 6.95
```

- **`TestSuite`** is the root block of every test file. Its `description` says what the file is about.
- **`Test(to-the-netherlands)`** is the test. Its id, unique in the file, names it in the report, and its `description` says what it shows.
- **`Workflow(@quote-shipping)`** runs the workflow with these `params`, as a route's handler would: in an execution of its own, with every step.
- **`Expect`** says what the run must give. `result` is an example of the workflow's result: each key it gives must have that value, and keys it leaves out aren't checked.

Run it from the tea shop's directory:

```bash
cd examples/tea-shop
tessere test --path src/workflow/web/quote-shipping.test.tess
```

The file holds two more tests, which later sections come to, and all three pass:

```text
What shipping a parcel costs (src/workflow/web/quote-shipping.test.tess)
  ✓ to-the-netherlands: The base rate and 1 euro a kilogram
  ✓ elsewhere: A country without a rate of its own costs the default rate
  ✓ rounds-to-the-cent

1 file, 3 tests: 3 passed, 0 failed
```

To see a test fail, expect a cost of 7 instead. The report says which value was wrong, what came instead, and the line of the test file that expected it. It also shows the app log of the run, at every level, so you can see which steps ran and what each one produced:

```text
What shipping a parcel costs (src/workflow/web/quote-shipping.test.tess)
  ✗ to-the-netherlands: The base rate and 1 euro a kilogram
      result.cost: expected 7, got 6.95 (src/workflow/web/quote-shipping.test.tess:18)
      The app log of the run:
        debug workflow.started     The workflow started [quote-shipping] {"params":{"country":"NL","weight":2}}
        debug step.started         The step started [quote-shipping.rate] {"type":"DataStep"}
        debug step.completed       The step completed [quote-shipping.rate] {"output":{"base":4.95,"perKg":1},"duration":0.2}
        debug step.started         The step started [quote-shipping.quote] {"type":"DataStep"}
        debug step.completed       The step completed [quote-shipping.quote] {"output":{"country":"NL","weight":2,"cost":6.95},"duration":0.1}
        debug workflow.completed   The workflow completed [quote-shipping] {"result":{"country":"NL","weight":2,"cost":6.95},"duration":1.4}
  ✓ elsewhere: A country without a rate of its own costs the default rate
  ✓ rounds-to-the-cent

1 file, 3 tests: 2 passed, 1 failed
```

`tessere test` exits with 1 when a test fails, and with 0 when every test passes.

A test file is checked before any of its tests run, as part of the script it tests. `@quote-shipping` must be a workflow of the script, and the `params` must be its `Params`. A parameter it doesn't take stops the file from running:

```text
src/workflow/web/quote-shipping.test.tess
  ! src/workflow/web/quote-shipping.test.tess:17:9: error DSL_INVALID_VALUE: 'express' is not one of the Params of @quote-shipping. Available: country, weight

1 file, 0 tests: 0 passed, 0 failed, 1 file could not run
```

## Test files

### What a test file holds

Tests are written in the script language, in files of their own, whose names end in `.test.tess`. A test file's name says what it tests: `quote-shipping.test.tess` tests `quote-shipping.tess`, beside it. `tessere run` and `tessere bundle` never read test files.

`tessere test` checks a test file as part of the script it tests, as if its `TestSuite` were a block of the script's `Service`. So its references are to the script's definitions, a call's `params` are checked against the `Params` of what it calls, and an expression can read only the keys of the script's `Config`. A mistake in a test file is reported with its line before any test runs, as a mistake in the script is.

A `TestSuite` holds `Test` blocks, and can give, for all of them:

- **`description`**, which the report shows before the file's path, as in `What shipping a parcel costs (src/workflow/web/quote-shipping.test.tess)`.
- **`env`**, the values of the environment variables and secrets that the script's `Config` reads ([Environment and determinism](#environment-and-determinism)).
- **`process`**, values of `process` that the script's `Config` reads in place of the machine's ([Pinning process](#pinning-process)).
- **`fixtures`**, values by name that the tests read ([Fixtures](#fixtures)).
- **`Mocks`**, which every test of the file gets ([Mocks](#mocks)).

A test can give an `env`, `process`, `fixtures` and `Mocks` of its own as well, besides its call and its `Expect`. A test file can also import files, as a script can ([Sharing mocks between files](#sharing-mocks-between-files)).

### Suites in suites

A `TestSuite` can hold suites of its own, at any depth, as Jest's `describe` does, to group the tests that need the same things. A nested suite takes an id, and can give a `description`, an `env`, `fixtures` and `Mocks`, which every test in it gets on top of those of the suites around it:

```text
TestSuite
  description = "The checkout"

  // For every test in the file.
  Mocks
    Workflow(@customer-overview)
      Call
        params
          customerId = "ada"
        result
          found = true
          customerId = "ada"
          name = "Ada Lovelace"
          country = "NL"
          orders = []
          loyalty
            tier = "gold"
            discount = 0.1

  TestSuite(unknown-items)
    description = "Baskets the shop can't price"

    Test(a-mug)
      Workflow(@checkout)
        params
          customerId = "ada"
          items
            - sku = "mug"
              quantity = 1

      Expect
        result
          error = "unknown-item"
          skus
            - "mug"
```

The report shows each test under the suites that hold it, indented one step for each. The ids of the tests and the suites of a file must all differ, at any depth.

### Test files in a project

A script of [many files](user-guide.md#project-layout) can have a test file beside each of them. The tea shop has four (abridged here):

```
src/
├── index.tess                          the main file, which imports the others
├── data/shop.yaml
├── listener/
│   ├── web-listener.tess
│   └── web-listener.test.tess
└── workflow/web/
    ├── checkout.tess
    ├── checkout.test.tess
    ├── customer-overview.tess
    ├── customer-overview.test.tess
    ├── quote-shipping.tess
    └── quote-shipping.test.tess
```

A file that a script imports isn't a script on its own: `quote-shipping.tess` reads `config.shop`, which the `Config` of `index.tess` gives. So `tessere test` checks `quote-shipping.test.tess` against the script that holds `quote-shipping.tess`, which is `src/index.tess`. It finds that script this way:

1. It looks for main files, those whose block is `Service`, in the directory of the test file, then in the one above, and so on. It stops at the first directory that has any, or at the project root, if you give `--root`.
2. Of those main files, it takes the ones that import the file the test file tests, directly or through other files, or that are that file.
3. A test file whose name matches no file beside it, such as `checkout-scenarios.test.tess`, is checked against every main file of that directory.

If two main files there hold the file, such as `index.tess` and a `dev.tess` that imports some of the same files, the test file runs once against each, and the report names the script after the file. If none does, the test file can't run, and the report says why. `--script` names the script to check every test file against instead, and then nothing is looked for.

## Running tests

### Choosing the tests

`tessere test` runs the test files of `--path`, or `-p`, which you always give. Without it, `tessere test` shows how to use it.

```bash
tessere test --path .
tessere test --path examples/tea-shop
tessere test --path src/workflow
tessere test --path src/workflow/web/quote-shipping.test.tess
tessere test --path . --only to-the-netherlands,unknown-items
tessere test --path test --script src/index.tess --root .
```

`--path` can be:

- **A directory**, such as `.` for the current one: every file in it whose name ends in `.test.tess`, at any depth, outside `node_modules`.
- **A test file**: that file. It runs against the script that holds the file of its name, as [Test files in a project](#test-files-in-a-project) describes: `quote-shipping.test.tess` against the one that holds `quote-shipping.tess`.

A path to any other file, such as `quote-shipping.tess` itself, is refused, with its test file named if it has one:

```text
src/workflow/web/quote-shipping.tess is neither a directory nor a test file, *.test.tess: its tests are in src/workflow/web/quote-shipping.test.tess
```

The options:

- **`--only`** runs only the tests with those ids, separated by commas, and every test of the suites with those ids.
- **`--script`** names the script to check every test file against, in place of those that hold the files they test. Use it when the test files are kept apart from the script, such as in a `test/` directory.
- **`--root`** is the project root of the scripts, as for `tessere validate`. The search for a test file's script doesn't go above it.

Each test builds only what it uses, with its mocks in place, so a definition that it doesn't reach can't fail it. The tests run one after another.

### Reading the report

The report goes to stdout: each file, by the `description` of its `TestSuite` and then its path, and each of its tests with a ✓ or a ✗, under the suites that hold it. In a terminal, the description is yellow and the path gray. A file whose suite gives no description, or that can't be read, is named by its path alone, in yellow. For a test that failed, it says what was expected, what came, and the line of the test file that expected it, and shows the app log of the run. The last line counts the files and the tests.

A file can also be marked with a `!`, when none of its tests could run. It is counted in the last line as a file that could not run:

- **The test file has an error**, which the `!` line gives.
- **Its script has errors**: the file is marked `Not run: its script has errors`, and the script's errors are written to stderr before the report, as `tessere validate` writes them.
- **No script holds the file it tests**, which the `!` line explains.

`tessere test` exits with 0 when every test passes, and with 1 when a test fails or a file can't run. It also exits with 1 when the path has no test files, such as `No test files in src/connector`.

### In CI

Both commands exit with 1 on a problem, so either fails a CI job:

```bash
tessere validate --script src/index.tess
tessere test --path .
```

The system log goes to its sinks from the level `LOG_LEVEL` gives, and only from `error` if it isn't set, so a run that goes well writes the report alone.

## Testing a workflow

`Workflow(@id)` with `params` runs the workflow as a handler calls it, with every step, and `Expect` says what it must give. Besides its `result`, a test can check:

- **`outcome`**, how the run ended: `completed`, when the workflow gave its result; `rejected`, when its parameters don't match its `Params` or break one of its rules; or `failed`, when a step failed or the result didn't match the workflow's `Result`. An `Expect` without an `outcome` expects `completed`, and a test without `Expect` only expects its call to complete.
- **`state`**, the value of each step of the workflow's `Steps` that ran, by its id: of every step for a run that completed, and of the steps before the halt or the failure for one that a `HaltStep` ended or that failed. The steps inside a `BundleStep` aren't in it, only the bundle's value. A rejected run has no state.
- **`error`**, the error the run ended with: its `message`, its `code`, and its other fields. Rejected parameters have `problems`; a failed step has `stepId`, and with it `problems` for a value that doesn't match its `Result`, `assertion` and `data` for a failed assertion, and `workflowId` and `problems` for a `WorkflowStep` whose workflow rejected its parameters ([Errors of a workflow](reference.md#errors-of-a-workflow)).

This test checks the rate that `quote-shipping`'s first step found:

```text
  Test(finds-the-rate)
    Workflow(@quote-shipping)
      params
        country = "NL"
        weight = 2

    Expect
      state
        rate
          base = 4.95
          perKg = 1
```

A test's `params` are checked against the workflow's `Params` before any test runs, so a test can't give a parameter that they refuse, such as a negative `weight`. A [rule](user-guide.md#rules-for-parameters) is checked when the workflow runs, so a test can show that a rule rejects parameters. The extended example's `shipping-cost` workflow has a rule, `france-weight`, which a parcel to France over 20 kg breaks:

```text
  Test(france-weight-limit)
    Workflow(@shipping-cost)
      params
        weight = 25
        country = "FR"

    Expect
      outcome = "rejected"
      error
        problems
          - rule = "france-weight"
            error
              code = "TOO_HEAVY"
```

## Testing a step

`step` runs one step of the workflow, at any depth, and `state` gives the values that the steps before it would have stored, by their ids. Only those the step reads are needed. This is the third test of `quote-shipping.test.tess`, which runs the `quote` step with a rate of its own, to show that the cost is rounded to the cent:

```text
  Test(rounds-to-the-cent)
    Workflow(@quote-shipping)
      step = "quote"
      params
        country = "US"
        weight = 0.333
      state
        rate
          base = 14.95
          perKg = 4

    Expect
      value
        cost = 16.28
```

The step runs as its workflow would run it: its condition first, then the step, with its events and the check of its `Result`. Its `params` are checked against the workflow's `Params`, so a step can't be tested with parameters that no run could have. A step's run ends in one of these outcomes:

- **`completed`**, with its `value`.
- **`skipped`**, when its condition gave `false`.
- **`halted`**, when a `HaltStep` ended the workflow, with the `result`.
- **`rejected`** or **`failed`**, as for a workflow.

A skipped step gives `value = null`, as it stores, or no value if it never stores one, as a `LogStep`. A `LogStep` or an `AssertStep` that ran completes without a value. A `BundleStep` under test runs its steps too. `Expect` has no `state` for a step: check its `value`.

A step test is refused before it runs, and reported as failed, when its `step` is not a step of the workflow (`@steps has no step 'nosuch'. Its steps: …`), when a key of its `state` is not the id of one of its steps (`state gives 'anything', which is not a step of @steps`), or when it gives `state` without `step`. A step also can't run in a test that [mocks its workflow](#mocking-a-workflow-or-an-agent).

A step inside a `ForEachStep` reads the item its run is for, and the item's position, as `item` and `index`. Such a step has an id when it is a step of a bundle that the for-each runs for each item, as `line` is here:

```text
  Schema(line)
    sku: string
    quantity: integer

  Workflow(price-order)
    Params
      lines: [@line]
    Result: any
    Steps
      ForEachStep(lines)
        collection = {{ params.lines }}
        Item: @line
        BundleStep
          Steps
            ConnectorStep(price)
              connector = @catalog
              options
                method = "GET"
                path = {{ `/prices/${item.sku}` }}
            DataStep(line)
              resolver = {{ ({ position: index + 1, total: state.price.data.amount * item.quantity }) }}
          resolver = {{ state.line }}
```

A test of the step gives them as `item`, which is checked against the for-each's `Item`, and `index`. Without them, the step reads `null` and `0`:

```text
  Test(prices-a-line)
    Workflow(@price-order)
      step = "line"
      params
        lines = []
      item
        sku = "tea"
        quantity = 3
      index = 2
      state
        price
          data
            amount = 4.5

    Expect
      value
        position = 3
        total = 13.5
```

An item that doesn't match `Item` fails the test's run with `WORKFLOW_INVALID_COLLECTION`. A test that gives `item` or `index` without `step` is refused before it runs, as one that gives `state` without it is; one that gives them for a step outside a for-each fails.

`customer-overview` ends with a `HaltStep`, `missing`, for a customer that the shop doesn't know: its condition holds when the bundle before it, `sources`, gave `null`. These two tests show it both ways:

```text
  Test(halts-for-an-unknown-customer)
    Workflow(@customer-overview)
      step = "missing"
      params
        customerId = "nobody"
      state
        sources = null

    Expect
      outcome = "halted"
      result
        found = false
        customerId = "nobody"

  Test(goes-on-for-a-known-customer)
    Workflow(@customer-overview)
      step = "missing"
      params
        customerId = "ada"
      state
        sources
          name = "Ada Lovelace"

    Expect
      outcome = "skipped"
```

## Expectations

### Examples

Each value in `Expect` is an example of what the call gave:

- **An object** checks only the keys it gives.
- **A list** must have as many entries as the example, each checked the same way.
- **Any other value** must be equal: `6.5` is equal to 6.5, and `"6.5"` is not.

An example can be an expression, such as `{{ fixtures.payment }}`, of the test file's [fixtures](#fixtures) and the script's `config`.

### Checks

A `Check` says what is true of a value, rather than what it is. Its `value` is an expression of what the call gave, which can read `outcome`, `result`, `value`, `state`, `reply`, `error` and `fixtures`. Its other attributes are matchers, each of which must hold:

```text
    Expect
      result
        payment
          status = "settled"

      Check(the-total)
        value = {{ result.total }}
        closeTo = 9.25

      Check
        value = {{ result.lines }}
        length = 1
        contains
          name = "Earl Grey"

      that = {{ result.lines.every((line) => line.amount > 0) }}
```

| Matcher                                                            | Holds when the value                                                                        |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `equals`                                                           | Is equal to it entirely: an object has exactly its keys                                     |
| `like`                                                             | Matches it as an example                                                                    |
| `oneOf`                                                            | Is equal to one of the values of its list                                                   |
| `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual` | Is a number greater, or less, than it                                                       |
| `closeTo`                                                          | Is a number that differs from it by less than `tolerance`, 0.005 if not given               |
| `length`                                                           | Is a list with that many entries, or a text with that many characters                       |
| `contains`                                                         | Is a list with an entry that matches it as an example, or a text that holds it              |
| `matches`                                                          | Is a text that matches it, a regular expression that must match the whole text              |
| `startsWith`, `endsWith`                                           | Is a text that starts, or ends, with it                                                     |
| `type`                                                             | Is of that type: `string`, `number`, `integer`, `boolean`, `object`, `array` or `null`      |
| `defined`                                                          | Is anything but `undefined`, with `true`, or is `undefined`, as a missing key, with `false` |
| `not`                                                              | Matches none of the matchers below it                                                       |

A matcher given a value of another type fails, rather than converting it: `greaterThan = 5` fails for the text `"6"`. A check's id, if it has one, names it in the report. `that` is an expression of the same names, which must give `true`, for anything no matcher says.

## Mocks

In a test, every connector and model of the script is replaced: by a mock that the test, a suite around it or its file gives in `Mocks`, or else by one that refuses every call. The script's workflows and agents run for real unless you mock them, since they are what a test is about.

### Mocking a connector

`customer-overview` asks three systems at once through the `backend` connector: a customer's profile, their orders and their loyalty tier. Its test file gives a mock of the connector that answers all three for Ada:

```text
TestSuite
  description = "What the shop knows about a customer"

  Mocks
    Connector(@backend)
      Call(profile)
        request
          method = "GET"
          path = "customers/ada"
        response
          status = 200
          data
            name = "Ada Lovelace"
            country = "NL"
      Call(orders)
        request
          method = "GET"
          path = "orders"
        response
          status = 200
          data = []
      Call(loyalty)
        request
          method = "GET"
          path = "loyalty/ada"
        response
          status = 200
          data
            tier = "gold"
            discount = 0.1

  Test(ada)
    Workflow(@customer-overview)
      params
        customerId = "ada"

    Expect
      result
        found = true
        name = "Ada Lovelace"
        orders = []
        loyalty
          tier = "gold"
```

Each request the connector gets is answered by the first `Call` whose `request` matches it. Its id, if it has one, names it in the report.

- **`request`** is an example of a request: every value it gives must be equal to the request's, and an object checks only the keys it gives. A request is compared as the step's `options` give it, before the connector would do anything with it: for an `HttpConnector`, `path = "/orders"` and `path = "orders"` call the same URL when the service runs, but a mock's `path = "orders"` only answers a step that writes it that way. For an `McpConnector`, the request is the `tool` and its `arguments`. The orders step also sends `query.customer`, which `Call(orders)` doesn't check. A `request` is checked against what the connector takes, as a step's `options` are, so a request that no step could send is reported. It can refer to what a step's options can, such as a query of a database connector or of a GraphQL connector, `query = @order-by-id`. For an `OpenApiConnector`, it names the operation as a step does, with `operationId`, or `method` and `path`. The mock stands in for the connector, so a test's requests are not checked against the OpenAPI document: that happens when the service runs. To test what a workflow does when the connector fails, give the call an `error` with the connector's `code`, such as `code = "OPENAPI_CALL_FAILED"`.
- **`condition`**, an expression with `request` in scope, makes a call answer only the requests it gives `true` for.
- **`response`** is what the connector gives the step, never what the system sends on the wire. For an `HttpConnector`, that's its `status` and `data`, with `statusText`, `headers` and `data` given `""`, `{}` and `null` if you leave them out. An `OpenApiConnector` gives the same. For a `PostgresConnector`, it's `rows`, `rowCount` and `row`. For a `FilesystemConnector`, it's what the operation stores, such as `path`, `content`, `size` and `modified` for a `read` ([Reference](reference.md#filesystemconnector)); an entry of `entries` needs its `path`, `name`, `type` and `modified`. For an `McpConnector`, it's `content`, `structuredContent`, `isError` and `text`, with `content`, `isError` and `text` given `[]`, `false` and `""` if you leave them out; `text` isn't worked out from `content` here, so give what the workflow reads. For a `KafkaConnector`, it's the `topic`, and the `partition` and `offset` Kafka wrote the message at, with `messages` given `[]` if you leave it out; for an `AmqpConnector`, the `address` and the `messageId`, with `messages` likewise. For a `GrpcConnector`, it's the status, as `code`, its `message`, the response message, as `body`, and the response's `metadata`, given `"OK"`, `""`, `null` and `{}` if you leave them out. For a `GraphqlConnector`, it's the `status`, `headers`, `data`, `errors` and `extensions`, given `200`, `{}`, `null`, `[]` and `{}` if you leave them out. For a `Neo4jConnector`, it's `rows`, `rowCount`, `row` and `counters`, the seven counts of what the query changed. For a `RedisConnector`, it's `value`, Redis's answer as the step stores it, such as `null` for a key that isn't there; a request gives its key as the step does, as a list of parts, without the connector's `keyPrefix`. It is checked against what the connector's type says it gives. A mock's response reaches the step as you write it: an `HttpConnector`'s real `headers` have lower-case names, and a value with a comma is a list ([HttpConnector](reference.md#httpconnector)), so write a mock's the same way, and the workflow reads in the test what it reads in production.
- **`error`**, in place of a `response`, makes the call fail as the connector would, with a `message`, and a `code` if you like.

A `response` can be an expression of the `request`:

```text
      Call
        request
          method = "POST"
          path = "payments"
        response = {{ ({ status: 201, data: { id: `pay-${request.body.customerId}`, status: "settled" } }) }}
```

And this call makes the payment fail, so that a test can show that the checkout fails with it:

```text
      Call
        request
          method = "POST"
          path = "payments"
        error
          message = "The payment system is down"
          code = "ECONNREFUSED"
```

A call without `times` answers any number of requests, none included. A call with `times = n` must answer exactly `n`, or the test fails. Once a call is used up, the next one that matches answers. So a system whose answer changes from one request to the next is written as one call for each answer, in order. This mock answers the checkout's payment as pending, then its confirmation as settled:

```text
    Mocks
      Connector(@backend)
        Call(pending)
          times = 1
          request
            method = "POST"
            path = "payments"
          response
            status = 201
            data
              id = "pay-1"
              status = "pending"
              retryAfterMs = 0
        Call(settled)
          times = 1
          request
            method = "GET"
            path = "payments/pay-1"
          response
            status = 200
            data
              id = "pay-1"
              status = "settled"
```

`retryAfterMs = 0` matters: the checkout's `DelayStep` waits as long as the payment system says, and waits for real in a test.

A request that no call answers fails its step, and the test, with the request and why each call didn't match it. Here `Call(loyalty)` is missing:

```text
      No call of the mock of @backend answers the request {"method":"GET","path":"loyalty/ada"}:
        - its call 'profile': request.path: expected "customers/ada", got "loyalty/ada"
        - its call 'orders': request.path: expected "orders", got "loyalty/ada" (src/workflow/web/customer-overview.test.tess:8)
```

A connector with no mock at all refuses every call, and the report names the mock to write:

```text
      No mock answers the call of @backend, with the request {"method":"GET","path":"customers/ada"}: mock it with Connector(@backend)
```

### How mocks add up

Mocks at several levels add up: the file's, those of each suite around a test, and the test's own. For the same connector, the test's calls are tried first, then those of each suite, from the innermost out, and the file's last. So each level gives only the calls that differ.

The second test of `customer-overview.test.tess` is about a customer the shop doesn't know. It gives only the two answers that differ from the file's, and the file's `Call(orders)` still answers:

```text
  Test(unknown-customer)
    Mocks
      Connector(@backend)
        Call
          request
            path = "customers/nobody"
          response
            status = 404
        Call
          request
            path = "loyalty/nobody"
          response
            status = 404

    Workflow(@customer-overview)
      params
        customerId = "nobody"

    Expect
      result
        found = false
        customerId = "nobody"
```

A mock that says `replace = true` replaces the mocks of the same connector around it instead, for a test that gives every call itself. A call with `times` is checked in every test that gets it, so leave `times` out of a call that a suite or the file gives several tests. Otherwise each test that doesn't make the call fails:

```text
      The call 'orders' of the mock of @backend must be made 2 times, but was made 1 time (src/workflow/web/customer-overview.test.tess:18)
```

### Mocking a workflow or an agent

`Workflow(@id)` and `Agent(@id)` in `Mocks` replace a workflow or an agent everywhere it is called: in a `WorkflowStep`, an `AgentStep`, an agent's `Tools`, and a listener's handlers. Their calls give a `params` example and a `result`, or an `error`.

The checkout looks the customer up with `customer-overview`, which has tests of its own. So `checkout.test.tess` gives its result, and tests only the checkout's own steps:

```text
  Mocks
    Workflow(@customer-overview)
      Call
        params
          customerId = "ada"
        result
          found = true
          customerId = "ada"
          name = "Ada Lovelace"
          country = "NL"
          orders = []
          loyalty
            tier = "gold"
            discount = 0.1
```

A mock keeps the id, description and `Params` of what it replaces, and rejects parameters that its `Params` refuse, as the original would. Its `result` is checked against the original's `Result` before any test runs, so a mock can't give what the workflow never would. `found = "yes"` is refused:

```text
  ! src/workflow/web/checkout.test.tess:12:11: error DSL_INVALID_VALUE: 'result.found' must be true or false
```

### Mocking the tools of an MCP server

A mock of an `McpConnector` answers a step's call by its `tool` and `arguments`:

```text
Mocks
  Connector(@shipping)
    Call(cost)
      request
        tool = "shipping-cost"
      response
        structuredContent
          cost = 9.5
          currency = "EUR"
        text = "9.50 euros"
```

For an agent that offers the connector's tools with `Connector(@id)`, the mock also says which tools the server lists, in `tools`: each with its `name`, and if you like its `description` and its `input`, a JSON Schema. Without them the agent finds no tools: a run whose `include` names one ends with `AGENT_TOOLS_UNAVAILABLE`, as it does for a connector with no mock at all.

```text
Mocks
  Connector(@shipping)
    tools
      - name = "shipping-cost"
        description = "Calculates the cost of shipping a parcel"
        input
          type = "object"
          properties
            weight
              type = "number"
      - name = "delivery-time"

    Call(time)
      request
        tool = "delivery-time"
        arguments
          country = "FR"
      response
        content
          - type = "text"
            text = "3 days"
        text = "3 days"
```

The model's mock asks for a tool by the name the model sees, with the agent's `prefix`, such as `ship_delivery-time`. The connector's mock gets the call under the tool's own name, `delivery-time`, with the model's `input` as its `arguments`. The model is given the response's `structuredContent` as JSON, or else its `text`, and with `isError = true` it is told that the tool failed, with that text. [Testing an agent](#testing-an-agent) shows a model's mock.

### Sharing mocks between files

A test file can import files, as a script can, and an import puts the blocks of its file in its place. So mocks that several test files need can be written once. If the `Mocks` of `customer-overview.test.tess`, what the backend answers about Ada, were in `src/test/backend-mocks.tess`, any test file could use them:

```text
TestSuite
  import "../../test/backend-mocks.tess"

  Test(ada)
    Workflow(@customer-overview)
      params
        customerId = "ada"

    Expect
      result
        name = "Ada Lovelace"
```

The path is relative to the test file. The imported file holds the `Mocks` block alone, and isn't a test file, so don't end its name in `.test.tess`.

## Fixtures

A test often writes the same value twice: a mock gives it, and the test expects it back, because what the test checks is that the script passes it on as it is. Such a value can be written once, as a fixture. `fixtures` gives values by name, which the test reads as `fixtures.<name>`:

```text
  Test(settles-at-once)
    fixtures
      payment = "pay-ada-925"

    Mocks
      Connector(@backend)
        Call
          times = 1
          request
            method = "POST"
            path = "payments"
          response
            status = 201
            data
              id = {{ fixtures.payment }}
              status = "settled"

    Workflow(@checkout)
      params
        customerId = "ada"
        items
          - sku = "tea"
            quantity = 1

    Expect
      result
        payment
          id = {{ fixtures.payment }}
```

- **Where they're given.** A test, a suite and the file can each give `fixtures`. A test gets those of every level around it, and a level's replace those of the levels around it with the same names, as an `env`'s do.
- **What they can be.** A fixture is a literal, or a [file](user-guide.md#values-from-files), such as `rates = %json("fixtures/rates.json")%` for a long text or a large example, whose path is relative to the test file. It can't be an expression. A level can also read all of its fixtures from one file, as `fixtures = %yaml("fixtures.yaml")%`, if no other level around a test gives any.
- **Where they're read.** Every expression of a test file can read `fixtures`, besides `config`: in a mock's `request`, `response`, `result` and `condition`, in a model's replies, in a call's `params`, `state` and `event`, and in `Expect`'s examples, checks and `that`.

A name that isn't a fixture reads `undefined`, since nothing checks it before the test runs, as it checks a key of `config`. An example of `undefined` expects the key to be missing, so a misspelled name fails the test rather than passing it:

```text
      result.cost: expected undefined, got 6.95 (src/workflow/web/quote-shipping.test.tess:12)
```

`env` and `fixtures` differ in who reads them. The script reads `env`, through its `Config`. Only the test file reads `fixtures`.

## Testing an agent

`Agent(@id)` with `params` runs an agent. Its model is replaced too, and a `Model(@id)` mock replies as the test says, one `Reply` for each time the model is asked, in order. In the extended example, `shipping-assistant` answers questions about shipping with the `shipping-cost` workflow as one of its tools:

```text
  Test(prices-with-the-workflow)
    fixtures
      answer = "It costs €6.50."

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
        question = "What does 2 kg to the Netherlands cost?"

    Expect
      result
        answer = {{ fixtures.answer }}
```

A reply gives one of these:

- **`calls`**, the tools the model asks for, each by its `tool` name, which for a workflow or an agent is its id, with its `input`. The agent runs the tools for real, unless they are mocked, and asks the model again with their results.
- **`answer`**, an answer of the shape of the agent's `Result`, given as structured output.
- **`text`**, the model's text.

A reply's `condition`, with `request` in scope, checks what the agent tells the model, such as a tool's result. A reply whose condition gives `false` fails the run. A `Reply` can also give `stop`, as `max_tokens` or `refusal`, to test how a run fails, and `usage`, the tokens it counts, to test a `tokenBudget`.

An agent that offers a connector's tools, with `Connector(@id)` in its `Tools`, gets them from the connector's mock, which lists them in `tools` ([Mocking the tools of an MCP server](#mocking-the-tools-of-an-mcp-server)).

A model's replies are one conversation, so a model's mock in a test or a suite replaces one around it as a whole, rather than adding to it. A request after the last reply fails the test, and so does a reply left unused. The same mocks serve a `PromptStep`, whose model replies with an `answer`.

A test like this shows that the agent's tools, their parameters and its `Result` work together. It can't show that a real model would ask for those tools, or answer well.

## Testing a listener

`Listener(@id)` sends a listener one `event`, and the test checks its `reply`. The listener handles the event as it would one from outside: its session mapping, routes, handlers and responders, with the workflows they call. It isn't started, so no port is opened and no timer or file watcher runs. The tea shop's `web-listener.test.tess` sends its `shop` listener a request for a shipping quote, which its route answers by running `quote-shipping` for real:

```text
  Test(quotes-shipping)
    Listener(@shop)
      event
        method = "GET"
        path = "/shipping/US"
        query
          weight = "2"

    Expect
      reply
        statusCode = 200
        body
          country = "US"
          cost = 22.95
```

Its other test mocks the workflow its route calls, to show which responder answers a customer the shop doesn't know:

```text
  Test(checkout-of-an-unknown-customer)
    description = "A customer the shop doesn't know is answered with 404"

    Mocks
      Workflow(@checkout)
        Call
          times = 1
          params
            customerId = "nobody"
          result
            error = "unknown-customer"
            customerId = "nobody"

    Listener(@shop)
      event
        method = "POST"
        path = "/checkout"
        body
          customerId = "nobody"
          items
            - sku = "tea"
              quantity = 1

    Expect
      reply
        statusCode = 404
        body
          error = "unknown-customer"
```

`params` in the mock's call is an example, so the test also shows that the route passes the customer's id on.

Each type of listener takes an event and gives a reply of its own shape, which the test's `event` is checked against before it runs:

| Listener                             | `event`                                                                                                                                                                                                                         | `reply`                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `HttpListener` and `OpenApiListener` | `method`, one of `GET`, `HEAD`, `POST`, `PUT`, `DELETE`, `OPTIONS`, `PATCH`, and `path`; and `query`, `headers` and `body`                                                                                                      | `statusCode`; `headers`, by lower-case name; and `body`, parsed when the response is JSON, a text otherwise, `null` for none       |
| `ScheduleListener`                   | `schedule`, the id of one of its schedules, and `time`, when it is due, which its cron expression must give                                                                                                                     | `outcome`: `completed` or `failed`; and the `result`                                                                               |
| `FilesystemListener`                 | `event` (`created`, `changed` or `deleted`), `path`, and `size`, `modified` and `time`                                                                                                                                          | `watcher`, the one that handled it, if any; `outcome`; and the `result`                                                            |
| `McpListener`                        | `tool`, its `arguments`, and `headers`                                                                                                                                                                                          | `content`, `structuredContent` and `isError`, as the calling agent would get them                                                  |
| `KafkaListener`                      | `topic`, one its routes read; `key` or `keyBytes`; `value` or `bytes`; `headers`, `partition`, `offset`, `timestamp`; and `attempt`                                                                                             | `route`, the one that took it, if any; `outcome`; `action`, what the listener does next; `delay` or `deadLetter`; and the `result` |
| `AmqpListener`                       | `address`, one its routes read; `value` or `bytes`; `messageId`, `correlationId`, `subject`, `replyTo`, `to`, `contentType`, `properties`, `annotations`, `durable`, `priority`, `deliveryCount`, `creationTime`; and `attempt` | `route`, the one that took it, if any; `outcome`; `action`, what the listener does next; `delay`; and the `result`                 |
| `GrpcListener`                       | `method`, as `<package>.<Service>/<Method>`, of a service it serves; `body`, the request message; and `metadata`                                                                                                                | `code`, the status's name; `message`, with a status other than `OK`; `body`, the response message, with `OK`; and `metadata`       |
| `GraphqlListener`                    | `query`, the document; `operationName`; `variables`; and `headers`                                                                                                                                                              | `status`, the HTTP status; `data`, for a request whose operation ran; and `errors`, if it has any                                  |
| `SoapListener`                       | `operation`, one of an endpoint it serves; `version`, `1.1` or `1.2`; `body`, the request message; `headers`, `httpHeaders`; `security`, a `usernameToken` and a `timestamp`; and `addressing`                                  | `status`, the HTTP status; `body`, the response message; `fault`, or `null`; and `headers` and `httpHeaders`                       |

A request sent to an `HttpListener` goes through everything a real one does: routes, the reading of the body with its limits, validators, handlers and responders, so a test can also check a 404, a 405 with its `Allow` header, or a 415. In the `event`:

- `query` and `headers` give each name a text or a list of texts, so write `page = "2"`, not `page = 2`. A header given as a list arrives as one text, joined with `, `, as a repeated header does.
- `body`: an object, a list, a number or a boolean is sent as JSON, and a text as `text/plain`, unless `headers` gives another `content-type`.
- The request also has the headers `host`, as `localhost:80`, and `user-agent`, and no `accept`.

In the `reply`, `headers` holds the response's headers as texts, such as `content-type = "application/json; charset=utf-8"`. When a test fails, the report shows the app log of the run, with the request's events.

A `FilesystemListener` is sent one change. `event` and `path` are required; `size`, `modified` and `time` are what the run reads as `file.size`, `file.modified` and `file.time`, and `time` is now if you leave it out. The first watcher that takes the change runs its workflow or agent, as for a change it sees itself. Nothing is read from disk, so the root needn't exist.

- **The run's outcome is in the reply.** The test's own `outcome` is `completed` whenever the listener took the event, so check `reply.outcome`: `completed` or `failed`. Parameters that the watcher can't map, or that its workflow rejects, fail the run too, as a mistake in the script, and the report's app log says what is wrong. `result` is given only for `completed`.
- **A change no watcher takes** gives an empty reply, without `watcher` or `outcome`: check it with `that = {{ reply.watcher === undefined }}`.
- **`enabled`.** A listener with `enabled = false` still handles the event. A watcher with `enabled = false` takes nothing.
- **`existing`** plays no part: the change is never a file that was there at the start.
- **`path`** is cleaned up, so `./inbox//a.json` is `inbox/a.json`.

A mock of a `FilesystemConnector` reads no file and applies none of its rules: it answers a path that leaves the root like any other. To show what a workflow does when the connector refuses or fails, give the call an `error` with the code, such as `code = "FS_NOT_FOUND"`. A `request` is compared with what the step gives, so a path is matched as the step wrote it.

An `McpListener`'s event is one call of a tool: `tool`, the id of its workflow or agent, its `arguments`, and the `headers` of the request, which the listener's `Session` and the tools' `params` read. The listener doesn't check their `Host` and `Origin`, as it checks those of an HTTP request. Their names are lower-cased, as an HTTP request has them, so a header written `X-Client-Id` is read as `request.headers["x-client-id"]`. The reply is what the calling agent would get: `content`, with `structuredContent` for a result that is an object, and `isError` when the call was rejected or failed. A `tool` the listener doesn't offer fails the test. No progress is sent, so a `Progress` block is not something a test can check.

```text
Test(listener-call)
  Listener(@tools)
    event
      tool = "quote"
      arguments
        weight = 2
        country = "DE"
      headers
        x-client-id = "c1"

  Expect
    reply
      structuredContent
        text = "9.50 euros"

Test(listener-call-without-header)
  Listener(@tools)
    event
      tool = "quote"
      arguments
        weight = 2
        country = "DE"

  Expect
    reply
      isError = true
      content
        - type = "text"
          text = "{\"error\":\"The arguments could not be mapped\"}"
```

An `OpenApiListener` handles the event as it does a request: the `path` is the document's path after the listener's `basePath`, the event is checked against its operation, and an event that doesn't match gives the reply a client would get, with `statusCode` 400 and the problems in `body.errors`. With `checkResponses`, the response is checked too: if a mocked workflow gives a result that doesn't fit the documented response, the `reply` has `statusCode` 500. So a test of an `OpenApiListener` also tests the script against the document. A schedule's run gets the values it would have when it is due, such as `schedule.date`, so a test can check the parameters a schedule gives the workflow it runs, with a mock of the workflow. The extended example's `daily-report-is-about-yesterday` does that.

A `KafkaListener` is sent one message, as it would read it from its topic, which must be one its routes read. `value` is sent as its JSON, or, for a text, as the text itself, which suits a route with `format = "text"`; `bytes` gives the value's bytes in Base64 instead, as `keyBytes` does the key's. `partition` and `offset` are 0 if you leave them out, and `timestamp` is now. The first route of the topic that takes the message runs its workflow or agent once, and the reply says how that ended, as `outcome`: `completed`, `skipped`, `rejected` or `failed`. It also says, as `action`, what the listener would do next: `commit`; `retry`, after `delay` milliseconds; `stop` its partition; `skip` the message; or send it to the `dead-letter` topic, `deadLetter`. The listener does none of it: nothing is committed, run again or sent, so a test needs no Kafka. `attempt`, 1 if you leave it out, says which attempt of the message this is, so that a test can show what happens after the last retry. [examples/hello-kafka](../examples/hello-kafka/index.test.tess) tests both:

```text
Test(a-fulfilment-that-keeps-failing-goes-to-the-dead-letter-topic)
  Mocks
    Workflow(@fulfil-order)
      Call
        error
          message = "The warehouse is down"

  Listener(@fulfilment)
    event
      topic = "shop.orders"
      headers
        type = "OrderPlaced"
      value
        orderId = "o-2"
        customer = "bob"
        items
          - sku = "mug"
            quantity = 1
      attempt = 3

  Expect
    reply
      route = "placed"
      outcome = "failed"
      action = "dead-letter"
      deadLetter = "shop.orders.dead"
```

Its route gives `retryCount = 2`, so its third attempt is its last. With `attempt` left out, the reply is `action = "retry"` and `delay = 1000`. A mock of a `KafkaConnector` sends nothing: its `request` is compared with the step's `options`, so it checks what the step would send, and to show a step that fails, give the call an `error` with the code, such as `code = "KAFKA_UNKNOWN_TOPIC"`.

An `AmqpListener` is sent one message likewise, as it would read it from its address, which must be one its routes read. `value` is sent as its JSON, or, for a text, as the text itself, in UTF-8; `bytes` gives the body's bytes in Base64 instead, and neither gives a message without a body. A property you leave out is `null`, and `properties` and `annotations` are `{}`, but `durable` is `true`, `priority` 4, `deliveryCount` 0, and `creationTime` now. The reply's `outcome` is `completed`, `unmatched`, `rejected` or `failed`, and its `action` is what the listener would do next: `accept` the message; `retry` it, after `delay` milliseconds; `requeue` it; `reject` it, for the broker to dead-letter; or `skip` it. Nothing is settled, so a test needs no broker. [examples/hello-amqp](../examples/hello-amqp/index.test.tess) shows a message that no route takes:

```text
Test(a-message-of-another-subject-is-rejected)
  Listener(@fulfilment)
    event
      address = "/queues/shop.orders"
      subject = "OrderShipped"
      value
        orderId = "o-1"

  Expect
    reply
      outcome = "unmatched"
      action = "reject"
```

A mock of an `AmqpConnector` sends nothing either. To show a step that fails, give its call an `error` with the code, such as `code = "AMQP_RELEASED"`, for a message that the broker routed to no queue.

A `GrpcListener` is sent one call, as a client would make it: `method` names the method, as its routes do, `body` is the request message, the empty message if you leave it out, and `metadata` the call's metadata, each a text or a list of texts. A name given a list arrives as one text, joined with `, `, as a name sent more than once does (`; ` for `cookie`); under a name that ends in `-bin`, it stays a list. The call goes through the handlers of its method's route, with their workflows or agents and their responders, and the reply is the answer the client would get: its `code`, such as `OK` or `NOT_FOUND`; its `message`, with any other status; its `body`, the response message as the client would read it, with `OK`; and its `metadata`. A method no route serves is answered `UNIMPLEMENTED`, and parameters that the workflow's `Params` refuse `INVALID_ARGUMENT`, as they would be. A method the `.proto` files don't declare, one of a service the listener doesn't serve, and a `body` or `metadata` that a client couldn't send, such as a field that the request type doesn't have, fail the test instead, since no client could make the call. Nothing listens, so a test needs no port. [examples/hello-grpc](../examples/hello-grpc/index.test.tess) sends its catalogue a product it doesn't sell, with the request id that the listener's first handler requires:

```text
Test(the-catalogue-sells-no-kettle)
  Listener(@catalog)
    event
      method = "shop.v1.Catalog/GetProduct"
      body
        sku = "kettle"
      metadata
        x-request-id = "r-2"

  Expect
    reply
      code = "NOT_FOUND"
      message = "The shop sells no kettle"
```

A 64-bit integer in a message is a text, so a test expects `priceCents = "650"`, as a client would read it. A mock of a `GrpcConnector` calls nothing, and gives a text name's `metadata` as its joined text, as a real call does, `"a, b"` for a name sent twice, with only a `-bin` name a list: its `request` is compared with the step's `options`, its `method`, `body` and `metadata`, and its `response` is what the step stores. A status the server answers with, such as `NOT_FOUND`, is a `response` too, since it doesn't fail the step: `code = "NOT_FOUND"`, with its `message`. To show a call that gets no answer, which fails the step, give it an `error` with the code, such as `code = "GRPC_UNAVAILABLE"`.

A `GraphqlListener` is sent one request, as a client would send it, a `POST` of JSON to its path: `query` is the document, `variables` its variables, `operationName` the operation, for a document of several, and `headers` the request's headers, each a text. Its `accept` is that of GraphQL's newer clients, `application/graphql-response+json`, unless `headers` gives another. The request goes through everything a real one does: the checks of its document and its variables against the schema, and the resolvers of the fields it reads, with their handlers, workflows or agents, errors and values. The reply is the response the client would get: its `status`, such as `200`, `294` for a response with errors, or `422` for a request the listener refused; its `data`, for a request whose operation ran; and its `errors`, if it has any. `Expect` checks a list entry by entry, and an object by the keys it gives, so an error of `errors` can check only its `message` and its `extensions.code`, and not its `locations`. Nothing listens, so a test needs no port. [examples/hello-graphql](../examples/hello-graphql/index.test.tess) sends its catalogue a mutation without the API key that the listener's handler requires, so that its workflow doesn't run:

```text
Test(the-catalogue-refuses-a-mutation-without-the-key)
  Listener(@catalog)
    event
      query = "mutation { reserve(sku: \"pot\", quantity: 1) { remaining } }"

  Expect
    reply
      status = 294
      data = null
      errors
        - message = "A mutation needs the shop's API key, in the x-api-key header"
          extensions
            code = "UNAUTHENTICATED"
```

A mock of a `GraphqlConnector` sends nothing: its `request` is compared with the step's `options`, its `query`, as `query = @product`, or its `document`, and its `variables` and `headers`, and its `response` is what the step stores. A response with errors is a `response` too, since it doesn't fail the step: give its `errors`, each with its `message` and `extensions`, and the `status` the API would answer with, such as `294`. To show a call that gets no response, which fails the step, give it an `error` with the code, such as `code = "GRAPHQL_CALL_FAILED"`.

A `SoapListener` is sent one call, as a client would make it: `operation` names the operation, as its routes do; `version`, `1.1` or `1.2`, that of an endpoint it serves, that of its first if you leave it out; `body` is the request message, the empty message if you leave it out; `headers` its SOAP header blocks and `httpHeaders` its HTTP headers; `security` its WS-Security header, a `usernameToken`, with `username`, `password` and `passwordType`, and a `timestamp`, with its `ttl`; and `addressing = true` gives it WS-Addressing's headers. The envelope is written as a connector would write it, and goes through everything a real one does: the checks of its envelope, its header blocks and its message against the WSDL, and the handlers of its operation's route, with their workflows or agents and their responders. The reply is the answer the client would get, read as a connector reads it: its `status`, such as `200`, or `500` with a fault in SOAP 1.1; its `body`, the response message, or `null` with a fault; its `fault`, with its `name`, `code`, `reason` and `detail`, or `null`; and its `headers` and `httpHeaders`. An operation no route serves is answered with `Not implemented`, as it would be. An operation the listener doesn't serve, and a `body` or `headers` that a client couldn't send, such as an element that the operation's input doesn't have, fail the test instead, since no client could make the call. Nothing listens, so a test needs no port. [examples/hello-soap](../examples/hello-soap/index.test.tess) asks its catalogue for a product it doesn't sell, with the username token that the listener's first handler requires:

```text
Test(the-catalogue-sells-no-kettle)
  Listener(@catalog)
    event
      operation = "GetProduct"
      body
        sku = "kettle"
      security
        usernameToken
          username = "shop"
          password = "tea-time"

  Expect
    reply
      status = 500
      body = null
      fault
        name = "UnknownProduct"
        code = "Sender"
        reason = "The shop sells no kettle"
        detail
          sku = ["kettle"]
```

A message is a value by the local names of its elements, so a `decimal`, such as a price, is a text, and an element that may repeat is a list, even of one, as a client would read them. A mock of a `SoapConnector` calls nothing: its `request` is compared with the step's `options`, its `operation`, `body`, `headers` and `httpHeaders`, and its `response` is what the step stores, `status`, `body`, `fault`, `headers` and `httpHeaders`, checked against what the connector declares. A fault the server answers with is a `response` too, since it doesn't fail the step: `status = 500`, with its `fault`, such as `name = "CustomerNotFound"`, `code`, `reason` and `detail`. To show a call that gets no answer, which fails the step, give it an `error` with the code, such as `code = "SOAP_UNAVAILABLE"`.

## Testing a command

A script whose root is an [`App`](user-guide.md#command-line-apps) is tested as a service is: its workflows and agents with `Workflow(@id)` and `Agent(@id)`, and its commands with `Command(@id)`, which runs a command with a command line, and the test checks its `reply`. Run an app's tests with the command of a distribution of apps, such as `tessere-cli test --path examples/hello-app`. The tests of [examples/hello-app](../examples/hello-app/index.test.tess) run its `hello` command:

```text
  Test(says-hello)
    Command(@hello)
      args = ["--name", "Ada"]
    Expect
      reply
        exitCode = 0
        stdout = "Hello, Ada!\n"
        stderr = ""
```

`args` is the command line after the command's name, as a shell splits it into words, so `hello-app hello --name Ada` is `["--name", "Ada"]`. The app's options come after it too, as a user may write them: `["--name", "Ada", "--json"]`. Without `args`, the line is the command's name alone.

The command runs as the app runs a line that names it: the app reads the line, with its options, runs the command's workflow or agent, and writes the first output whose condition holds, or its `Output(failed)` if the run fails. Nothing reaches the terminal. The `reply` is what the run gave:

- **`exitCode`**, the exit code: the output's, 1 for a command that failed without one of its own, and 1 for a line the app can't read, such as one without a required argument.
- **`stdout`** and **`stderr`**, the text the run wrote to each, with the line break after each write. Color tags, such as `<error>`, are left out, as they are when the output goes to a file, and their text is kept.

A command that exits with a code other than 0 still completes: its `outcome` is `completed`, and the test checks its `exitCode`. Output that is JSON is checked best by reading it:

```text
  Test(prints-json)
    Command(@hello)
      args = ["--name", "Ada", "--shout", "--json"]
    Expect
      Check
        value = {{ JSON.parse(reply.stdout) }}
        equals
          greeting = "HELLO, ADA!"
          refused = false
```

and help, which is long, with `contains`:

```text
  Test(needs-a-name)
    Command(@hello)
    Expect
      reply
        exitCode = 1
      Check
        value = {{ reply.stderr }}
        contains = "--name"
```

The app is built around the command without its workflows, agents, connectors and models: those the command reaches are built when it reaches them, with the test's mocks in place, as for a listener. So a test of one command isn't failed by a workflow it doesn't run, and `Mocks` replace a connector the command's workflow calls, or the workflow itself, as in any test.

## Environment and determinism

`env` holds the values of the environment variables and secrets that the script's `%env(...)%` and `%secret(...)%` read: every one that the `Config` reads without a default. They are the only values a test sees. `tessere test` reads neither your machine's environment nor a `.env` file for them, so a test can't use a production secret by mistake, and gives the same result on every machine. A suite's and a test's `env` replace the values of the levels around it with the same names.

The tea shop needs no `env`, since its only variable, `PORT`, has a default. If its `Config` read a secret, `payments_key = %secret(PAYMENTS_KEY)%`, each test would fail until the test file gave it, even with `PAYMENTS_KEY` set on the machine:

```text
      The service can't be built for the test: Cannot evaluate config.payments_key in Config at src/index.tess:24:3: The secret 'PAYMENTS_KEY', read at src/index.tess:30:20, is not set. Secrets are read from environment variables for now (src/workflow/web/quote-shipping.test.tess:10)
```

A value that only connectors and models read is never used, since they are all mocked, so any value does there:

```text
TestSuite
  env
    PAYMENTS_KEY = "unused"
```

The rest of what makes a test give the same result every time:

- **Workflows are deterministic already.** Their expressions can't read the clock or a random value, so a workflow that needs a time is given it as a parameter. Events that carry a time, such as a schedule's or a file's, take it from the test's `event`.
- **Each test starts from scratch.** Each test builds what it uses afresh, with its own mocks, so nothing one test does reaches another.
- **What is still open.** `util.uuid()` in a session mapping, and the session's id, differ on every run, so a test shouldn't expect them. A `DelayStep` waits for real, so keep the delays a mock gives short.

The system log's settings, such as `LOG_LEVEL`, still come from the machine, since they are the distribution's rather than the script's.

### Pinning process

What the script's `Config` reads of [`process`](reference.md#process), such as `process.cpus`, does come from the machine, since it is a fact about the process that runs the tests. A `Config` that sizes a pool to it gives one number on a laptop and another in CI. `process` pins the values a test depends on:

```text
TestSuite
  process
    cpus = 4

  Test(pool)
    Workflow(@pool-size)
    Expect
      result = 8
```

Each value replaces the machine's with the same name, and the others stay the machine's. A suite's and a test's `process` replace the values of the levels around it with the same names, as `env` does. A name the distribution doesn't give, such as `cpu`, or a value of another type, such as `cpus = "four"`, fails the test, and the failure names it.

## Troubleshooting

| What you see                                                                                  | What to do                                                                                                                                                                |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DSL_UNRESOLVED_REFERENCE: Nothing is defined with the id 'quote-shiping'`, in a test file    | Check the id. The message lists those of the script the test file was checked against                                                                                     |
| `DSL_INVALID_VALUE: 'express' is not one of the Params of @quote-shipping`                    | A call's `params` must be the `Params` of what it calls                                                                                                                   |
| `DSL_INVALID_VALUE: 'request' has no 'methd'. Available: method, path, query, headers, body`  | A mock's `request` is checked against what the connector takes                                                                                                            |
| `DSL_INVALID_VALUE: 'result.found' must be true or false`, in a mock                          | A mock's `result` is checked against the `Result` of what it replaces                                                                                                     |
| `Not run: its script has errors`                                                              | Fix the script's errors, which are written before the report. `tessere validate` gives the same                                                                           |
| `No script holds gift-wrap.tess, the file it tests: …`                                        | Import the file from a main file, or name the script with `--script`. The message lists the main files it looked at ([Test files in a project](#test-files-in-a-project)) |
| `No main file is in its directory or above. Name its script with --script`                    | No directory from the test file's up to `--root` has a main file                                                                                                          |
| `No mock answers the call of @backend, with the request …: mock it with Connector(@backend)`  | The connector has no mock in this test, its suites or its file                                                                                                            |
| `No call of the mock of @backend answers the request …`                                       | No `Call` matches the request. The lines below it say why, call by call                                                                                                   |
| `The call 'orders' of the mock of @backend must be made 2 times, but was made 1 time`         | Change `times`, or leave it out of a call that several tests get                                                                                                          |
| `The service can't be built for the test: … The secret 'PAYMENTS_KEY', read at …, is not set` | Give the value in an `env` of the test file                                                                                                                               |
| `src/index.tess is neither a directory nor a test file, *.test.tess`                          | Name the test file, or a directory, such as `.`, to run every test file in it                                                                                             |
| `No test files in src/connector`                                                              | The path holds no file whose name ends in `.test.tess`, or, with `--only`, none of those tests                                                                            |
| `expected undefined, got …`, for an example of a fixture                                      | Check the fixture's name                                                                                                                                                  |

## What doesn't work yet

> **Not available yet.** Ids that are the same on every run, for `util.uuid()` and a session's id; a clock that a `DelayStep` doesn't wait for; recording mocks from real systems; and results for CI and the VS Code extension, such as JUnit reports.

## Where to go next

- The [Reference](reference.md#testsuite): every block of a test file, and the [command's options](reference.md#running-tests).
- The tests of [examples/tea-shop](../examples/tea-shop), beside the files they test, and [examples/extended/index.test.tess](../examples/extended/index.test.tess), which tests the extended example at every level, its agents and listeners included.
- [The proposal](proposals/testing.md) behind testing, with the design, what it changed in each package, and the open questions.
