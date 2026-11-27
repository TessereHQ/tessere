# Testing Tessere scripts

This guide is for people who write Tessere scripts and want to know that they work before they run them. It shows how to write tests for a script, run them, and read what they report. It assumes you know how scripts are written, from the [User Guide](user-guide.md). The [Reference](reference.md#testsuite) lists every block of a test file in detail.

Its examples are the tests of [examples/tea-shop](../examples/tea-shop), a small shop whose script is split into files, and, for agents, those of [examples/extended](../examples/extended/index.test.tess).

> Tessere is in early development, and testing follows [a draft proposal](proposals/testing.md), so the language of test files may still change. This guide describes what works today, and marks what is planned as **Not available yet**.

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
- [Environment and determinism](#environment-and-determinism)
- [Troubleshooting](#troubleshooting)
- [What doesn't work yet](#what-doesnt-work-yet)
- [Where to go next](#where-to-go-next)

## What a test is

A test runs part of your script and checks what comes out. It can run one step of a workflow, a whole workflow, an agent, or a listener's handling of one event. The systems the script calls are replaced by mocks that the test describes:

- **No test reaches a real system.** Every connector and model that no mock replaces refuses every call, so a test can't send a request or spend tokens by mistake.
- **No listener starts.** A test sends a listener its event directly, so no port is opened and no timer or file watcher runs.
- **Nothing is logged to the script's sinks.** The app log of each test is recorded instead, and shown for a test that fails.

So a test gives the same result on every run and every machine, needs no credentials, and can run in CI beside `tessere validate`.

A test file is made of these parts, which the sections below describe one by one:

- **`TestSuite`**, the root block of a test file, which holds its tests.
- **`Test(id)`**, one test: a call, and what it must give.
- **The call**: `Workflow(@id)`, `Agent(@id)` or `Listener(@id)`, which says what the test runs, with what.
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

`tessere test` checks a test file as part of the script it tests, as if its `TestSuite` were a block of the script's `Project`. So its references are to the script's definitions, a call's `params` are checked against the `Params` of what it calls, and an expression can read only the keys of the script's `Config`. A mistake in a test file is reported with its line before any test runs, as a mistake in the script is.

A `TestSuite` holds `Test` blocks, and can give, for all of them:

- **`description`**, which the report shows before the file's path, as in `What shipping a parcel costs (src/workflow/web/quote-shipping.test.tess)`.
- **`env`**, the values of the environment variables and secrets that the script's `Config` reads ([Environment and determinism](#environment-and-determinism)).
- **`fixtures`**, values by name that the tests read ([Fixtures](#fixtures)).
- **`Mocks`**, which every test of the file gets ([Mocks](#mocks)).

A test can give an `env`, `fixtures` and `Mocks` of its own as well, besides its call and its `Expect`. A test file can also import files, as a script can ([Sharing mocks between files](#sharing-mocks-between-files)).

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

1. It looks for main files, those whose block is `Project`, in the directory of the test file, then in the one above, and so on. It stops at the first directory that has any, or at the project root, if you give `--root`.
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
- **`state`**, the value of each step that ran, by its id.
- **`error`**, the error the run ended with: its `message`, its `code`, and its other fields, such as the `problems` of rejected parameters.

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

- **`request`** is an example of a request: every value it gives must be equal to the request's, and an object checks only the keys it gives. The orders step also sends `query.customer`, which `Call(orders)` doesn't check. A `request` is checked against what the connector takes, as a step's `options` are, so a request that no step could send is reported. It can refer to what a step's options can, such as a query of a database connector, `query = @order-by-id`. For an `OpenApiConnector`, it names the operation as a step does, with `operationId`, or `method` and `path`. The mock stands in for the connector, so a test's requests are not checked against the OpenAPI document: that happens when the service runs.
- **`condition`**, an expression with `request` in scope, makes a call answer only the requests it gives `true` for.
- **`response`** is what the connector gives the step, never what the system sends on the wire. For an `HttpConnector`, that's its `status` and `data`, with `statusText`, `headers` and `data` given `""`, `{}` and `null` if you leave them out. An `OpenApiConnector` gives the same. For a `PostgresConnector`, it's `rows`, `rowCount` and `row`. It is checked against what the connector's type says it gives.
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

| Listener                             | `event`                                                                                                     | `reply`                                                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `HttpListener` and `OpenApiListener` | `method`, `path`, and `query`, `headers` and `body`. An object or a list is sent as JSON, a text as text    | `statusCode`, `headers` and `body`, parsed when it is JSON                        |
| `ScheduleListener`                   | `schedule`, the id of one of its schedules, and `time`, when it is due, which its cron expression must give | `outcome`: `completed`, `rejected` or `failed`; and the `result`                  |
| `FilesystemListener`                 | `event` (`created`, `changed` or `deleted`), `path`, and `size`, `modified` and `time`                      | `watcher`, the one that handled it, if any; `outcome`; and the `result`           |
| `McpListener`                        | `tool`, its `arguments`, and `headers`                                                                      | `content`, `structuredContent` and `isError`, as the calling agent would get them |

An `OpenApiListener` checks the event against its document, as it does a request. A schedule's run gets the values it would have when it is due, such as `schedule.date`, so a test can check the parameters a schedule gives the workflow it runs, with a mock of the workflow. The extended example's `daily-report-is-about-yesterday` does that.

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
