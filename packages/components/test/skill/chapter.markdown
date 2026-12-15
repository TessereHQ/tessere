---
description: >-
  Read it before you write or change a test file, *.test.tess, or when tessere test fails: what a test can call, what it
  expects, how to mock a workflow or another system, how to give the environment, and how to run one step or one test.
---

# Tests

A test makes one call and says what it must give. No listener starts, no other system is reached, and neither the environment nor `.env` is read. `tessere export components --type TestSuite.Test` lists what a test takes, and each part has a path of its own, such as `TestSuite.Mocks.Connector.Call`.

```bash
tessere test --path .                            # every test below this folder
tessere test --path src/index.test.tess          # one file; naming index.tess is refused
tessere test --path . --only dollars,finding     # tests or suites, by id
```

`src/workflow/exchange.test.tess` tests `exchange.tess` beside it, and runs against the main file that imports that, in its folder or the nearest above. A failed test shows what was expected, what came, and the log of the run with the value of each step, which is the quickest way to see where it went wrong.

## A test file

```tess
TestSuite
  description = "Money exchange"

  // Each variable without a default, and each secret. Any value does here,
  // since only the connector reads it, and that is mocked.
  env
    RATES_TOKEN = "unused"

  TestSuite(exchanging)
    description = "With a mock of the workflow that finds the rate"

    // For every test of the suite.
    Mocks
      Workflow(@find-rate)
        // The first call that matches answers.
        Call(dollar)
          params
            currency = "USD"
          result = 0.9
        // Without params, it answers the rest.
        Call(unknown)
          result = null

    Test(dollars)
      Workflow(@exchange)
        params
          currency = "USD"
          amount = 50
      Expect
        result
          outcome = "exchanged"
          euros = 45
```

- The file, a suite in it and a test can each have `env`, `fixtures` and `Mocks`. The innermost wins, also over a default in the script: `FEE = "1.5"` in the `env` of one test holds for that test alone. Values of `env` are text.
- A variable or a secret that `env` lacks fails every test, with its name.
- `fixtures` are values that the test file reads as `{{ fixtures.<name> }}`.
- Ids of tests and suites differ in the whole file.

## The call

| Call            | Takes                                                                                                               | `Expect` checks                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `Workflow(@id)` | `params`                                                                                                            | `result`, `state`, `outcome`, `error`   |
| `Workflow(@id)` | `params`, `step`, and `state`, what the steps before it would store; inside a `ForEachStep` also `item` and `index` | `value`, `outcome`, `error`             |
| `Listener(@id)` | `event`                                                                                                             | `reply`, `outcome`                      |
| `Agent(@id)`    | `params`, with a mock of its model                                                                                  | `result`, `outcome`, `error`            |
| `Command(@id)`  | `args`, a list of text                                                                                              | `reply`: `exitCode`, `stdout`, `stderr` |

`tessere export components --type <Listener>` shows the `event` that a listener takes and the `reply` it gives. Test what a listener does through it, since `validate` can't see whether its routes, its checks and its choice of a reply are right. One step alone suits a calculation with many cases:

```tess
// One step, given what the steps before it would have stored.
Test(rounds-to-the-cent)
  Workflow(@exchange)
    step = "euros"
    params
      currency = "USD"
      amount = 0.99
    state
      rate = 0.915
  Expect
    value = 0.91
```

`params` written out are checked before any test runs, so those that the workflow refuses need an expression, `params = {{ ({ amount: 0 }) }}`, and end as `rejected`. A workflow whose `Params` are all optional still needs `params`, alone on its line.

## Expect

Each value is an example: an object checks only the keys it gives, a list its length and every item, and anything else must be equal. `outcome` is `completed` unless you say otherwise: `failed` when a step fails or the result doesn't fit, `rejected` when `Params` refuse the call, and for one step also `skipped` or `halted`. A workflow that a `HaltStep` ended has `completed`, and so has a listener that replied with an error: check the `reply`.

For what an example can't say, a `Check` has a `value` and matchers, and `that` is an expression that must give `true`:

```tess
Expect
  result
    outcome = "unknown-currency"
  // The steps after the halt didn't run.
  Check(stopped)
    value = {{ state.euros }}
    defined = false
```

The matchers are `equals` (no other keys), `like` (an example), `oneOf`, `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual`, `closeTo`, `length`, `contains`, `matches` (the whole text), `startsWith`, `endsWith`, `type`, `defined`, and `not` with matchers below it.

- A name that doesn't exist is `undefined` here too, so `that = {{ result.typo !== 2 }}` passes: prefer examples.
- The `error` of a failed workflow has its `message` and, if there is one, a `code`. Don't expect a `stepId`: it is there only when a step's condition or value was refused, not when a connector or an expression failed.
- `that` and the `value` of a `Check` read `outcome`, `result`, `value`, `state`, `reply` and `error`. The `condition` and the answer of a mock read the `request` of a connector, or the `params` of a workflow or an agent. All of these, and every other value of a test file, read `config` and `fixtures`.

## Mocks

Workflows run for real unless they are mocked. A connector or a model without a mock refuses every call, which fails the test even if it expects `failed`.

- Calls add up: a test's own are tried first, then those of the suites around it, so a test gives only what differs. Within one mock, the first `Call` that matches answers.
- Leave `times` out of a `Call` that several tests share: each of them must make it then.
- A `result` or a `response` may be an expression of what was asked, and is checked against what the workflow or the connector gives.

```tess
// Tried before the suite's calls.
Mocks
  Workflow(@find-rate)
    Call
      // The test fails if this call isn't made exactly once.
      times = 1
      params
        currency = "JPY"
      result = {{ params.currency.length / 500 }}
```

A connector's mock gives a `request` and a `response`, whose keys are its own. `tessere export components --type <Connector>` shows them, as what a step's `options` take and what the step stores:

```tess
Connector(@rates)
  Call(latest)
    times = 1
    // What the step's options give, and not what is sent.
    request
      // ...
    // All that the step stores.
    response
      // ...
```

The `request` is an example too, compared as the step writes it. Give one in at least one test of each call, or the test doesn't see a wrong request. A refusal that the connector stores as a response, such as "not found", is a `response`. An `error` is for a call that fails its step:

```tess
Connector(@rates)
  Call
    error
      message = "The rates can't be reached"
      code = "ECONNREFUSED"
```
