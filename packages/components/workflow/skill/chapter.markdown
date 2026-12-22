---
description: >-
  Read it before you write or change a workflow: its steps, skipping one, ending early, choosing one of several, a step
  for each item of a list, several calls at once, calling another workflow or another system, and what the caller gets
  when a step fails.
---

# Workflows

`tessere export components --type Workflow` lists what a workflow takes, and `--type ForEachStep` and the like what a step does. The code here says what an order costs.

```tess
Workflow(quote-order)
  description = "Says what an order costs, or which of its products the shop doesn't sell."
  Params
    customer: string
    country: string
    express: boolean = false
    lines: [@line]
    Rules
      // What a schema can't say. It refuses the call, as the schema does.
      Rule(express-nearby)
        condition = {{ !params.express || params.country === "NL" }}
        error
          message = "Express is only for the Netherlands"
  Result
    outcome: "quoted" | "not-sold"
    skus?: [string]
    discount?: number
    total?: number
```

## State and result

- Steps run in order, and each stores one value, `state.<id>`: what its `resolver` gives, the response of a connector, or the result of another workflow. `undefined` is stored as `null`.
- **Nothing checks what is read of `state`.** A misspelt id, a step further down and a step inside a bundle above are all `undefined`.
- Write the ids of steps with `_`, since `state.not-sold` is a subtraction. They differ in the whole workflow, also those inside bundles.
- The result is what the `resolver` of `Result` builds, from `params` and `state`. Without one, it is the value of the last step that ran and stores one. Every workflow needs a `Result`, if only `Result: any`.
- **There is no clock and no chance.** A workflow gives the same result for the same input, so take the current time, or a new id, as a parameter.

| Where                                         | Names in scope                               |
| --------------------------------------------- | -------------------------------------------- |
| `Steps`, and the `resolver` of `Result`       | `config`, `params`, `state`                  |
| The step inside a `ForEachStep`, at any depth | The same, `item` and `index`, counted from 0 |
| The `condition` of a `Rule`                   | `config`, `params`                           |

A workflow never sees the request or the event that started it: its caller passes what it needs.

## At once, and for each item

```tess
// Asks for both at once.
BundleStep(order)
  concurrent = true
  Steps
    WorkflowStep(customer)
      workflow = @find-customer
      params
        id = {{ params.customer }}
    ForEachStep(lines)
      collection = {{ params.lines }}
      concurrency = 4
      // Without an id: its values are the for-each's, in the list's order.
      WorkflowStep
        workflow = @price-line
        params
          sku = {{ item.sku }}
          quantity = {{ item.quantity }}
  // Runs once all have ended, and gives the bundle's value.
  resolver
    member = {{ state.customer.member }}
    lines = {{ state.lines }}

// state.customer and state.lines are gone here: only state.order is left.
DataStep(not_sold)
  resolver = {{ state.order.lines.filter((line) => line.amount === undefined).map((line) => line.sku) }}
```

- The steps of a concurrent bundle can't read each other, which nothing reports. Without `concurrent`, they run in order, and each reads those above it.
- A `ForEachStep` holds one step, and runs it for one item after another unless it has a `concurrency`. Several steps for an item go in a `BundleStep` without an id, whose own steps have ids, or in a workflow.

## End early, skip and choose

```tess
HaltStep(refused)
  condition = {{ state.not_sold.length > 0 }}
  // The workflow's result, which its Result checks too.
  resolver
    outcome = "not-sold"
    skus = {{ state.not_sold }}

DataStep(goods)
  resolver = {{ state.order.lines.reduce((sum, line) => sum + line.amount, 0) }}

// Skipped for who isn't a member: state.discount is null then.
DataStep(discount)
  condition = {{ state.order.member }}
  resolver = {{ state.goods * 0.1 }}
  // ...

SwitchStep(freight)
  value = {{ params.express ? "express" : params.country }}
  Cases
    Case(express)
      equals = "express"
      DataStep
        resolver = 12
    // ...
    Case(far)
      equals = "US"
      // Several steps for a case go in a bundle too.
      BundleStep
        Steps
          DataStep(parcels)
            resolver = {{ Math.ceil(state.goods / 100) }}
        resolver = {{ state.parcels * 25 }}
  Default
    DataStep
      resolver = 15

DataStep(result)
  resolver
    outcome = "quoted"
    // undefined leaves a key out, where null would be refused.
    discount = {{ state.discount ?? undefined }}
    total = {{ state.goods - (state.discount ?? 0) + state.freight }}
```

- **A `condition` gives `true` or `false`.** Anything else, such as a list, a number or `undefined`, fails the step when it runs: write `{{ state.lines.length > 0 }}`.
- A `HaltStep` without a `condition` always ends the workflow. The caller gets its result as any other, so let a property such as `outcome` tell them apart.
- A `SwitchStep` compares with `===`, and stores the value of the step it ran under its own id, or `null` when no case matches and it has no `Default`.

## Values on a trace

```tess
Workflow(quote-order)
  // ...
  // Values for the span of each run, as tessere.telemetry.<name>. Evaluated once the steps have run.
  Telemetry
    country = {{ params.country }}
    lines = {{ params.lines.length }}
```

```tess
// Skipped for who isn't a member: state.discount is null then.
DataStep(discount)
  condition = {{ state.order.member }}
  resolver = {{ state.goods * 0.1 }}
  // On the step's span, if it ran. A step reads its own value under its id.
  Telemetry
    discount = {{ state.discount }}
```

- `Telemetry` is a block of Tessere's, with its values below it. It goes on a workflow and on each step type of this package, and gives its span `tessere.telemetry.<name>`, so that a trace is found by what the work was about. Never write a lower-case `traced`: `tessere validate` refuses it. It is evaluated only while telemetry is on and the span records, once the block's work is done, also when it failed. A step whose `condition` is false, and a run whose parameters are refused, evaluate nothing.
- A workflow's `Telemetry` reads `config`, `params` and `state`. A step's reads the same, with its own value under its id, and `item` and `index` inside a `ForEachStep`. **A step that failed has no value under its id,** so write `state.ask?.status`. A step without an id has none. Never `vars`.
- A name has no dot, and keeps one type wherever it is given: a trace view searches `tessere.telemetry.lines = 3` as a number, so convert with `Number(...)` where a value is text.
- A value that reads what a schema marks `sensitive` is recorded as `‹sensitive›`, so name what identifies the work, such as an order, never what is personal. `tessere validate` warns of one that reads such a path.
- An expression that throws records nothing, and doesn't fail the block: the workflow writes a `telemetry.failed` warning once for each name. `tessere test` runs with telemetry on, and fails a test whose run writes it.

## Other systems

A `ConnectorStep` calls a connector: `connector = @<id>`, and the request in `options`. `tessere export components --type <Connector>` shows both the request and the response, which the step stores as it is. Whether an answer such as "not found" is a response or a failure is up to the connector, so look there what to check before you read the rest. A `Result` on the step checks the response where it arrives, and needs `additionalProperties = true` in each object that has more than it declares.

## When a step fails

- **The workflow fails with it, and nothing can catch that.** No later step runs, and neither does the `resolver` of `Result`. Steps have no retry and no timeout: those of a call are settings of its connector, if it has them.
- **Whoever called it gets an error,** over HTTP a 500 without the reason, which is in the log. So "if the other system is down, return X" can't be written when that system doesn't answer at all. If the user asks for it, say so, rather than write a branch that never runs.
- A `WorkflowStep` fails when the workflow it runs does. In a for-each or a concurrent bundle, one failure fails the whole step, while calls that have started go on. For what is expected to go wrong, let the inner workflow give a value that says so, such as a line without an `amount` here.
- `Params` and its `Rules` are checked before the first step. What they refuse is the mistake of whoever calls, so let a listener check what comes from outside.
- An `AssertStep` fails the workflow when its `condition` doesn't hold, for what can only be a mistake. To end on purpose, use a `HaltStep`.
