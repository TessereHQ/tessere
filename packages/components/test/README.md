# @tessere/test

Tests of Tessere scripts: the types you write test files in, the mocks that stand in for the systems a script calls, and the report that `tessere test` prints.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing test files and running `tessere test`.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

## Usage

A test file lives beside the script it tests, named `<name>.test.tess`, such as `index.test.tess` beside `index.tess`. Its root block is `TestSuite`, which holds `Test` blocks, and suites of its own, `TestSuite(my-suite)`, as Jest's `describe` nests tests:

```text
TestSuite
  description = "Shipping costs"

  // The environment the script's Config reads, in place of the machine's.
  env
    API_URL = "http://rates.test"

  // Mocks for every test in the file.
  Mocks
    Connector(@rates)
      Call
        request
          method = "GET"
          path = "/rates/nl"
        response
          status = 200
          data
            base = 4.5
            perKg = 1

  Test(two-kilos)
    description = "The base rate and 1 euro a kilogram"

    Workflow(@shipping-cost)
      params
        weight = 2

    Expect
      result
        cost = 6.5
```

Run every test file of the project, in the current directory, or those of a directory, or one test file:

```bash
tessere test --path .
tessere test --path src/workflow
```

A test file tests the file of its name: `index.test.tess` tests `index.tess`. For a script of many files, a test file can sit beside each of them, such as `quote.test.tess` beside `workflow/quote.tess`, and is checked against the main file that imports it, in its directory or the nearest one above with a main file.

A test file is checked as part of the script: `@shipping-cost` must be a workflow of the script, and its `params` must be the workflow's `Params`. A test never reaches a real system: every connector and model that no mock replaces refuses every call.

A suite's `env` and `Mocks` hold for every test in it, on top of those of the suites around it. Mocks add up: for the same connector, a test's calls are tried first, then those of each suite around it, and the file's last, so each level gives only what differs. `replace = true` makes a mock replace those around it, and a model's mock always does.

`fixtures` give values by name, which a test reads as `fixtures.<name>` in its mocks, its call and its expectations, so that a value a mock gives and the test expects back is written once. A test, a suite and the file can each give them, and a level's replace those around it with the same names. A fixture is a literal, or a file, such as `%json("fixtures/rates.json")%`.

## What a test calls

| Call                                 | What it runs                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `Workflow(@id)` with `params`        | The workflow, with every step                                                         |
| `Workflow(@id)` with `step`, `state` | One step, given the values the steps before it would have stored                      |
| `Agent(@id)` with `params`           | The agent                                                                             |
| `Listener(@id)` with `event`         | One event, through the listener's session mapping, handlers and responders, unstarted |

## Mocks

| Mock             | Holds                                                   | What each answers                                                           |
| ---------------- | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `Connector(@id)` | `Call` blocks, `tools` for a tool server, and `replace` | A `request` example, a `condition`, and a `response` or an `error`, `times` |
| `Workflow(@id)`  | `Call` blocks, and `replace`                            | A `params` example, a `condition`, and a `result` or an `error`, `times`    |
| `Agent(@id)`     | `Call` blocks                                           | As a workflow's                                                             |
| `Model(@id)`     | `Reply` blocks, in order                                | A `text`, an `answer`, `calls` of tools, a `stop`, a `usage`, a `condition` |

## Expectations

`Expect` gives the `outcome`, `completed` if not given, and examples of the `result`, a step's `value`, the `state`, a listener's `reply` and the `error`: an object checks only the keys it gives. A `Check` compares one value with matchers, as Jest's `expect` does: `equals`, `like`, `oneOf`, `greaterThan`, `lessThan`, `closeTo`, `length`, `contains`, `matches`, `startsWith`, `endsWith`, `type`, `defined` and `not`. `that` is an expression that must give true.

[Testing Tessere scripts](../../../docs/testing.md) explains each in full.

## License

[Apache-2.0](LICENSE)
