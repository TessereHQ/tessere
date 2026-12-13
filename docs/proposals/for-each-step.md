# Proposal: ForEachStep

Status: accepted and implemented, 2026-12-08, in all four phases ([#275](https://github.com/TessereHQ/tessere/issues/275)). The specification now holds its requirements: WF-050, the for-each step, with WF-010, WF-041 and WF-048, amended, in the [workflow SPEC](../../packages/components/workflow/SPEC.md), whose sections on debugging and telemetry give a run's frame, its points and its span; EXC-005, amended, in the [top-level SPEC](../../SPEC.md), and `workflow.index` in the [logger SPEC](../../packages/components/logger/SPEC.md); TEST-007, amended, in the [test SPEC](../../packages/components/test/SPEC.md); [OQ-71](../../SPEC.md#oq-71-frames-of-for-each-and-branch), resolved; and the open questions of section 15 as [OQ-75](../../SPEC.md#oq-75-a-limit-for-a-target-system) to [OQ-78](../../SPEC.md#oq-78-the-index-in-a-streams-events). Where the implementation differs from this text, the specification is authoritative.

The step was accepted and first released as `CollectionStep`. It was renamed `ForEachStep` on 2026-12-13, and this text with it; section 13 says why.

This proposal adds a `ForEachStep` to the workflow component, `@tessere/workflow`. A for-each step evaluates a list, runs its one step once for each item of it, one at a time or several at once up to a limit, and stores the list of the values its runs gave under its own id.

It covers For each, one of the step types WF-010 asks for, which [the workflow-steps proposal](workflow-steps.md) left for a later one (its section 12), with the limit on concurrency that section asks about. It answers [OQ-71](../../SPEC.md#oq-71-frames-of-for-each-and-branch) for For each. It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Section 16 says what changed in the specification when the proposal was accepted.

## Contents

1. [Summary](#1-summary)
2. [Writing a for-each step](#2-writing-a-for-each-step)
3. [Running each item](#3-running-each-item)
4. [What the step stores](#4-what-the-step-stores)
5. [Items and `Item`](#5-items-and-item)
6. [Failures and halts](#6-failures-and-halts)
7. [Each type of step in a for-each](#7-each-type-of-step-in-a-for-each)
8. [Events, logs and telemetry](#8-events-logs-and-telemetry)
9. [Debugging](#9-debugging)
10. [Testing a step of a for-each](#10-testing-a-step-of-a-for-each)
11. [How it works](#11-how-it-works)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

A workflow runs a fixed list of steps, which the script writes. It can't call a connector once for each of a list of ids that it only learns when it runs, such as the users of a request, the lines of an order, or the files a previous step listed. A concurrent `BundleStep` runs several steps at once, but each of them is written in the script, so their number is fixed too.

A `ForEachStep` runs one step for each item of a list that an expression gives:

```text
ForEachStep(users)
  collection = {{ params.userIds }}
  concurrency = 8
  ConnectorStep
    connector = @api
    options
      method = "GET"
      path = {{ `/users/${item}` }}

DataStep(names)
  resolver = {{ state.users.map((user) => user.data.name) }}
```

- **One step, of any type.** The step is written directly in the for-each, without an id, as a switch's case holds its step. Several steps for each item go in a `BundleStep`.
- **`item` and `index`.** Each run reads the item and its position in the list, from 0, besides `config`, `params` and `state`. Only the step inside the for-each reads them.
- **A list of values.** The for-each stores the values of its runs, in the order of the list, whichever ended first. The steps after it read `state.users`.
- **A limit, not batches.** `concurrency` says how many runs may be in flight at once, 1 by default. Each time a run ends, the next item starts, so that a slow run holds only its own place.
- **An optional `Item` schema** checks every item before any of them runs, masks what it marks `sensitive`, and tells `tessere validate` what `item` holds.

## 2. Writing a for-each step

| Entry         | Value                                                                      | Required | Default        | Expression        |
| ------------- | -------------------------------------------------------------------------- | -------- | -------------- | ----------------- |
| `description` | String                                                                     |          |                | —                 |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                       |          |                | At start          |
| `condition`   | `true` or `false`: whether the step runs                                   |          | Always runs    | Per step          |
| `Result`      | A schema of the list the step stores, which the list is checked against    |          |                | —                 |
| `collection`  | A list: the items to run the step for                                      | Yes      |                | Per step          |
| `concurrency` | A whole number of at least 1: how many runs may be in flight at once       |          | 1, one at once | At start (config) |
| `Item`        | A schema of each item, which every item is checked against before any runs |          |                | —                 |
| A step        | Exactly one step of any type, written directly in the for-each, no id      | Yes      |                | —                 |

- **`collection`** is evaluated once per run of the for-each step, with `config`, `params` and `state` in scope, after its `condition` holds. It may be written as a literal list too, whose items may be expressions, but most lists come from the parameters or from the steps before.
- **`concurrency`** is fixed when the service starts: a literal, or an expression that reads `config`, so that an environment can set the limit its systems take.
- **The step** is written directly below the for-each, as a case's step is (DSL-126), since there is only ever one. Its id is refused (`x-tessere.noId`), since its values are the for-each's.

The items are data, and the step builds what it needs from them. A list of whole requests, such as `- method = "GET"` and `path = "/foo"` for each item, with `options = {{ item }}`, would leave the DSL nothing to check: written in the step, `options` is checked against the connector's request (DSL-132), and only what varies comes from `item`.

## 3. Running each item

- **What a run reads.** The step reads what a step in the for-each's place would read, `config`, `params` and the state of the steps before the for-each, and two names of its own: `item`, the item, and `index`, its position in the list, from 0. They are in scope only inside the step (DSL-092), so neither the for-each's own `condition` nor the steps after it read them, and `tessere validate` reports either read there.
- **Runs don't read each other.** Every run reads the state as it was before the for-each, never the values of other runs, so that one at a time and several at once give the same values. A run that needs the value of the one before it is a sign that the list is a loop with state, which the for-each doesn't give (section 13).
- **The order of the list.** With `concurrency = 1`, the items run one after another, in the order of the list. With more, the first `concurrency` items start together, and each time a run ends, the next item in the list starts. Items always start in the order of the list.
- **One run of the step.** The limit holds for one run of the for-each step: nested for-each steps, the for-each steps of a workflow it runs, and other executions of the same workflow, such as other requests to the service, each have their own. A limit on a target system as a whole would be its connector's (section 15).
- **Nested for-each steps.** In a for-each inside another, the inner `item` and `index` hide the outer ones. The inner `collection` reads the outer `item`, and can carry it along: `{{ item.lines.map((line) => ({ order: item, line })) }}`.
- **An empty list** runs nothing, and the step stores `[]`.
- **What the step stores** is the value the steps after it read; the values of a bundle in the for-each are the bundle's own, as anywhere.

## 4. What the step stores

| What ran                                                              | The for-each stores                                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A step that stores a value                                            | The list of its values, in the order of the list, each checked by its `Result` |
| A run whose step's own `condition` gives `false`                      | `null` in that place, so that the places of the list and of the values match   |
| An empty list                                                         | `[]`                                                                           |
| A step that never stores a value, such as a `LogStep` or `AssertStep` | Nothing: the state and the workflow's result are as they were                  |
| A run that halts                                                      | Nothing: the workflow ends (section 6)                                         |
| Nothing: the for-each's own `condition` gave `false`                  | `null`, as every skipped step, unless its step never stores a value            |

- **The for-each's `Result`** checks the list, and the step's `Result` each of its values: `Result: [integer]` on the for-each, `Result: integer` on its step.
- **A step that never stores a value** makes a for-each that never stores one either (`IStep.storesValue()`). Logging each item, or checking each item with an `AssertStep`, leaves the state as it was. A list of `null`s would only stand in the way of the step's value, which a switch has to store (OQ-73), and the for-each doesn't.
- **The for-each as the workflow's result.** A workflow without a resolver gives the value of the last step that produced one (WF-042): the list, `[]` included.

## 5. Items and `Item`

`Item` is a schema, as a step's `Result` is, written in the same notation:

```text
ForEachStep(charges)
  collection = {{ params.cards }}
  Item
    number: string
      sensitive = true
    amount: number
  ConnectorStep
    connector = @payments
    options
      method = "POST"
      path = "/charges"
      body = {{ ({ card: item.number, amount: item.amount }) }}
```

- **Every item, before any runs.** The step checks the whole list against `Item`, with the workflow's formats (`$formats`, SCH-021) and the schema's defaults applied, once `collection` is evaluated and before the first run, so that a bad item fails the step before any item's run calls anything. Each problem names the item's place in the list, as `[3].amount`.
- **What `item` holds.** `tessere validate` checks what the step's expressions read of `item` against `Item` (`x-tessere.schemas`, DSL-122), as it checks `params` against `Params`: `item.ammount` is `DSL_UNKNOWN_PROPERTY`.
- **What it masks.** What `Item` marks `sensitive` is shown as `‹sensitive›` where `item` is shown, in the debugger (section 9), as the parameters are by `Params` (WF-024). An item has no schema of its own otherwise, since an expression computes the list, and a `collection` of sensitive parameters, such as `{{ params.cards }}`, would show each card in clear.
- **Without `Item`**, `item` is read unchecked, and shown as it is.

A value of `collection` that is not a list fails the step, with `WORKFLOW_INVALID_COLLECTION`, as an item that doesn't match `Item` does, with its problems.

## 6. Failures and halts

The for-each fails and halts as a concurrent bundle does, with one difference: it starts items as it goes, and stops starting them.

- **A run that fails** fails the for-each at once, with the run's error, and no item starts after it. Runs already in flight go on until they end, since a workflow can't cancel what it started yet (WF-007), and their values are discarded. For a `WorkflowStep` in the for-each, that is a whole sub-workflow, with what it calls. With `concurrency` above 1, the run reported is the first to fail, which may change with timing.
- **Which item.** The for-each's `step.failed` gives the `index` of the item whose run failed, as a public field (section 8), and the error is the run's own.
- **A run that halts** ends the workflow, with the halt's result, once the runs in flight have ended, and no item starts after it. Of several runs that halt, the first in the order of the list ends the workflow. It is the same on every run: items start in the order of the list, so every item before one that runs has started. A run in flight that fails meanwhile fails the for-each instead.

## 7. Each type of step in a for-each

The for-each runs its step as a switch runs the step of its case, through the runner (section 11), so every step type, those a distribution adds included, works in a for-each with its own `condition`, `logLevel`, `Result`, points and events. Several runs at once of the same step are safe: one step instance already serves every concurrent run of its workflow (NFR-005), and what a run keeps is its own.

| Step type                 | For each item                                                                  | Note                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `ConnectorStep`           | One call, whose `options` read `item`                                          | The case the step is for                                                                                                  |
| `DataStep`                | One value computed from `item`, as `Array.map` does                            | Nothing to wait for, so `concurrency` changes nothing                                                                     |
| `WorkflowStep`            | One run of another workflow, whose `params` read `item`                        | Limits multiply: a workflow it runs with a for-each of its own has its own limit                                          |
| `AgentStep`, `PromptStep` | One run of an agent, or one prompt                                             | A limit keeps a provider's rate limits                                                                                    |
| `SwitchStep`              | One choice, whose `value` reads `item`                                         |                                                                                                                           |
| `BundleStep`              | Several steps, whose values are the bundle's own in each run                   | The bundle's steps have ids, and their events and spans repeat for each item, each saying which item it is of (section 8) |
| `DelayStep`               | One wait                                                                       | In a bundle after a call, it spaces calls out: with `concurrency = 1` and 1000 milliseconds, at most one call a second    |
| `LogStep`, `AssertStep`   | One record, or one check                                                       | The for-each stores nothing (section 4)                                                                                   |
| `HaltStep`                | An end of the workflow, which makes sense with a `condition` that reads `item` | Section 6                                                                                                                 |
| `ForEachStep`             | A for-each step for each item, whose `collection` may read the outer `item`    | The inner `item` hides the outer, and limits multiply                                                                     |

## 8. Events, logs and telemetry

From outside, a for-each step is one step. It emits `step.started` and `step.completed`, or `step.failed`, with its own id and its `type`, `ForEachStep`. Its step emits no `step.*` events of its own: what it does runs in the scope of the for-each, so its failure is the for-each's, as for the step of a switch's case.

- **The item's index in the scope.** Each run runs in the execution's scope with the item's `index` beside the for-each's step id (EXC-005), so that everything a run does, the events of a bundle's steps, a connector's call and a log step's record, says which item it is of. The log record gives it as `workflow.index`, besides `workflow.id` and `workflow.stepId` ([logger SPEC, section 2](../../packages/components/logger/SPEC.md)); the console sink shows it as `workflow.index`, and the OpenTelemetry sink as `tessere.step.index`. A workflow that a run calls has a scope of its own, without the index, as it has no step until one of its own steps runs.
- **`step.failed`** gives `index`, the item whose run failed, as a public field (WF-041), since a position in a list is the script's, not data of the run.
- **A span for each run.** Each run is in a span of its own, `step <id> item`, beneath the for-each's `step <id>`, with `tessere.step.id`, `tessere.step.index` and where the step is written, so that a trace shows each item's calls together, and which of them was slow. The span's name is the same for every item, and the index an attribute, as OpenTelemetry asks of names. A run that fails fails its span, and the for-each's.

A list of a thousand items gives a thousand spans and as many records of each event its step emits. The events a stream sends a client are a question of their own ([OQ-35](../../SPEC.md#oq-35-the-volume-of-a-stream)).

## 9. Debugging

The for-each has its step's point from the runner, as every step does (DBG-011, [the debugging proposal](debugging.md), section 5), with `params` and `state`.

It runs each item in a frame of its own, as a bundle runs its steps ("As Tessere grows"), named after the for-each step and the item's index: `ForEachStep(users) › Item 3`, at the step. The step has its step's point there, and its failure point if it fails, which expose `item`, masked by `Item`, and `index`, besides `params` and `state`. So does the point of any step inside the run, at any depth, such as a bundle's.

- **Step over**, on the for-each, runs it whole.
- **Step into** pauses at the step of the first item. An empty list opens no frame, and step into goes to the next point after the for-each.
- **Several at once.** With `concurrency` above 1, each run's frame is on a thread of its own, as a concurrent bundle's steps are, and while one pauses, the others go on.

## 10. Testing a step of a for-each

A test runs one step of a workflow by its id (WF-048). The step of a for-each has none, so a test runs the for-each, with a list of one item. A step at any depth inside it, such as a bundle's, has its id, and reads `item` and `index`: a test that runs it gives them, as it gives the `state` the steps before it would leave:

```text
Test(fetches-a-user)
  Workflow(@sync)
    step = "user"
    state
      token = "secret"
    item
      id = 7
    index = 3
```

- **Without them**, a step inside a for-each reads `item` as `null`, and `index` as 0. A test that gives them without `step` is refused before it runs, as `state` without `step` is, and one that gives them for a step outside a for-each fails.
- **`Item`** checks the item the test gives, as the for-each would, with its defaults applied, and an item that doesn't match fails the step's run.

## 11. How it works

`ForEachStep` is a step type of `@tessere/workflow`. It evaluates its `collection`, checks it, and runs its step for each item through its runner, with a pool of at most `concurrency` runs.

### Running a step for an item

The runner gets a third way to run a step, `IStepRunner.runItem`, which runs it as `runPart` does, as a part of the step that holds it, with its condition, its points and the check of its `Result`, and besides:

- in the scope of the holding step with the item's index (EXC-005);
- in a span of its own, `step <id> item`, beneath the holding step's;
- with the item as the points show it, masked by `Item`, kept for the code the run runs (`ScopeKey`, EXC-006), so that the points of the steps inside it show it too;
- and with the item's index on its failure, which the holding step's `step.failed` gives.

The for-each gives its step the context of its run: the for-each's own, with `item` and `index`.

### What the workflow finds when it is built

The for-each gives its step through `IStep.getSteps()`, so that the workflow refuses a schema that is not valid in it when it is built, and finds the steps inside it to run one in a test. It gives `getCalledResult()` as a list of what its step's `Result` gives, else of the `Result` of what its step calls, so that the list's `step.completed` and its debug value leave out what those schemas mark `sensitive` (WF-024).

### Durability

A durable workflow persists its state after each step (DUR-002), and a for-each is one step: a workflow resumed after a crash runs the whole for-each again, every item included (DUR-004). A snapshot after each item would resume where the for-each was, which is for durable workflows to decide when they exist (section 15). What the for-each stores depends only on its list and on what its runs give, in the order of the list, so a replay stores the same list (DUR-005).

## 12. Changes to existing packages

| Package                                       | Change                                                                                                                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/workflow`                           | `ForEachStep` and `ForEachStepError`; `IStepRunner.runItem`; `item` and `index` in the context and the points of a run; `index` in `step.failed`; `Workflow.runStep` that gives a step inside a for-each its item |
| `@tessere/core`                               | `index` in `ExecutionScope` (EXC-005), and in the `workflow` of a log record                                                                                                                                      |
| `@tessere/logger`                             | `workflow.index` in each record of a run                                                                                                                                                                          |
| `@tessere/sink-console`, `@tessere/sink-otel` | `workflow.index`, and `tessere.step.index`                                                                                                                                                                        |
| `@tessere/test`                               | `item` and `index` on a workflow's call that runs one step; the index in a report's log lines                                                                                                                     |
| `@tessere/dsl`                                | Nothing of its own: `x-tessere.scope`, `schemas` and `noId` say what it checks                                                                                                                                    |
| `@tessere/vscode`                             | Nothing of its own: it reads the step type from the distribution's export                                                                                                                                         |
| `packages/qa`                                 | Scripts with a for-each end to end: one at a time and with a limit, a bundle in it, a failure and a halt, `Item`, and the points of each                                                                          |
| Docs                                          | The [Reference](../reference.md) documents `ForEachStep`, `index` in `step.failed` and in log records, and a test's `item` and `index`; the [User Guide](../user-guide.md) shows a for-each                       |

## 13. Alternatives considered

- **`CollectionStep` as its name**, which it had at first. It says what the step takes, not what it does, and a collection is already something else twice: in a script, the blocks under a name such as `Steps`, and in MongoDB, where documents are kept. `ForEachStep` says what the step does, and is what WF-010 calls it.
- **`ConcurrentStep` as its name.** The step runs one item at a time unless its `concurrency` says otherwise, so the name would be wrong by default. It would also be taken for a `BundleStep` with `concurrent = true`, which runs different steps at once.
- **A `forEach` on every step.** Any step would take a list and run once for each item. It reads short, but every step type would have two meanings of its value, one or a list, which its `Result` would have to say; its events, its span and its frame would each have two forms; and a step that needs several steps for each item would still need a bundle. One step type keeps every other as it is.
- **Batches, as `chunk = 8`.** The step would start 8 items, wait for all of them, and start the next 8. It keeps the same number off a target system, but one slow item holds its whole batch, while a limit lets the next item start as soon as any run ends. The word `chunk` is also what other tools call giving several items to one run, for a bulk API, which a for-each may want one day (section 15).
- **`concurrent = true` with a separate limit**, as a bundle writes it. Two entries for one choice, and `concurrent = false` with a limit of 8 would mean nothing. One number says both, and 1 is one at a time.
- **A list of steps in the for-each.** It would hold `Steps`, and its value would be that of the last step, or of a `resolver`. One step, with a bundle for several, keeps the common case short and says where each item's value comes from, as for a switch's case.
- **The item under the for-each's id**, as `state.users.item`. It needs no new names, and a nested for-each's item would not hide the outer one. But `state.users` would be the item inside the for-each and the list after it, two shapes under one name, and the state would hold something that is not a step's value.
- **A name of the script's choosing**, as `as = "user"`. It reads well, and nested for-each steps would each have their own name. But the names in scope are the manifest's (DSL-092): a name chosen per block would need the DSL to learn it from the block, for its checks and its completion. Nested for-each steps are rare, and carry the outer item along (section 3).
- **A list of `null`s for a step that stores nothing.** As a switch stores `null` for a case whose step stores nothing. A list of `null`s says nothing that the list's length doesn't, and takes the place of the value of the step before it, as the workflow's result.
- **Each item checked before its own run.** A bad item would fail the for-each after the items before it had run, and called what they call. Checking the list first fails it before anything is called.
- **Runs that read each other's values**, as a reduce. The values would depend on the order runs end in, unless runs never overlap, and the for-each would have two kinds. A `DataStep` after the for-each reduces its list.
- **Events for each run**, `step.started` and `step.completed` with the index. A run is not a step of the script, and the for-each's own events already say what it did; the scope gives the index to everything a run does.

## 14. Phases

Each phase can be released on its own, with its tests and documentation. Each depends on the one before.

| Phase         | Delivers                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The step   | `ForEachStep`, with `collection`, `concurrency`, `Item` and its step; what it stores; failures and halts; `item` and `index` in scope |
| 2. Which item | The index in the execution's scope, in log records and in the sinks; a span for each run; `index` in `step.failed`                    |
| 3. Debugging  | A frame for each item, and `item` and `index` at the points of a run, masked by `Item`                                                |
| 4. Tests      | `item` and `index` on a test's call that runs a step inside a for-each                                                                |

Each phase is tested as the workflow is now: the step type with stand-in steps and resolvers in `@tessere/workflow`, the points with Core's `RecordingDebugger`, the spans with its `RecordingTelemetry`, and a script of each kind end to end in `packages/qa` (NFR-019).

## 15. Open questions

- **A limit for a target system.** `concurrency` limits one run of one step. Several for-each steps, and several executions of a workflow, can still send a target system more calls at once than it takes. Should a connector take a limit of its own, on the calls it has in flight, across everything that calls it? Proposed: a question of its own, for the connectors that need it. Open, as [OQ-75](../../SPEC.md#oq-75-a-limit-for-a-target-system).
- **Several items for each run.** A bulk API takes many items in one call. A for-each could give each run a group of items, `chunk = 100`, with `item` a list. Until then, `collection` can group its list itself. Open, as [OQ-76](../../SPEC.md#oq-76-several-items-for-each-run).
- **A snapshot for each item.** For durable workflows (DUR-002, DUR-004), so that a resumed workflow doesn't run again the items it had run. Proposed: decided with durability. Open, as [OQ-77](../../SPEC.md#oq-77-a-snapshot-for-each-item).
- **The index in a stream's events.** A client following a run gets the events it names, with `workflow` and `step` (RSP-004). Should their default form give the `index` too? Proposed: decided with [OQ-35](../../SPEC.md#oq-35-the-volume-of-a-stream), which a for-each makes concrete. Open, as [OQ-78](../../SPEC.md#oq-78-the-index-in-a-streams-events).

## 16. Accepting the proposal

The proposal was accepted on 2026-12-08, once it was implemented. The specification got:

- **WF-050**, in the workflow SPEC: the for-each step, its `collection`, `concurrency`, `Item` and step; what a run reads; what the step stores; its failures and halts; and the index in `step.failed`, its span and the scope of each run.
- **WF-010**'s For each says that a for-each step provides it, with a bundle for several steps; **WF-041** has `index` among the public fields of `step.failed`; **WF-048** says that a step inside a for-each is given its item and index. The workflow SPEC's sections on debugging and telemetry describe a run's frame, its point and its span.
- **EXC-005**, in the top-level SPEC, adds the item's index to the scope of a run, and the [logger SPEC](../../packages/components/logger/SPEC.md) has `workflow.index` in a record. **TEST-007**, in the [test SPEC](../../packages/components/test/SPEC.md), has a step's `item` and `index`.
- **OQ-71** is resolved, and the questions of section 15 are **OQ-75** to **OQ-78**.
- The [Reference](../reference.md) and the [User Guide](../user-guide.md) document the for-each step.
