# Proposal: more workflow steps

Status: draft, 2026-11-20, extended 2026-11-21 with conditions on every step (section 6) and results of steps (section 7). Phases 1 to 7 are implemented; the specification's requirements wait for the proposal to be accepted (section 13).

This proposal describes six changes to the workflow component, `@tessere/workflow`:

- renaming `DataStep`'s `source` to `resolver`;
- a `DelayStep`, which waits;
- calling another workflow from a script with `WorkflowStep`;
- a `BundleStep`, which groups steps, runs them one after another or all at once, and builds one value from them;
- a `condition` on every step, which runs the step only when it holds;
- a `Result` on every step that stores a value, which says what the value is, and is checked.

It covers part of the step types the [workflow SPEC](../../packages/components/workflow/SPEC.md#2-step-types) asks for: Sub-workflow (WF-005, WF-010), and Wait / Delay and Parallel (WF-011). It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 13 says what would change in the specification if the proposal is accepted.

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

## 1. Summary

A workflow today runs a flat list of steps, one after another. A workflow that needs data from two systems waits for the first before it asks the second, though neither depends on the other. It cannot pause, for example to give a slow system time to settle. And although `WorkflowStep` exists and passes validation, the documentation says scripts cannot use it, and it has a fault: a sub-workflow that rejects its parameters makes the HTTP listener answer the client with 400, as if the client's request were wrong.

The proposal adds:

- **`DelayStep`**: waits a number of milliseconds, and stores that number.
- **`WorkflowStep` for scripts**: documented and tested end to end. A sub-workflow's rejected parameters fail the calling workflow, which the listener reports as a 500.
- **`BundleStep`**: runs its nested steps one after another, or all at once with `concurrent = true`. Once all of them have finished, its `resolver` builds the bundle's value from theirs. Steps after the bundle see only that value.
- **A `condition` on every step**: the step runs only when it gives `true`, and is skipped, with `null` as its value, when it gives `false`. `HaltStep` and `LogStep` have a condition of their own today, with the same meaning; they use the shared one instead.
- **A `Result` on a step**: optional, on every step that stores a value. Like a workflow's `Result`, it is a schema, and the step's value is checked against it when the step finishes, so a value of the wrong shape fails the step that produced it. `PromptStep`'s `Output`, which says the same of a model's answer, becomes `Result`, as an `Agent`'s already is.

It also renames `DataStep`'s `source` to `resolver`, the name a workflow's `Result` and the new `BundleStep` use for the same thing.

A `SwitchStep`, which would choose one of several steps by a value, is left for a later proposal (section 12).

## 2. Renaming DataStep's source

A `DataStep` computes a value. The expression that computes it is called `source`, while a workflow's `Result` calls the same kind of expression `resolver`, and so will a `BundleStep`. One name for one idea:

```hcl
// Before
DataStep(greeting) {
  source = {{ config.greeting }}
}

// After
DataStep(greeting) {
  resolver = {{ config.greeting }}
}
```

Tessere has no users yet, so the old name is removed, not kept as an alias. A script that still uses `source` gets an error from `tessere validate` that names the attribute.

## 3. DelayStep

A `DelayStep` waits a number of milliseconds, then lets the workflow go on.

```hcl
Steps [
  ConnectorStep(submit) {
    connector = @ledger
    options = {
      method = "POST"
      path = "/entries"
      body = {{ params.entry }}
    }
  }

  // A fixed pause, in milliseconds.
  DelayStep(settle) {
    description = "Give the ledger time to settle"
    duration = 500
  }

  // A pause computed per run.
  DelayStep(backoff) {
    duration = {{ params.retryAfterSeconds * 1000 }}
  }

  ConnectorStep(confirm) {
    connector = @ledger
    options = {
      path = {{ `/entries/${state.submit.body.id}` }}
    }
  }
]
```

| Attribute     | Value                                                | Required | Expression |
| ------------- | ---------------------------------------------------- | -------- | ---------- |
| `description` | String                                               |          | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` |          | At start   |
| `duration`    | Integer from 0 to 2147483647: milliseconds           | Yes      | Per step   |

The step stores the duration under its id: here `state.settle` is `500`. A later step can read it, for example to report how long a run waited. The step stores the duration it was given, not the time it measured. A measured time would differ from run to run, while expressions inside a workflow must give the same value on every run (DSL-102), so that a durable workflow can replay them.

`tessere validate` checks a literal duration. A computed duration that is not a whole number in that range fails the step at run time, with the error code `WORKFLOW_INVALID_DELAY`. The most, about 24.8 days, is the longest Node's timers wait: a timer set for longer fires at once, which would end the delay early without a word.

The wait happens in the process. A long wait holds the run, and does not survive a restart. Long waits that do not hold resources are for durable workflows (DUR-007).

## 4. Calling another workflow

`WorkflowStep` runs another workflow of the project, and stores its result under the step's id. The keys of `params` are checked against the other workflow's `Params`, as a handler's are (DSL-063).

```hcl
Workflows [
  Workflow(lookup-address) {
    Params {
      Properties [
        Property(customerId) {
          type = "string"
          required = true
        }
      ]
    }
    Steps [
      ConnectorStep(address) {
        connector = @crm
        options = {
          path = {{ `/customers/${params.customerId}/address` }}
        }
      }
    ]
    Result {
      Properties [
        Property(country) {
          type = "string"
          required = true
        }
      ]
      resolver = {{ ({ country: state.address.body.country }) }}
    }
  }

  Workflow(quote) {
    Params {
      Properties [
        Property(customerId) {
          type = "string"
          required = true
        }
      ]
    }
    // The last step's value: price.
    Result {
      type = "number"
    }
    Steps [
      // Runs lookup-address and stores its result as state.address.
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
  }
]
```

The step type, its manifest and its checks already work. This proposal makes three changes:

- **Parameters the other workflow rejects.** Today the sub-workflow's `WorkflowParamsError` reaches the listener, which answers 400 with the sub-workflow's problems. The client's request was valid; the script passed the wrong values. The step will turn the error into its own, `WORKFLOW_STEP_INVALID_PARAMS`, which names both workflows and keeps the original as its cause. The calling workflow fails, and an HTTP listener answers 500.
- **Cycles.** A workflow that calls itself, directly or through others, is already rejected by the DSL as a reference cycle (`DSL_REFERENCE_CYCLE`). A test will make sure it stays so.
- **Documentation.** The Reference stops saying that scripts can't use `WorkflowStep`, and lists it among a workflow's steps.

The sub-workflow emits its own events, with its own id and its steps' ids in their records (EXC-005). Its run is reported to a client following the call's progress, as an agent's workflow tools are (WF-044).

## 5. BundleStep

A `BundleStep` groups steps. It runs them, waits until all of them have finished, and then calls its `resolver`, which builds the bundle's value from theirs, as a `DataStep`'s resolver does. Its `concurrent` attribute says how it runs them:

- **`false`**, the default: one after another, as a workflow runs its steps. Each nested step can read the ones before it.
- **`true`**: all at once. None of them can read the others, which are still running.

```hcl
Steps [
  // Both calls start together; the bundle waits for both, then calls
  // its resolver.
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
    // Reads the nested values as state.user and state.orders.
    resolver = {{ ({ name: state.user.body.name, orders: state.orders.body }) }}
  }

  // One after another, the default: total reads lines, and lines reads
  // profile, a step before the bundle.
  BundleStep(invoice) {
    Steps [
      DataStep(lines) {
        resolver = {{ state.profile.orders.map((o) => ({ sku: o.sku, amount: o.amount })) }}
      }
      DataStep(total) {
        resolver = {{ state.lines.reduce((sum, l) => sum + l.amount, 0) }}
      }
    ]
    resolver = {{ ({ lines: state.lines, total: state.total }) }}
  }

  // After a bundle, only its value is in the state: state.profile and
  // state.invoice, not state.user, state.orders, state.lines or state.total.
  DataStep(summary) {
    resolver = {{ `${state.profile.name}: ${state.invoice.total}` }}
  }
]
```

| Entry         | Value                                                | Required | Default | Expression |
| ------------- | ---------------------------------------------------- | -------- | ------- | ---------- |
| `description` | String                                               |          |         | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal` |          |         | At start   |
| `concurrent`  | `true` to run the steps all at once                  |          | `false` | —          |
| `Steps`       | One or more steps of any type, including bundles     | Yes      |         | —          |
| `resolver`    | Any value: the bundle's value                        | Yes      |         | Per step   |

`concurrent` is a plain value, not an expression, so a reviewer sees in the script how a bundle runs.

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

```hcl
Steps [
  DataStep(total) {
    resolver = 1
  }
  BundleStep(group) {
    Steps [
      // DSL_DUPLICATE_ID: 'total' is already used by another definition.
      DataStep(total) {
        resolver = 2
      }
    ]
    resolver = {{ state.total }}
  }
]
```

### Failures and halts

- **A nested step fails.** The bundle fails, and so does the workflow, whose `workflow.failed` event names the nested step that failed. In a concurrent bundle, the bundle fails as soon as one step fails. Steps still running go on until they end, since a workflow cannot cancel a step yet (WF-007), and their results are discarded.
- **A nested `HaltStep` ends the workflow**, as it does at the top level (WF-043): the bundle's resolver does not run, and the halt's result is the workflow's. In a sequential bundle, the steps after the halt do not run. In a concurrent bundle, all steps have started; if more than one halts, the first in the script's order gives the result, so that the result does not depend on timing.
- **A nested step that produces nothing**, such as a `LogStep`, adds nothing to the state the resolver reads.

### Events

Each nested step emits `step.started` and `step.completed` or `step.failed`, with its own id in its records, between the bundle's own `step.started` and `step.completed` (WF-041). The bundle's `step.completed` has the resolver's value as its output.

## 6. Running a step only when a condition holds

Every step takes a `condition`: an expression evaluated when the step's turn comes, with `config`, `params` and `state` in scope, as the step's other expressions have. When it gives `true`, or the step has none, the step runs. When it gives `false`, the step is skipped.

```hcl
Steps [
  ConnectorStep(customer) {
    connector = @crm
    options = {
      path = {{ `/customers/${params.customerId}` }}
    }
  }

  // Only customers with a loyalty account have points to look up.
  ConnectorStep(loyalty) {
    condition = {{ state.customer.body.loyaltyId !== null }}
    connector = @loyalty
    options = {
      path = {{ `/accounts/${state.customer.body.loyaltyId}` }}
    }
  }

  // state.loyalty is null when the step above was skipped.
  DataStep(points) {
    resolver = {{ state.loyalty?.body.points ?? 0 }}
  }
]
```

| Attribute   | Value          | Required | Expression |
| ----------- | -------------- | -------- | ---------- |
| `condition` | `true`/`false` |          | Per step   |

- **A skipped step's value is `null`.** The state has an entry for it, so a later step can test `state.loyalty === null`, or read `state.loyalty?.body.points ?? 0`. A missing entry would not survive being stored as JSON, which a durable workflow's state will be. A script cannot tell a skipped step from one that produced `null`; the step's events can (below).
- **A step that never stores a value**, such as a `LogStep`, stores nothing when it is skipped either.
- **A skipped step is not the workflow's result.** Without a resolver in its `Result`, a workflow's result is the value of the last step that produced one. A skipped step produced none, as a `LogStep` produces none.
- **`true` or `false`, nothing else.** A condition that gives any other value fails the step, with the error code `WORKFLOW_INVALID_CONDITION`. Taking any truthy value would let `condition = {{ state.order.items }}` hold for an empty list; the script writes `{{ state.order.items.length > 0 }}` instead. A condition that cannot be evaluated fails the step too.
- **A skipped bundle** runs neither its steps nor its resolver, and its value is `null`. The condition of a step inside a bundle reads what the step's other expressions read (section 5): inside a concurrent bundle, only the state from before the bundle.
- **Events.** A skipped step emits `step.skipped`, at `debug`, with the step's type, in place of `step.started` and `step.completed`. A step whose condition fails emits `step.failed`, and `workflow.failed` names it.

A condition inside a workflow's steps must give the same value on every run, as every expression there must (DSL-102), so that a durable workflow skips the same steps when it replays.

### HaltStep and LogStep

Both have a `condition` today, with the meaning the shared one has: do what the step does only when it holds. They use the shared one instead:

- **`HaltStep`** halts whenever it runs, so its condition decides whether it halts, as now. Its `condition` is no longer required: one without it always halts. When its condition gives `false`, its value is `null`, where it is `false` today.
- **`LogStep`** behaves as it does now, but its condition must give `true` or `false`, and when it does not hold, the step emits `step.skipped`.

The `if` that a `SwitchStep` would provide (section 12) is now a condition, on a single step or on a bundle of steps. An `if`/`else` takes two steps with opposite conditions, and a later step reads `state.a ?? state.b`; that is where a `SwitchStep` would still help.

## 7. Saying what a step produces

A workflow's `Result` says what the workflow returns. A step's value has a shape too, which the steps after it read as `state.<id>`, but nothing in the script says what it is. A reader works it out from the step's expression, or from the system a connector calls. A value of the wrong shape shows up later, and somewhere else: as an error in another step's expression, such as reading a property of `undefined`, or as a workflow result that doesn't match its `Result`.

A step that stores a value takes an optional `Result`: a [schema](../reference.md#schemas), as a workflow's `Result` is, without a `resolver`.

```hcl
ConnectorStep(payment) {
  connector = @payments
  options = {
    method = "POST"
    path = "/payments"
    body = {{ ({ amount: state.total }) }}
  }
  // What this workflow reads of the response. The response has other
  // keys too, such as its headers, which it does not list.
  Result {
    additionalProperties = true
    Properties [
      Property(data) {
        required = true
        additionalProperties = true
        Properties [
          Property(id) {
            type = "string"
            required = true
          }
          Property(status) {
            enum = ["pending", "settled"]
            required = true
          }
          Property(retryAfterMs) {
            type = "integer"
            default = 0
          }
        ]
      }
    ]
  }
}
```

| Entry    | Holds                                 | Required |
| -------- | ------------------------------------- | -------- |
| `Result` | A schema of the value the step stores |          |

- **Checked when the step finishes.** The step's value is checked against the schema, and what the step stores is the checked value, with the schema's defaults applied, as a workflow's result is: here, `state.payment.data.retryAfterMs` is `0` when the payment system leaves it out. A value that doesn't match fails the step with the error code `WORKFLOW_STEP_INVALID_RESULT`, which names the step and what is wrong with the value. The workflow fails as for any failing step: `workflow.failed` names the step, and an HTTP listener answers 500.
- **Where it helps most.** A value from another system is checked as it arrives, where the problem is, rather than in whichever expression reads it first. A value the script computes is described where it is computed.
- **Every step that stores a value**: `DataStep`, `ConnectorStep`, `WorkflowStep`, `BundleStep`, `DelayStep`, `AgentStep` and `PromptStep`. Not `HaltStep`, whose result is the workflow's and is checked against the workflow's `Result`, and not `LogStep`, which stores nothing.
- **Optional.** A workflow's `Result` is required, because it is what the workflow's callers get. A step's value is read only inside the workflow, near the expression that builds it, and a schema on every `DataStep` would mostly repeat that expression.
- **A schema, without a `resolver`.** A `DataStep`'s and a `BundleStep`'s `resolver` already build their value. To reshape another step's value, such as picking `data` out of a response, a `DataStep` after it does that.
- **A skipped step's `null` is not checked.** The `Result` says what the step stores when it runs. That a step with a `condition` may store `null` instead is in the script already.
- **Shapes partly known.** An object accepts only the properties it declares (SCH-006), so a `Result` for a response with keys the workflow does not read says `additionalProperties = true`, as in the example.
- **Secrets.** A value the schema marks `sensitive` is left out of the step's `step.completed` event, as it is from `workflow.completed` (WF-024). Today a step's whole value is in that event, including a token a connector returns.

### PromptStep's Output

A `PromptStep` has a schema of its value already: its `Output`, the shape of the model's answer, which the model is asked for as structured output, and which the step checks. An `Agent` calls the same block `Result`. The prompt step's `Output` becomes `Result`, so that one name means one thing for workflows, agents and steps. The step goes on asking the model for that shape, and giving a wrong answer one more turn, before the runner's check, which then passes.

## 8. How it works

### The step runner

The workflow runs each step in its own scope, with the step's id and log level, between the step's events (EXC-005, LOG-014, WF-041). That code is private to `Workflow` today. It moves to a `StepRunner`, which `Workflow` uses for its steps, and which it gives to each step's `run` as a second argument, so that a `BundleStep`, and later steps that hold steps, run theirs the same way.

The runner is a separate argument, not part of the step's context, because the context is what expressions read, and holds exactly `config`, `params` and `state` (DSL-092). Steps that hold no steps leave it out of their `run`, so the steps of other packages, such as `AgentStep` and `PromptStep`, do not change.

When a nested step fails, the runner reports the failure of each enclosing bundle too, with `step.failed`, but keeps the nested step as the one that failed, so that `workflow.failed` names it.

The runner also evaluates each step's condition, in the step's scope, before the step's `step.started` (section 6). So every step type gets a condition without code of its own, including `AgentStep` and `PromptStep`, and the steps a distribution adds. A step type declares `condition` in its manifest, as it declares `logLevel`, and gives it to the runner through `IStep.getCondition()`, as it gives its log level through `getLogLevel()`. A step type whose steps never store a value, such as `LogStep`, says so through `IStep.storesValue()`, so that the runner stores no `null` for it either.

In the same way, the runner checks a step's value against its `Result` (section 7) once the step has run, before its `step.completed`, which shows the checked value without what the schema marks `sensitive`. A step type gives the schema to the runner through `IStep.getResult()`. The runner checks with the formats of the distribution (SCH-021), which the workflow gives it. The workflow refuses a step's schema that is not valid when it is built, as it refuses its own, for steps a library user builds in code (FW-009); it finds the steps inside a bundle through `IStep.getSteps()`.

### Unique ids at any depth

A manifest declares the new check with an option of `x-tessere`, `uniqueIds: true`, on a collection: the ids of all blocks anywhere inside it must be unique. The workflow's manifest sets it on `Workflow.Steps`. The DSL reports a clash with `DSL_DUPLICATE_ID`, as it does for blocks side by side.

### Scope of expressions

A bundle's `Steps` and `resolver` are inside the workflow's `Steps`, so their expressions have `params` and `state` in scope, and must give the same value on every run, as the workflow's manifest declares (DSL-092, DSL-102). Nothing new is needed for that.

## 9. Changes to existing packages

| Package             | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/workflow` | `DataStep`'s `resolver`; `DelayStep`; `BundleStep`; `StepRunner`, and the runner as the second argument of `IStep.run`; `WorkflowStep` turns a sub-workflow's `WorkflowParamsError` into `WorkflowStepParamsError`; `uniqueIds` on `Workflow.Steps`; `condition` on every step, `step.skipped`, `IStep.getCondition()` and `IStep.storesValue()`; `HaltStep` and `LogStep` use the shared condition; `Result` on the steps that store a value, `IStep.getResult()`, `StepResultError` |
| `@tessere/agent`    | `condition` and `Result` on `AgentStep` and `PromptStep`; `PromptStep`'s `Output` becomes `Result`                                                                                                                                                                                                                                                                                                                                                                                    |
| `@tessere/manifest` | `uniqueIds` among the options of `x-tessere` (CORE-018)                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `@tessere/dsl`      | Checks `uniqueIds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@tessere/runtime`  | Tests of scripts with sub-workflows and bundles                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Examples and docs   | `source` becomes `resolver` in every `DataStep`; the Reference documents `DelayStep`, `WorkflowStep` and `BundleStep`, and stops saying that scripts can't call another workflow                                                                                                                                                                                                                                                                                                      |

The listeners do not change: a sub-workflow's rejected parameters reach them as an error that is not a `WorkflowParamsError`.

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

## 11. Phases

Each phase can be released on its own, with its tests and documentation. Phases 5, 6 and 7 depend on phase 4, and phase 8 on phase 7.

| Phase                    | Delivers                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Rename                | `DataStep`'s `resolver`, in the component, the examples, the tests and the documentation                                                          |
| 2. Delay                 | `DelayStep`                                                                                                                                       |
| 3. Sub-workflows         | `WorkflowStepParamsError`; tests of a script that calls a workflow, of rejected parameters and of cycles; documentation                           |
| 4. Steps that hold steps | `StepRunner` and the runner argument; `uniqueIds` in the manifest, the DSL and `Workflow.Steps`. No change a script author sees, but the id check |
| 5. Bundle                | `BundleStep`                                                                                                                                      |
| 6. Conditions            | `condition` on every step, run by `StepRunner`; `step.skipped`; `HaltStep` and `LogStep` use the shared condition                                 |
| 7. Step results          | `Result` on the steps that store a value, checked by `StepRunner`; `PromptStep`'s `Output` becomes `Result`                                       |
| 8. Reading state         | The DSL checks what expressions read of `state` (section 12). Not implemented yet                                                                 |

Each phase is tested as the workflow is now: the step types with stand-in steps and resolvers in `@tessere/workflow`, with fake timers for the delay and promises resolved by hand to show that a concurrent bundle's steps overlap, the id check in `@tessere/dsl`, and a script of each new kind end to end in `@tessere/runtime`.

## 12. Open questions

- **`SwitchStep`.** A step that chooses one of several steps by a value, like JavaScript's `switch`. Open: whether a case holds one step, with a bundle for several, or a list of steps, and whether it matches a value or a condition. It would use the step runner of phase 4. Conditions (section 6) cover an `if`; a `SwitchStep` would mostly serve an `if`/`else` or more cases, which give one value under one id.
- **For each.** A step that runs a step once for each item of a list, all at once or one at a time, for the requests of section 10 (WF-010).
- **A limit on concurrency.** Whether a concurrent bundle should take a limit on how many steps run at once. Its steps are written in the script, so their number is known; a limit matters more for a for-each step.
- **Cancelling.** When one step of a concurrent bundle fails, the others run on. Stopping them needs cancellation, which workflows do not have yet (WF-007).
- **Reading `state` in the DSL (phase 8).** The DSL checks what an expression reads of `params` against the workflow's `Params`, and what a responder reads of `workflow` against the called workflow's `Result` (DSL-122). It could check `state` in the same way, so that `tessere validate` reports `state.payment.data.retryAfterMS`, or a step id that doesn't exist:
  - Inside a workflow, `state` would have one property for each of its steps, by id. Ids are unique at any depth (WF-022), so each names one step.
  - Each property would have the shape of its step's `Result`. A step without one would have the shape its type gives: a `WorkflowStep` or an `AgentStep` the `Result` of what it calls, a `PromptStep` a string, a `DelayStep` an integer. A step of any other type would be read unchecked.
  - A manifest would declare the shape of a step type's value with a new option of `x-tessere` (CORE-018), which the DSL reads.
  - Open: whether the check should also say where a value can be read. After a bundle, `state` holds the bundle's value, not its steps'; a step reads only the steps before it. Checking only the shapes, as above, misses those mistakes, but reports nothing that would work.

## 13. Accepting the proposal

If the proposal is accepted:

- New requirements are added to the workflow SPEC, after WF-045: the bundle step, run one after another or all at once, what each place reads, its failures and halts; the delay step and the value it stores; and a sub-workflow's rejected parameters as a failure of the calling workflow, not a rejection of the caller's request. They get their ids then, since ids are never reused.
- WF-010 and WF-011 say which step types provide Sub-workflow, Wait / Delay and Parallel. WF-011 says that a `DelayStep` waits in the process, and long waits remain for durable workflows (DUR-007).
- WF-022 says that the DSL checks step ids at any depth. CORE-018, in the manifest SPEC, gets `uniqueIds`.
- A new requirement says that every step type takes a `condition`, which must give `true` or `false`, and that a skipped step's value is `null`, unless the step type stores none, and is not the workflow's result. WF-041 adds `step.skipped` to the events, with the step's `type` as its public field, and the [logger SPEC](../../packages/components/logger/SPEC.md)'s table of workflow events follows. WF-043 and LOG-015 say that the halt step's and the log step's conditions are the shared one.
- A new requirement says that a step that stores a value may give a `Result`, against which its value is checked when it runs, with defaults applied, a mismatch failing the step with `WORKFLOW_STEP_INVALID_RESULT`; that a skipped step's `null` is not checked; and that a step that ends the workflow, or stores nothing, takes none. WF-024 says that the workflow leaves a step's sensitive values out of `step.completed`. The rename of the prompt step's `Output` is already in AGT-030, as the earlier renames are in their requirements.
- The workflow SPEC's status section describes the new and renamed steps.
- The [Reference](../reference.md) documents `DelayStep`, `WorkflowStep`, `BundleStep`, and the `condition` and `Result` of steps, renames `DataStep`'s `source` and `PromptStep`'s `Output`, and no longer lists calling another workflow as not available. The [User Guide](../user-guide.md) and the [Tutorial](../tutorial.md) follow.
