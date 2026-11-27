# Proposal: more workflow steps

Status: draft, 2026-11-20, extended 2026-11-21 with conditions on every step (section 6) and results of steps (section 7). Phases 1 to 7 are implemented; the specification holds part of its requirements already, and the rest wait for the proposal to be accepted (section 13). It was reviewed on 2026-11-27 against the implementation and the specification as they stand, which changed the draft in these ways:

- **Section 14 is new.** It lists what the review found wrong in the implementation: four defects, which have been fixed since.
- **Section 12 holds the decisions the review asks for**, each with a recommendation, and section 10 the alternatives they weigh.
- **`AssertStep`**, added since the draft (WF-046), is the one step type without the shared `condition` and without a `Result` (sections 6 and 7).
- **The examples are in the syntax scripts have had since 2026-11-23**, without braces ([the proposal](indented-syntax.md)). They read a connector's response as `data`, which is what the HTTP connector gives, where the draft read `body`, and give each request the `method` the connector requires. Each was validated on the Standard Distribution.
- **Section 13 says what the specification holds already**, and what it still lacks.
- **Phase 8 is split in two** (section 11), so that the half that needs no shapes can come first.

This proposal describes six changes to the workflow component, `@tessere/workflow`:

- renaming `DataStep`'s `source` to `resolver`;
- a `DelayStep`, which waits;
- calling another workflow from a script with `WorkflowStep`;
- a `BundleStep`, which groups steps, runs them one after another or all at once, and builds one value from them;
- a `condition` on every step, which runs the step only when it holds;
- a `Result` on every step that stores a value, which says what the value is, and is checked.

It covers part of the step types the [workflow SPEC](../../packages/components/workflow/SPEC.md#2-step-types) asks for: Sub-workflow (WF-005, WF-010), and Wait / Delay and Parallel (WF-011). Of the last two it covers a part: a delay for a duration, not until a time, and steps run at once that are all waited for, not the first of them (section 12). It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 13 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Renaming DataStep's source](#2-renaming-datasteps-source)
3. [DelayStep](#3-delaystep)
4. [Calling another workflow](#4-calling-another-workflow)
5. [BundleStep](#5-bundlestep)
6. [Running a step only when a condition holds](#6-running-a-step-only-when-a-condition-holds)
7. [Saying what a step produces](#7-saying-what-a-step-produces)
8. [How it works](#8-how-it-works)
9. [Changes to existing packages](#9-changes-to-existing-packages)
10. [Alternatives considered](#10-alternatives-considered)
11. [Phases](#11-phases)
12. [Open questions](#12-open-questions)
13. [Accepting the proposal](#13-accepting-the-proposal)
14. [Review, 2026-11-27](#14-review-2026-11-27)

## 1. Summary

A workflow today runs a flat list of steps, one after another. A workflow that needs data from two systems waits for the first before it asks the second, though neither depends on the other. It cannot pause, for example to give a slow system time to settle. And although `WorkflowStep` exists and passes validation, the documentation says scripts cannot use it, and it has a fault: a sub-workflow that rejects its parameters makes the HTTP listener answer the client with 400, as if the client's request were wrong.

The proposal adds:

- **`DelayStep`**: waits a number of milliseconds, and stores that number.
- **`WorkflowStep` for scripts**: documented and tested end to end. A sub-workflow's rejected parameters fail the calling workflow, which the listener reports as a 500.
- **`BundleStep`**: runs its nested steps one after another, or all at once with `concurrent = true`. Once all of them have finished, its `resolver` builds the bundle's value from theirs. Steps after the bundle see only that value.
- **A `condition` on every step**: the step runs only when it gives `true`, and is skipped, with `null` as its value, when it gives `false`. `HaltStep` and `LogStep` have a condition of their own today, with the same meaning; they use the shared one instead. An `AssertStep`, added since the draft, is the exception: its `condition` is what it asserts, not whether it runs.
- **A `Result` on a step**: optional, on every step that stores a value. Like a workflow's `Result`, it is a schema, and the step's value is checked against it when the step finishes, so a value of the wrong shape fails the step that produced it. `PromptStep`'s `Output`, which says the same of a model's answer, becomes `Result`, as an `Agent`'s already is.

It also renames `DataStep`'s `source` to `resolver`, the name a workflow's `Result` and the new `BundleStep` use for the same thing.

A `SwitchStep`, which would choose one of several steps by a value, is left for a later proposal (section 12).

## 2. Renaming DataStep's source

A `DataStep` computes a value. The expression that computes it is called `source`, while a workflow's `Result` calls the same kind of expression `resolver`, and so will a `BundleStep`. One name for one idea:

```text
// Before
DataStep(greeting)
  source = {{ config.greeting }}

// After
DataStep(greeting)
  resolver = {{ config.greeting }}
```

Tessere has no users yet, so the old name is removed, not kept as an alias. A script that still uses `source` gets an error from `tessere validate` that names the attribute.

## 3. DelayStep

A `DelayStep` waits a number of milliseconds, then lets the workflow go on.

```text
Steps
  ConnectorStep(submit)
    connector = @ledger
    options
      method = "POST"
      path = "/entries"
      body = {{ params.entry }}

  // A fixed pause, in milliseconds.
  DelayStep(settle)
    description = "Give the ledger time to settle"
    duration = 500

  // A pause computed per run.
  DelayStep(backoff)
    duration = {{ params.retryAfterSeconds * 1000 }}

  ConnectorStep(confirm)
    connector = @ledger
    options
      method = "GET"
      path = {{ `/entries/${state.submit.data.id}` }}
```

| Entry         | Value                                                | Required | Expression |
| ------------- | ---------------------------------------------------- | -------- | ---------- |
| `description` | String                                               |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` |          | At start   |
| `condition`   | `true` or `false`: whether the step runs (section 6) |          | Per step   |
| `Result`      | A schema of the value the step stores (section 7)    |          | —          |
| `duration`    | Integer from 0 to 2147483647: milliseconds           | Yes      | Per step   |

The step stores the duration under its id: here `state.settle` is `500`. A later step can read it, for example to report how long a run waited. The step stores the duration it was given, not the time it measured. A measured time would differ from run to run, while expressions inside a workflow must give the same value on every run (DSL-102), so that a durable workflow can replay them.

`tessere validate` checks a literal duration. A computed duration that is not a whole number in that range fails the step at run time, with the error code `WORKFLOW_INVALID_DELAY`. The most, about 24.8 days, is the longest Node's timers wait: a timer set for longer fires at once, which would end the delay early without a word.

The wait happens in the process. A long wait holds the run, and does not survive a restart. Long waits that do not hold resources are for durable workflows (DUR-007).

Nor does a wait end when the service stops. An HTTP listener that stops waits for its requests in flight for its `drainTimeout`, 10 seconds unless its `Config` says otherwise, and then closes their connections. The run goes on: nothing cancels the step's timer, and `tessere run` ends when the process has nothing left to do. So a run that is waiting keeps the process alive until its delay is over, and then runs its remaining steps in a service whose listeners have stopped. What stopping should do to a waiting run, and whether the longest delay should be far shorter than Node's limit, is open (section 12).

## 4. Calling another workflow

`WorkflowStep` runs another workflow of the project, and stores its result under the step's id. The keys of `params` are checked against the other workflow's `Params`, as a handler's are (DSL-063).

```text
Workflow(lookup-address)
  Params
    customerId: string

  Steps
    ConnectorStep(address)
      connector = @crm
      options
        method = "GET"
        path = {{ `/customers/${params.customerId}/address` }}

  Result
    country: string
    resolver = {{ ({ country: state.address.data.country }) }}

Workflow(quote)
  Params
    customerId: string

  // The last step's value: price.
  Result: number

  Steps
    // Runs lookup-address and stores its result as state.address.
    WorkflowStep(address)
      workflow = @lookup-address
      params
        customerId = {{ params.customerId }}

    DataStep(price)
      resolver = {{ state.address.country === "NL" ? 10 : 25 }}
```

The step type, its manifest and its checks already work. This proposal makes three changes:

- **Parameters the other workflow rejects.** Today the sub-workflow's `WorkflowParamsError` reaches the listener, which answers 400 with the sub-workflow's problems. The client's request was valid; the script passed the wrong values. The step will turn the error into its own, `WORKFLOW_STEP_INVALID_PARAMS`, which names both workflows and keeps the original as its cause. The calling workflow fails, and an HTTP listener answers 500.
- **Cycles.** A workflow that calls itself, directly or through others, is already rejected by the DSL as a reference cycle (`DSL_REFERENCE_CYCLE`). A test will make sure it stays so.
- **Documentation.** The Reference stops saying that scripts can't use `WorkflowStep`, and lists it among a workflow's steps.

The sub-workflow emits its own events, with its own id and its steps' ids in their records (EXC-005). Its run is reported to a client following the call's progress, as an agent's workflow tools are (WF-044).

A `HaltStep` in the other workflow ends that workflow only. Its result is the step's value, as any other result of that workflow is, and the calling workflow goes on.

Two things follow for a step that calls, which the first implementation left undone (section 14):

- **An `AgentStep` fails in the same way.** It runs an agent as a `WorkflowStep` runs a workflow, and an agent rejects parameters as a workflow does. The agent step turns that error into `WORKFLOW_STEP_INVALID_PARAMS` too, so that the listener answers 500, not 400.
- **What the other workflow marks `sensitive`.** A workflow leaves the parts of its result that its `Result` marks `sensitive` out of its own `workflow.completed`. The calling step's `step.completed` leaves them out too, without the step repeating the schema in a `Result` of its own (section 7). The same holds for an agent's `Result` and an `AgentStep`.

## 5. BundleStep

A `BundleStep` groups steps. It runs them, waits until all of them have finished, and then calls its `resolver`, which builds the bundle's value from theirs, as a `DataStep`'s resolver does. Its `concurrent` attribute says how it runs them:

- **`false`**, the default: one after another, as a workflow runs its steps. Each nested step can read the ones before it.
- **`true`**: all at once. None of them can read the others, which are still running.

```text
Steps
  // Both calls start together; the bundle waits for both, then calls
  // its resolver.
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

    // Reads the nested values as state.user and state.orders.
    resolver = {{ ({ name: state.user.data.name, orders: state.orders.data }) }}

  // One after another, the default: total reads lines, and lines reads
  // profile, a step before the bundle.
  BundleStep(invoice)
    Steps
      DataStep(lines)
        resolver = {{ state.profile.orders.map((o) => ({ sku: o.sku, amount: o.amount })) }}

      DataStep(total)
        resolver = {{ state.lines.reduce((sum, l) => sum + l.amount, 0) }}

    resolver = {{ ({ lines: state.lines, total: state.total }) }}

  // After a bundle, only its value is in the state: state.profile and
  // state.invoice, not state.user, state.orders, state.lines or state.total.
  DataStep(summary)
    resolver = {{ `${state.profile.name}: ${state.invoice.total}` }}
```

| Entry         | Value                                                | Required | Default | Expression |
| ------------- | ---------------------------------------------------- | -------- | ------- | ---------- |
| `description` | String                                               |          |         | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` |          |         | At start   |
| `condition`   | `true` or `false`: whether the step runs (section 6) |          |         | Per step   |
| `Result`      | A schema of the value the step stores (section 7)    |          |         | —          |
| `concurrent`  | `true` to run the steps all at once                  |          | `false` | —          |
| `Steps`       | One or more steps of any type, including bundles     | Yes      |         | —          |
| `resolver`    | Any value: the bundle's value                        | Yes      |         | Per step   |

`concurrent` is a plain value, not an expression, so a reviewer sees in the script how a bundle runs.

A concurrent bundle runs steps at once, where WF-011 speaks of step lists. Two sequences of steps run at once as two bundles, each running its steps one after another, inside a concurrent one: bundles nest for that.

### What each place reads

Every step and every resolver reads `config` and `params`. What `state` holds depends on where it is read:

| Where                                | `state` holds                                                      |
| ------------------------------------ | ------------------------------------------------------------------ |
| A nested step of a bundle            | The steps before the bundle, and the nested steps before it        |
| A nested step of a concurrent bundle | The steps before the bundle                                        |
| The bundle's `resolver`              | The steps before the bundle, and every nested step                 |
| A step after the bundle              | The steps before it, with the bundle's value under the bundle's id |

So the steps inside a bundle build on what the workflow did before it, and the resolver can combine both. The nested steps are the bundle's own: steps after it see the bundle's value, not theirs. A bundle inside a bundle follows the same rules, one level down.

Outer and nested values are read through the same `state`, so their ids must not clash. Step ids must already be unique within a workflow (WF-022), but the DSL checks today only that blocks side by side have different ids. It will check every step of a workflow, at any depth:

```text
Steps
  DataStep(total)
    resolver = 1

  BundleStep(group)
    Steps
      // DSL_DUPLICATE_ID: The id 'total' is already used by another definition
      DataStep(total)
        resolver = 2

    resolver = {{ state.total }}
```

The check is stricter than `state` needs: two bundles side by side never read each other's steps, and could use the same id. But a step is named by its id alone in the records of the log, in `workflow.failed`, and in a test that runs one step of a workflow ([the proposal for testing scripts](testing.md)). So an id names one step of the workflow, wherever the step is.

The check counts steps only. The properties of a step's `Result`, which the DSL reads as blocks with ids too, are named freely (section 8).

### Failures and halts

- **A nested step fails.** The bundle fails, and so does the workflow, whose `workflow.failed` event names the nested step that failed. In a concurrent bundle, the bundle fails as soon as one step fails. Steps still running go on until they end, since a workflow cannot cancel a step yet (WF-007), and their results are discarded. So their events, and whatever they do to other systems, come after the workflow has failed and its caller has been answered. And when two steps fail, `workflow.failed` names the one that failed first, which depends on timing. Section 12 proposes to wait for all of them instead.
- **A step fails and another halts.** The bundle fails, even when the halting step finished first and comes first in the script: a failure counts before a halt.
- **A nested `HaltStep` ends the workflow**, as it does at the top level (WF-043): the bundle's resolver does not run, and the halt's result is the workflow's. In a sequential bundle, the steps after the halt do not run. In a concurrent bundle, all steps have started; if more than one halts, the first in the script's order gives the result, so that the result does not depend on timing.
- **A nested step that produces nothing**, such as a `LogStep`, adds nothing to the state the resolver reads.

### Events

Each nested step emits `step.started` and `step.completed` or `step.failed`, with its own id in its records, between the bundle's own `step.started` and `step.completed` (WF-041). The bundle's `step.completed` has the resolver's value as its output. The exception is a concurrent bundle that fails: its steps that are still running emit theirs after the bundle's `step.failed`, and after `workflow.failed` (above).

## 6. Running a step only when a condition holds

Every step takes a `condition`: an expression evaluated when the step's turn comes, with `config`, `params` and `state` in scope, as the step's other expressions have. When it gives `true`, or the step has none, the step runs. When it gives `false`, the step is skipped.

```text
Steps
  ConnectorStep(customer)
    connector = @crm
    options
      method = "GET"
      path = {{ `/customers/${params.customerId}` }}

  // Only customers with a loyalty account have points to look up.
  ConnectorStep(loyalty)
    condition = {{ state.customer.data.loyaltyId !== null }}
    connector = @loyalty
    options
      method = "GET"
      path = {{ `/accounts/${state.customer.data.loyaltyId}` }}

  // state.loyalty is null when the step above was skipped.
  DataStep(points)
    resolver = {{ state.loyalty?.data.points ?? 0 }}
```

| Attribute   | Value          | Required | Expression |
| ----------- | -------------- | -------- | ---------- |
| `condition` | `true`/`false` |          | Per step   |

- **A skipped step's value is `null`.** The state has an entry for it, so a later step can test `state.loyalty === null`, or read `state.loyalty?.data.points ?? 0`. A missing entry would not survive being stored as JSON, which a durable workflow's state will be. A script cannot tell a skipped step from one that produced `null`; the step's events can (below). A step that runs and gives `undefined` stores `null` for the same reason.
- **A step that never stores a value**, such as a `LogStep`, stores nothing when it is skipped either.
- **A skipped step is not the workflow's result.** Without a resolver in its `Result`, a workflow's result is the value of the last step that produced one. A skipped step produced none, as a `LogStep` produces none.
- **`true` or `false`, nothing else.** A condition that gives any other value fails the step, with the error code `WORKFLOW_INVALID_CONDITION`. Taking any truthy value would let `condition = {{ state.order.items }}` hold for an empty list; the script writes `{{ state.order.items.length > 0 }}` instead. A condition that cannot be evaluated fails the step too.
- **A skipped bundle** runs neither its steps nor its resolver, and its value is `null`. The condition of a step inside a bundle reads what the step's other expressions read (section 5): inside a concurrent bundle, only the state from before the bundle.
- **Events.** A skipped step emits `step.skipped`, at `debug`, with the step's type, in place of `step.started` and `step.completed`. A step whose condition fails emits `step.failed`, and `workflow.failed` names it. No `step.started` comes before it, since the condition is evaluated first: it is the one failure of a step that did not start, and its event does not say the step's type (section 12).

A condition inside a workflow's steps must give the same value on every run, as every expression there must (DSL-102), so that a durable workflow skips the same steps when it replays.

### HaltStep and LogStep

Both have a `condition` today, with the meaning the shared one has: do what the step does only when it holds. They use the shared one instead:

- **`HaltStep`** halts whenever it runs, so its condition decides whether it halts, as now. Its `condition` is no longer required: one without it always halts. When its condition gives `false`, its value is `null`, where it is `false` today. That `null` is arguable: a halt step never stores a value when it runs, so by the rule above for a `LogStep`, it would store none when it is skipped either (section 12).
- **`LogStep`** behaves as it does now, but its condition must give `true` or `false`, and when it does not hold, the step emits `step.skipped`.

The `if` that a `SwitchStep` would provide (section 12) is now a condition, on a single step or on a bundle of steps. An `if`/`else` takes two steps with opposite conditions, and a later step reads `state.a ?? state.b`; that is where a `SwitchStep` would still help.

### AssertStep

An `AssertStep` checks something the workflow relies on, and fails the workflow as an internal error when it does not hold (WF-046). It was added after this proposal was drafted, and it has a `condition` too, with another meaning: what the step asserts, not whether the step runs. The runner never sees it, so the step runs every time. And the assertion holds for any truthy value, not only for `true`.

So "every step" in this section means every step type but this one, and one attribute name now reads two ways: a `HaltStep` acts when its `condition` gives `true`, and an `AssertStep` when its `condition` gives a falsy value. An assertion to check only sometimes is written into the condition itself, as `{{ !state.customer.vip || state.customer.limit > 0 }}`, or put in a `BundleStep` that has a condition. Whether the assert step's attribute should have a name of its own, and take only `true` or `false`, is open (section 12).

## 7. Saying what a step produces

A workflow's `Result` says what the workflow returns. A step's value has a shape too, which the steps after it read as `state.<id>`, but nothing in the script says what it is. A reader works it out from the step's expression, or from the system a connector calls. A value of the wrong shape shows up later, and somewhere else: as an error in another step's expression, such as reading a property of `undefined`, or as a workflow result that doesn't match its `Result`.

A step that stores a value takes an optional `Result`: a [schema](../reference.md#schemas), as a workflow's `Result` is, without a `resolver`.

```text
ConnectorStep(payment)
  connector = @payments
  options
    method = "POST"
    path = "/payments"
    body = {{ ({ amount: state.total }) }}

  // What this workflow reads of the response. The response has other
  // keys too, such as its headers, which it does not list.
  Result
    additionalProperties = true
    data:
      additionalProperties = true
      id: string
      status: "pending" | "settled"
      retryAfterMs: integer = 0
```

| Entry    | Holds                                 | Required |
| -------- | ------------------------------------- | -------- |
| `Result` | A schema of the value the step stores |          |

- **Checked when the step finishes.** The step's value is checked against the schema, and what the step stores is the checked value, with the schema's defaults applied, as a workflow's result is: here, `state.payment.data.retryAfterMs` is `0` when the payment system leaves it out. A value that doesn't match fails the step with the error code `WORKFLOW_STEP_INVALID_RESULT`, which names the step and what is wrong with the value. The workflow fails as for any failing step: `workflow.failed` names the step, and an HTTP listener answers 500.
- **Where it helps most.** A value from another system is checked as it arrives, where the problem is, rather than in whichever expression reads it first. A value the script computes is described where it is computed.
- **Every step that stores a value**: `DataStep`, `ConnectorStep`, `WorkflowStep`, `BundleStep`, `DelayStep`, `AgentStep` and `PromptStep`. Not `HaltStep`, whose result is the workflow's and is checked against the workflow's `Result`, and not `LogStep` or `AssertStep`, which store nothing.
- **Optional.** A workflow's `Result` is required, because it is what the workflow's callers get. A step's value is read only inside the workflow, near the expression that builds it, and a schema on every `DataStep` would mostly repeat that expression.
- **A schema, without a `resolver`.** A `DataStep`'s and a `BundleStep`'s `resolver` already build their value. To reshape another step's value, such as picking `data` out of a response, a `DataStep` after it does that.
- **A skipped step's `null` is not checked.** The `Result` says what the step stores when it runs. That a step with a `condition` may store `null` instead is in the script already.
- **Shapes partly known.** An object accepts only the properties it declares (SCH-006), so a `Result` for a response with keys the workflow does not read says `additionalProperties = true`, as in the example. It says so at every level: there for the response, and again for its `data`. A level that leaves it out turns a key the other system adds later into a failed step. Whether a step's `Result` should keep what it declares and drop the rest instead is open (section 12).
- **Secrets.** A value the schema marks `sensitive` is left out of the step's `step.completed` event, as it is from `workflow.completed` (WF-024). Without a `Result`, a step's whole value is in that event, including a token a connector returns. Two of those values have a schema already, which the event follows without the step repeating it: a halt's result, which is the workflow's, and the result of a workflow or an agent that a step calls. What those schemas mark is left out as well.
- **Property names.** The properties of a `Result` are not steps, so the check of step ids leaves them alone (section 5): a property may be named as a step, as a property of another step's `Result`, and as a property at another depth of the same one.

### PromptStep's Output

A `PromptStep` has a schema of its value already: its `Output`, the shape of the model's answer, which the model is asked for as structured output, and which the step checks. An `Agent` calls the same block `Result`. The prompt step's `Output` becomes `Result`, so that one name means one thing for workflows, agents and steps. The step goes on asking the model for that shape, and giving a wrong answer one more turn, before the runner's check, which then passes. An answer that is still wrong after that turn fails the step with the prompt step's own error, which has no code, and not with `WORKFLOW_STEP_INVALID_RESULT`: the runner's check never sees it.

## 8. How it works

### The step runner

The workflow runs each step in its own scope, with the step's id and log level, between the step's events (EXC-005, LOG-014, WF-041). That code is private to `Workflow` today. It moves to a `StepRunner`, which `Workflow` uses for its steps, and which it gives to each step's `run` as a second argument, so that a `BundleStep`, and later steps that hold steps, run theirs the same way.

The runner is a separate argument, not part of the step's context, because the context is what expressions read, and holds exactly `config`, `params` and `state` (DSL-092). Steps that hold no steps leave it out of their `run`, so the steps of other packages, such as `AgentStep` and `PromptStep`, do not change.

When a nested step fails, the runner reports the failure of each enclosing bundle too, with `step.failed`, but keeps the nested step as the one that failed, so that `workflow.failed` names it.

The runner also evaluates each step's condition, in the step's scope, before the step's `step.started` (section 6). So every step type gets a condition without code of its own, including `AgentStep` and `PromptStep`, and the steps a distribution adds. A step type declares `condition` in its manifest, as it declares `logLevel`, and gives it to the runner through `IStep.getCondition()`, as it gives its log level through `getLogLevel()`. A step type whose steps never store a value, such as `LogStep`, says so through `IStep.storesValue()`, so that the runner stores no `null` for it either.

The declarations are per step type, and per package: the manifest of `@tessere/agent` repeats the workflow's definitions of `condition` and `Result` for its two step types, and a step type that a distribution adds must do the same. One that declares a `condition` but does not give it to the runner ignores it without a word (section 12).

In the same way, the runner checks a step's value against its `Result` (section 7) once the step has run, before its `step.completed`, which shows the checked value without what the schema marks `sensitive`. A step type gives the schema to the runner through `IStep.getResult()`. The runner checks with the formats of the distribution (SCH-021), which the workflow gives it. The workflow refuses a step's schema that is not valid when it is built, as it refuses its own, for steps a library user builds in code (FW-009); it finds the steps inside a bundle through `IStep.getSteps()`.

Two more schemas say what `step.completed` leaves out, though no step gives them in a `Result`. The workflow gives the runner its own `Result`, for the output of a step that halts. And a step that runs a workflow or an agent gives the runner the `Result` of what it runs, through `IStep.getCalledResult()`. The runner checks the value against neither, since the workflow and what the step ran do that themselves.

A value of `undefined` is stored as `null`: the runner replaces it before it checks the value and stores it.

### Unique ids at any depth

A manifest declares the new check with an option of `x-tessere`, `uniqueIds: true`, on a collection: the ids of the blocks it holds must be unique, together with those of the blocks of the same kind that they hold, at any depth. The workflow's manifest sets it on `Workflow.Steps`, whose blocks are steps. The DSL reports a clash with `DSL_DUPLICATE_ID`, as it does for blocks side by side.

Blocks of another kind inside a step have ids of their own, which are not steps': the properties of its `Result`, for one, which the DSL reads as blocks named by the property. So the DSL counts a block only when the collection accepts its type, wherever the block is inside it. The first implementation counted every block with an id (section 14).

### Scope of expressions

A bundle's `Steps` and `resolver` are inside the workflow's `Steps`, so their expressions have `params` and `state` in scope, and must give the same value on every run, as the workflow's manifest declares (DSL-092, DSL-102). Nothing new is needed for that.

## 9. Changes to existing packages

| Package              | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/workflow`  | `DataStep`'s `resolver`; `DelayStep`; `BundleStep`; `StepRunner`, and the runner as the second argument of `IStep.run`; `WorkflowStep` turns a sub-workflow's `WorkflowParamsError` into `WorkflowStepParamsError`; `uniqueIds` on `Workflow.Steps`; `condition` on every step but `AssertStep`, whose own is its assertion (WF-046), with `step.skipped`, `IStep.getCondition()` and `IStep.storesValue()`; `HaltStep` and `LogStep` use the shared condition; `Result` on the steps that store a value, `IStep.getResult()`, `StepResultError`; `IStep.getCalledResult()`, and `null` for a value of `undefined` (section 14) |
| `@tessere/agent`     | `condition` and `Result` on `AgentStep` and `PromptStep`; `PromptStep`'s `Output` becomes `Result`; `AgentStep` turns its agent's `WorkflowParamsError` into `WorkflowStepParamsError`, and gives the runner its agent's `Result` (section 14)                                                                                                                                                                                                                                                                                                                                                                                  |
| `@tessere/manifest`  | `uniqueIds` among the options of `x-tessere` (CORE-018)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `@tessere/dsl`       | Checks `uniqueIds`, for the blocks the collection accepts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `@tessere/framework` | Tests of scripts with each new step, with conditions and with a step's `Result`, end to end, in `Runtime.test.ts`, on the framework's own distribution. The draft named `@tessere/runtime`, whose tests cover only what the distribution adds. NFR-019, added since, puts tests of what components do end to end in `packages/qa`, where the tests of section 14's fixes are                                                                                                                                                                                                                                                    |
| Examples and docs    | `source` becomes `resolver` in every `DataStep`; the Reference documents `DelayStep`, `WorkflowStep` and `BundleStep`, and stops saying that scripts can't call another workflow                                                                                                                                                                                                                                                                                                                                                                                                                                                |

The listeners do not change: a sub-workflow's rejected parameters reach them as an error that is not a `WorkflowParamsError`, and so do an agent's, from an `AgentStep`.

## 10. Alternatives considered

- **Several requests in one `ConnectorStep`.** A connector step could send many requests at once, from a list. That serves only connectors, while a concurrent bundle runs any steps at once: connectors, sub-workflows, agents. A request per item of a list known only when the workflow runs is a different need, which a for-each step would serve for any step type (section 12).
- **`mode = "sequential"` or `"concurrent"` instead of `concurrent = true`.** A mode names both ways of running, and leaves room for a third, such as running until the first step finishes (WF-011). But such a bundle would differ in more than how it runs, since its resolver would read only one step, so it would be a step type of its own. A boolean states the one thing that differs, and its default needs no explanation.
- **A resolver that reads only the nested steps.** It could not combine their values with earlier ones, and a nested step could not build on them either. The workflow's state up to the bundle is already settled, so reading it is safe whether the bundle is concurrent or not.
- **Keeping the nested steps' values in the state after the bundle.** Later steps could then depend on the inside of a bundle, and the bundle could not change without breaking them. Its resolver says what it gives.
- **A bundle without a resolver, whose value is its nested values by id.** Convenient, but a script would then depend on the inside of the bundle again, which the previous point avoids. Writing `resolver = {{ ({ user: state.user, orders: state.orders }) }}` makes the choice visible.
- **Rejecting a `HaltStep` inside a concurrent bundle.** Clearer, but the DSL would have to look for halts at every depth, such as in a sequential bundle inside a concurrent one, and an author could not stop a workflow on a condition one of the concurrent steps checks. Taking the first halt in the script's order gives a result that does not depend on timing, without the rule.
- **A delay that stores nothing, as a `LogStep` does.** Storing the duration costs nothing, and lets a later step read it.
- **A skipped step that stores nothing.** `state.loyalty` would then be `undefined`, which JSON cannot hold, so a durable workflow's stored state would lose the difference between a skipped step and one that has not run yet. `null` is a value like any other.
- **A skipped step as the workflow's result.** A workflow whose last step is skipped would return `null`, though an earlier step produced the value the author meant. The `Result`'s schema would catch the `null`, but only when the step is skipped, which may be rare. Treating a skipped step as a `LogStep` is treated keeps one rule: the result is the value of the last step that produced one.
- **Any truthy value as a condition, as JavaScript's `if` takes.** Convenient, but an empty list or `0` holds or does not in ways that are easy to miss, and a condition that gives an object by mistake would always hold. Requiring `true` or `false` costs a comparison in the script.
- **A condition implemented by each step type.** `HaltStep` and `LogStep` do so today. Every step type would repeat the same code, and a step type that forgot would ignore a condition its manifest declares. The runner does it once.
- **`step.started`, then `step.skipped`.** Every step would then have a `step.started`, but a skipped step did not start. Emitting only `step.skipped` says what happened in one event.
- **`when` or `if` as the attribute's name.** `HaltStep` and `LogStep` call it `condition` already, as do a `Rule` and a responder.
- **A `Result` required on every step, as on a workflow.** A workflow's callers see only its result; a step's value is read next to the expression that builds it, inside the same workflow. Most `DataStep`s would repeat that expression as a schema.
- **A `resolver` in a step's `Result`, as in a workflow's.** For a `DataStep` or a `BundleStep`, it would be a second place to build the same value. For a `ConnectorStep`, it would reshape the response, which needs a name for the response that expressions do not have today (DSL-092); a `DataStep` after the connector step does the same with names that exist.
- **Checking a skipped step's `null`.** Every step with a `condition` and a `Result` would then need `nullable = true`. The condition already says that the value may be `null`.
- **Keeping `PromptStep`'s `Output`.** It means what an `Agent`'s `Result` means. With a `Result` on every step, a prompt step would have both, for the same thing.
- **Describing a step's value in its `description`.** It tells a reader, but nothing checks it, and it can go out of date without anyone noticing.

### Raised by the review

The draft did not weigh these. Each belongs to a decision that section 12 asks for.

- **Waiting for every step of a concurrent bundle before it fails.** The draft fails the bundle at once, so that a caller hears of a failure as soon as it happens. But the other steps cannot be cancelled (WF-007), so they run on after the workflow has ended, with the consequences section 5 describes. Waiting for all of them costs only time: the failure is reported when the slowest step ends. It is then the first failure in the script's order, as a halt is.
- **A step's `Result` that keeps only what it declares.** An object refuses a key it does not declare (SCH-006), which suits a value the script builds. A value from another system has keys the workflow never reads, and gains more without notice. A `Result` that dropped them, rather than refusing them or letting them through with `additionalProperties = true`, would say what the workflow reads, and nothing else would reach the state, the events or a durable workflow's snapshots. It would differ from a workflow's `Result`, which refuses them.
- **A bundle's `resolver` left out, for the value of its last step.** A workflow's `Result` without a resolver gives the value of the last step that produced one (WF-042), and a bundle could do the same. A bundle that only puts one condition on several steps would then need no `resolver = null`. For a concurrent bundle, the last step in the script's order is an odd choice, so this may suit only a bundle that runs its steps one after another.
- **A name of its own for the assert step's `condition`**, such as `assert`. The attribute would then mean one thing on every step type, which is what this proposal argues for `resolver` and `Result`. It would change WF-046, which is accepted, and the scripts that use it.

## 11. Phases

Each phase can be released on its own, with its tests and documentation. Phases 5, 6 and 7 depend on phase 4. Phase 8a depends on phase 5, and phase 8b on phases 7 and 8a. The defects of section 14 were fixed before either.

| Phase                          | Delivers                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Rename                      | `DataStep`'s `resolver`, in the component, the examples, the tests and the documentation                                                          |
| 2. Delay                       | `DelayStep`                                                                                                                                       |
| 3. Sub-workflows               | `WorkflowStepParamsError`; tests of a script that calls a workflow, of rejected parameters and of cycles; documentation                           |
| 4. Steps that hold steps       | `StepRunner` and the runner argument; `uniqueIds` in the manifest, the DSL and `Workflow.Steps`. No change a script author sees, but the id check |
| 5. Bundle                      | `BundleStep`                                                                                                                                      |
| 6. Conditions                  | `condition` on every step, run by `StepRunner`; `step.skipped`; `HaltStep` and `LogStep` use the shared condition                                 |
| 7. Step results                | `Result` on the steps that store a value, checked by `StepRunner`; `PromptStep`'s `Output` becomes `Result`                                       |
| 8a. Reading state: which steps | The DSL checks that `state.<id>` names a step the expression can read where it is written (section 12). Not implemented yet                       |
| 8b. Reading state: shapes      | The DSL checks what an expression reads of a step's value against the value's shape (section 12). Not implemented yet                             |

Each phase is tested as the workflow is now: the step types with stand-in steps and resolvers in `@tessere/workflow`, with fake timers for the delay and promises resolved by hand to show that a concurrent bundle's steps overlap, the id check in `@tessere/dsl`, and a script of each new kind end to end in `@tessere/framework`, in `Runtime.test.ts`. New tests of that kind go to `packages/qa` (NFR-019).

## 12. Open questions

- **`SwitchStep`.** A step that chooses one of several steps by a value, like JavaScript's `switch`. Open: whether a case holds one step, with a bundle for several, or a list of steps, and whether it matches a value or a condition. It would use the step runner of phase 4. Conditions (section 6) cover an `if`; a `SwitchStep` would mostly serve an `if`/`else` or more cases, which give one value under one id.
- **For each.** A step that runs a step once for each item of a list, all at once or one at a time, for the requests of section 10 (WF-010).
- **A limit on concurrency.** Whether a concurrent bundle should take a limit on how many steps run at once. Its steps are written in the script, so their number is known; a limit matters more for a for-each step.
- **Cancelling.** When one step of a concurrent bundle fails, the others run on. Stopping them needs cancellation, which workflows do not have yet (WF-007). Nor does a workflow have a timeout, for itself (WF-006) or for a step (WF-033): a connector's own timeout is the only limit on a step, so a step that never ends holds its bundle, and the workflow, for good.
- **Reading `state` in the DSL (phase 8).** The DSL checks what an expression reads of `params` against the workflow's `Params`, and what a responder reads of `workflow` against the called workflow's `Result` (DSL-122). It could check `state` in the same way, in two parts:
  - **Which steps (phase 8a).** Where an expression is written, `state` has one property for each step it can read there, by id, as the table of section 5 says: the steps before it, and for a bundle's resolver, the bundle's own. Ids are unique at any depth (WF-022), so each names one step. `tessere validate` would then report a step id that does not exist, a step that comes later, a step of a concurrent bundle that another one reads, and a nested step read after its bundle. Today each of these reads `undefined` when the workflow runs, and nothing says why. The draft left open whether to check this at all, since checking shapes alone reports nothing that would work. The review recommends it, and first: it needs no shapes, and these are the mistakes a bundle invites.
  - **Shapes (phase 8b).** Each property has the shape of its step's `Result`. A step without one has the shape its type gives: a `WorkflowStep` or an `AgentStep` the `Result` of what it calls, a `ConnectorStep` the `response` its connector's type declares, a `PromptStep` a string, a `DelayStep` an integer. A step of any other type is read unchecked, and a step with a `condition` may be `null`. `tessere validate` would then report `state.payment.data.retryAfterMS`. It would also have reported this draft's own examples, which read `body` of an HTTP connector's response, where the response has `data`.
  - A manifest would declare the shape of a step type's value with a new option of `x-tessere` (CORE-018), which the DSL reads.

### Decisions the review asks for

The review of 2026-11-27 found these in the draft, or in how it was implemented. Each has a recommendation; none is decided.

- **How a concurrent bundle fails.** Today it fails at once, and its other steps run on (section 5). Recommended: wait until every step has ended, then fail with the first failure in the script's order, and let a failure count before a halt, as it does now. The steps' events then stay inside the bundle's own, nothing runs after the workflow has ended, and the step that `workflow.failed` names does not depend on timing. Failing at once can come back when a workflow can cancel its steps (WF-007).
- **A service that stops while a delay waits** (section 3). Recommended: stopping ends the wait, and the run fails with an error code of its own, so that the process can end, and no step runs in a service that has stopped. That needs a way for the runner to tell a step to stop, which cancelling needs too (WF-007). Also open: a limit far below 24.8 days for a wait in the process, which a distribution could raise.
- **A skipped `HaltStep`'s `null`** (section 6). Recommended: a halt step stores nothing when it is skipped, as a `LogStep` does, since it never stores a value when it runs. The state then has no entry for a guard.
- **A condition that fails.** Its `step.failed` has no `step.started` before it, and does not say the step's type (section 6). Recommended: keep the order, since the step did not start, say so in WF-041, and add the step's `type` to the public fields of `step.failed`, so that a client following a run can show the failure without having seen a start.
- **The assert step's `condition`** (section 6). Recommended: give it a name of its own, and have it take only `true` or `false`, for the reasons section 10 gives against truthy conditions. At the least, WF-046 and the new requirement for conditions name each other.
- **A `Result` for a value from another system** (section 7): whether it keeps what it declares and drops the rest (section 10). Recommended: decide before the proposal is accepted, since it changes what a `Result` on a `ConnectorStep` means.
- **A bundle without a `resolver`** (section 10). Recommended: allow it for a bundle that runs its steps one after another, with the value of its last step, as for a workflow.
- **Durable bundles.** The proposal gives durability as the reason for several choices: a delay stores the duration it was given, a skipped step stores `null`, and a condition gives the same value on every run. It does not say how a bundle is stored and resumed. DUR-002 stores the state "after each step completes, before the next step starts", which does not say when that is for steps that run at once. And the values of a bundle's steps are the bundle's own, so either a snapshot holds them too (WF-023), or a bundle that was interrupted runs all of its steps again, also those that had ended. DUR-004 allows the second, and the documentation would then have to say so. Unique ids at any depth make the first possible: a snapshot can hold every step's value by its id.
- **What the proposal does not cover.** Of WF-011: a bundle that ends with the first of its steps to finish, which section 10 says would be a step type of its own, and a delay until a time, which would have to record the time it read (DUR-005). Of WF-010: Condition / Branch, of which a `condition` gives the `if`, and a `SwitchStep` would give the rest.
- **Declaring once what every step takes.** `condition`, `Result` and `logLevel` are declared by each step type, in each package (section 8). Recommended: a manifest declares them once for the kind `step`, and the framework gives them to the runner without the step type's constructor, so that a step type cannot forget one. Short of that, a test that every step type of a distribution must pass.
- **Steps that never run.** A `HaltStep` without a condition always halts, so the steps after it in its list never run. `tessere validate` could warn about them with `DSL_NO_EFFECT`, as it warns about a responder that one above it always takes first (DSL-127).

## 13. Accepting the proposal

The implementation went ahead of the specification, and part of what the draft listed here is in it already.

The specification already holds:

- WF-011 names `BundleStep` with `concurrent = true` for its Parallel, and `DelayStep` for its Wait / Delay, which waits in the process and stores its duration.
- CORE-018, in the manifest SPEC, has `uniqueIds`, and DSL-061 says that ids are unique at any depth inside a collection that sets it. Both say which blocks count: those of the types the collection accepts (section 14).
- AGT-030 calls the prompt step's schema `Result`.
- The workflow SPEC's status section describes the new and renamed steps, conditions and step results.
- The [Reference](../reference.md) and the [User Guide](../user-guide.md) document them, and the halt and log steps of the [Tutorial](../tutorial.md) use the shared condition.

If the proposal is accepted, the specification still gets:

- New requirements in the workflow SPEC, after WF-046, the last id in use: the bundle step, run one after another or all at once, what each place reads, its failures and halts; the value a delay step stores; and a sub-workflow's or an agent's rejected parameters as a failure of the calling workflow, not a rejection of the caller's request. They get their ids then, since ids are never reused.
- WF-010 says which step type provides Sub-workflow.
- WF-022 says that step ids are unique at any depth, as DSL-061 does.
- A new requirement says that every step type but the assert step takes a `condition`, which must give `true` or `false`, and that a skipped step's value is `null`, unless the step type stores none, and is not the workflow's result. WF-046 names it, for the condition that is not one. WF-041 adds `step.skipped` to the events, with the step's `type` as its public field, and the [logger SPEC](../../packages/components/logger/SPEC.md)'s table of workflow events follows. WF-043 and LOG-015 say that the halt step's and the log step's conditions are the shared one.
- A new requirement says that a step that stores a value may give a `Result`, against which its value is checked when it runs, with defaults applied, a mismatch failing the step with `WORKFLOW_STEP_INVALID_RESULT`; that a skipped step's `null` is not checked; and that a step that ends the workflow, or stores nothing, takes none. WF-024 says that the workflow leaves a step's sensitive values out of `step.completed`: those its own `Result` marks, those of a halt's result, and those of the result of a workflow or an agent that it calls.
- WF-020 and WF-021 are reworded. WF-020 says that each step's output is addressable by the step's id, which the steps of a bundle are not, after the bundle. WF-021 says that a step in a sub-workflow reads the state of the enclosing workflow, through a `RootStateResolver`. A sub-workflow reads only its parameters, the steps of a bundle read the enclosing state as their own, and no such resolver exists.
- The decisions of section 12, as they are taken, become part of these requirements.

The defects of section 14 are fixed, so the requirements can describe what the implementation does.

## 14. Review, 2026-11-27

The proposal was reviewed against the workflow SPEC and the code of phases 1 to 7. What could be run was run: scripts validated from memory on the Standard Distribution, and workflows built in code from steps of the review's own, with the packages as built. The rest was read. Each finding says which. The review itself changed no code. The four defects were fixed after it, each with tests in its package, and all four with a script end to end in `packages/qa`.

### Defects, fixed since

Each of these went against what this proposal says, so each was a fault of the implementation, not a decision to take. Each is described as the review found it, with how it was fixed.

1. **The id check counted the properties of a step's `Result`.** Ran. The DSL reads `name: type` in a schema as a block named by the property, and the `uniqueIds` check of `Workflow.Steps` counted every block with an id below it. So two steps could not describe values that share a property name:

   ```text
   Steps
     DataStep(a)
       resolver = {{ ({ id: "1" }) }}

       Result
         id: string

     DataStep(b)
       resolver = {{ ({ id: "2" }) }}

       // Was refused: DSL_DUPLICATE_ID, The id 'id' is already used by another definition
       Result
         id: string
   ```

   A property named as a step of the workflow was refused too, such as `amount: number` beside `DataStep(amount)`, and so was `id` beside `data.id` in one `Result`. Two steps that describe two responses could hardly avoid it. Fixed: `uniqueIds` counts a block only when the collection accepts its type, at any depth, and CORE-018 and DSL-061 say so (section 8). The script above is valid.

2. **`step.completed` showed what a `Result` marks `sensitive`.** Ran. In two cases the schema is known, and the event did not follow it:
   - A halt step's `step.completed` had the halt's result as its `output`, and so had that of each bundle around it. That result is the workflow's, and `workflow.completed` leaves its sensitive parts out. With a `token` marked `sensitive`, `workflow.completed` had `{}`, and the halt step's event had the token.
   - A `WorkflowStep` without a `Result` of its own had the whole result of the workflow it called as its `output`, though that workflow's `Result` marks parts of it `sensitive`. An `AgentStep` gave its value to the runner in the same way, which was read, not run.

   Fixed: the runner leaves out of a halt's `output` what the workflow's `Result` marks, and out of the `output` of a step that calls a workflow or an agent what the `Result` of what it calls marks, besides what the step's own marks (section 8).

3. **An `AgentStep` passed on its agent's rejected parameters.** Read. `AgentStep.run` did not catch the `WorkflowParamsError` that `Agent.run` throws, so an HTTP listener answered the client with 400 and the agent's problems: the fault that section 4 fixes for a `WorkflowStep`. Fixed: both step types fail with `WORKFLOW_STEP_INVALID_PARAMS`, whose message says which of the two the step ran, and an HTTP listener answers 500.

4. **A step that gave `undefined` stored an empty object.** Ran. `State.getValue()` takes `undefined` to mean that a state has no value of its own, and builds one from its child states, of which a step's state has none. So after a `DataStep(a)` whose resolver gave `undefined`, `state.a` was `{}`, which is neither `null` nor falsy. This was older than the proposal, but it went against the reason section 6 gives for a skipped step's `null`: the state holds only what JSON can hold, so that a later step can test for it. Fixed: the runner stores `null` for `undefined`, which is then also what the step's `Result` checks, and what the workflow returns when that step gives its result.

Two more were run, and are decisions rather than defects, so they are as they were (section 12): the steps of a concurrent bundle that go on after it has failed, and a delay that keeps the process alive after the service has stopped.

### Smaller findings

- **Error messages that quote a value.** The messages of `WORKFLOW_INVALID_CONDITION` and `WORKFLOW_INVALID_DELAY` quote the value they refuse when it is a string, and they reach the log. A schema's problems never show the value (SCH-030). These could name its type instead.
- **`packages/components/workflow/src/Step/SwitchStep.ts`** holds one comment, for a step this proposal leaves for later (section 12). It can go until that proposal is written.
- **The [Reference](../reference.md)'s example of conditions on steps** reads `state.customer.body`, as this draft did. An HTTP connector's response has `data`.
