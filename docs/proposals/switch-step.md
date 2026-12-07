# Proposal: SwitchStep

Status: accepted and implemented, 2026-12-07, in all three phases ([#145](https://github.com/TessereHQ/tessere/issues/145)). The specification now holds its requirements: WF-049, the switch, with WF-010, WF-022 and WF-041, amended, in the [workflow SPEC](../../packages/components/workflow/SPEC.md), whose sections 6 and 7 give its frame, its point and its span; the kind `case` in CORE-019 of the [core SPEC](../../packages/core/SPEC.md); `noId` and `matchesValues` in CORE-018 of the [manifest SPEC](../../packages/components/manifest/SPEC.md); DSL-109 and DSL-135, amended, and DSL-137 in the [DSL SPEC](../../packages/components/dsl/SPEC.md); [OQ-71](../../SPEC.md#oq-71-frames-of-for-each-and-branch), resolved for Branch; and the open questions of section 12 still open as [OQ-73](../../SPEC.md#oq-73-a-case-that-stores-nothing) and [OQ-74](../../SPEC.md#oq-74-cases-that-match-a-computed-value). Where the implementation differs from this text, the specification is authoritative. The first two decisions of section 12 were taken as recommended: a collection refuses ids with an option of its own, `x-tessere.noId`, and the warning about a case taken first is a rule of its own, `x-tessere.matchesValues`. Building it changed the draft in one way: the switch's point shows the case it chose, not the value it matched (section 7).

This proposal adds a `SwitchStep` to the workflow component, `@tessere/workflow`. A switch evaluates a value, chooses the first of its cases that matches it, runs that case's one step, and stores the step's value under the switch's own id.

It covers Condition / Branch, one of the step types WF-010 asks for, together with the `condition` that every step already takes ([the workflow-steps proposal](workflow-steps.md), section 6). That proposal left the switch for a later one (its section 12). It is part of [#145](https://github.com/TessereHQ/tessere/issues/145). It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 13 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Writing a switch](#2-writing-a-switch)
3. [Choosing a case](#3-choosing-a-case)
4. [What the switch stores](#4-what-the-switch-stores)
5. [Steps without ids](#5-steps-without-ids)
6. [Events and telemetry](#6-events-and-telemetry)
7. [Debugging](#7-debugging)
8. [How it works](#8-how-it-works)
9. [Changes to existing packages](#9-changes-to-existing-packages)
10. [Alternatives considered](#10-alternatives-considered)
11. [Phases](#11-phases)
12. [Open questions](#12-open-questions)
13. [Accepting the proposal](#13-accepting-the-proposal)

## 1. Summary

A `condition` runs a step only when it holds, which gives a workflow an `if`. It doesn't give an `if`/`else`, or a choice among several branches, in a form the steps after it can read. Today that takes one step per branch, each with a condition that excludes the others, and a later step that reads whichever ran:

```text
Steps
  ConnectorStep(premium-price)
    condition = {{ state.customer.tier === "gold" || state.customer.tier === "platinum" }}
    connector = @pricing
    options
      method = "GET"
      path = "/premium"

  ConnectorStep(silver-price)
    condition = {{ state.customer.tier === "silver" }}
    connector = @pricing
    options
      method = "GET"
      path = "/silver"

  ConnectorStep(standard-price)
    condition = {{ !["gold", "platinum", "silver"].includes(state.customer.tier) }}
    connector = @pricing
    options
      method = "GET"
      path = "/standard"

  DataStep(price)
    resolver = {{ state["premium-price"] ?? state["silver-price"] ?? state["standard-price"] }}
```

The conditions repeat each other, the last one has to list every value the others take, and the step that combines them depends on how every branch is written.

A `SwitchStep` writes the same choice once:

```text
SwitchStep(price)
  value = {{ state.customer.tier }}
  Cases
    Case(premium)
      oneOf = ["gold", "platinum"]
      ConnectorStep
        connector = @pricing
        options
          method = "GET"
          path = "/premium"
    Case(silver)
      equals = "silver"
      ConnectorStep
        connector = @pricing
        options
          method = "GET"
          path = "/silver"
  Default
    ConnectorStep
      connector = @pricing
      options
        method = "GET"
        path = "/standard"
```

- **One value under one id.** The switch stores the value of the step it ran under its own id. The steps after it read `state.price`, whichever case ran, and nothing else of the switch.
- **One step per case.** A case holds exactly one step, written without an id, since the step's value is the switch's. A case that needs several steps holds a `BundleStep`.
- **Matched by value.** `value` is an expression. Each case gives either `equals`, one literal, or `oneOf`, a list of literals of which any matches. The first case that matches runs. Without a match, `Default` runs, and without a `Default`, the switch stores `null`.
- **Named cases.** A case may take an id, which names it in the switch's events, its span and the debugger. The id never reaches `state`.

## 2. Writing a switch

| Entry         | Value                                                                     | Required | Default     | Expression |
| ------------- | ------------------------------------------------------------------------- | -------- | ----------- | ---------- |
| `description` | String                                                                    |          |             | —          |
| `logLevel`    | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                      |          |             | At start   |
| `condition`   | `true` or `false`: whether the step runs                                  |          | Always runs | Per step   |
| `Result`      | A schema of the value the step stores, which the value is checked against |          |             | —          |
| `value`       | Any value: what the cases are matched against                             | Yes      |             | Per step   |
| `Cases`       | One or more `Case` blocks, tried in order                                 | Yes      |             | —          |
| `Default`     | One step, run when no case matches                                        |          |             | —          |

A `Case` takes an optional id, unique within its switch, and these entries:

| Entry         | Value                                                                     | Required | Expression |
| ------------- | ------------------------------------------------------------------------- | -------- | ---------- |
| `description` | String                                                                    |          | —          |
| `equals`      | A string, a number, `true`, `false` or `null`: the value that matches     | One of   | —          |
| `oneOf`       | A list of one or more of those: the values that match, any of them        | One of   | —          |
| A step        | Exactly one step of any type, written directly in the case, without an id | Yes      | —          |

A case gives exactly one of `equals` and `oneOf` (`x-tessere.exactlyOne`, DSL-112): neither is `DSL_MISSING_REQUIRED`, and both `DSL_EXCLUSIVE`.

`Default` takes the same step, and nothing else. It is a child of the switch, not a case: it has no `equals`, no `oneOf` and no id, and there is at most one.

The step in a case is written directly below `Case`, as a listener is written directly in `Project` (DSL-126), not under a `Steps` collection, since there is only ever one. The step reads what a step in the switch's place would read: `config`, `params`, and the state of the steps before the switch.

```text
SwitchStep(shipping)
  value = {{ params.country }}
  Cases
    Case(domestic)
      equals = "NL"
      DataStep
        resolver = {{ ({ carrier: "postnl", days: 1 }) }}
    Case(eu)
      oneOf = ["BE", "DE", "FR", "LU"]
      // Several steps: a bundle, without an id, whose own steps have theirs.
      BundleStep
        Steps
          ConnectorStep(rates)
            connector = @carrier
            options
              method = "GET"
              path = {{ `/rates/${params.country}` }}
          DataStep(fastest)
            resolver = {{ state.rates.data.sort((a, b) => a.days - b.days)[0] }}
        resolver = {{ ({ carrier: state.fastest.carrier, days: state.fastest.days }) }}
  Default
    HaltStep
      resolver = {{ ({ error: "We don't ship there" }) }}

// After the switch, state.shipping is the value of whichever step ran.
// state.rates and state.fastest are the bundle's own, as in any bundle.
DataStep(eta)
  resolver = {{ `${state.shipping.carrier}, ${state.shipping.days} days` }}
```

## 3. Choosing a case

- **`value` is evaluated once per run of the switch**, with `config`, `params` and `state` in scope, as the step's other expressions are. It must give the same value on every run (DSL-102), so that a durable workflow replays into the same case.
- **`undefined` is taken as `null`.** A value read from a property that isn't there, such as `state.customer.tier` for a customer without one, then matches `equals = null`, as the state stores `undefined` as `null` too.
- **Strict equality.** A case matches when `value` is equal to its `equals`, or to one of the values of its `oneOf`, as JavaScript's `===` compares: `1` doesn't match `"1"`, and `true` doesn't match `1`.
- **`equals` for one value, `oneOf` for several.** Two names, so that a case says which it means: `equals = ["gold", "platinum"]` would read as a comparison with a list, while it would mean either of two values. Both take only scalars for now, since an object or a list given by `value` is never `===` to a literal. Should a switch ever need to match a whole list or object, by its content, `equals` can take one without changing what any script means.
- **The first match wins.** Cases are tried in the order they are written. `tessere validate` warns, with `DSL_NO_EFFECT`, about a value of `equals` or `oneOf` that a case above it already takes, and about a case all of whose values are taken, which never runs (section 12). It warns too about a value that `oneOf` lists twice.
- **Condition-like branching is a computed value.** A switch has no case written as a condition. A branch on ranges or on several fields computes a value to match:

  ```text
  SwitchStep(discount)
    value = {{ state.order.total >= 500 ? "large" : state.order.total >= 100 ? "medium" : "small" }}
    Cases
      Case(large)
        equals = "large"
        DataStep
          resolver = 0.1
      Case(medium)
        equals = "medium"
        DataStep
          resolver = 0.05
    Default
      DataStep
        resolver = 0
  ```

- **No match, and no `Default`.** The switch stores `null`, as a skipped step does. A script that needs another value when nothing matches says so with a `Default`.
- **A `value` that can't be evaluated** fails the switch, before its `step.started`, as a condition that can't be evaluated fails its step (section 6).

## 4. What the switch stores

The switch stores the value of the step it ran, checked against the switch's own `Result` if it gives one, under the switch's id. That is all it adds to the state.

| What ran                                                                      | The switch stores                                                                            |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A step that stores a value                                                    | That value, checked against the step's `Result`, if it gives one, then against the switch's  |
| A step whose own `condition` gives `false`                                    | `null`                                                                                       |
| A step that stores nothing, such as a `LogStep` or an `AssertStep` that holds | `null`                                                                                       |
| A `HaltStep`                                                                  | Nothing: the workflow ends, as with a halt anywhere, and the halt's result is the workflow's |
| No case matched, and there is no `Default`                                    | `null`                                                                                       |
| Nothing: the switch's own `condition` gave `false`                            | `null`, as every skipped step                                                                |

- **A step of the case fails.** The switch fails with the step's error, and so does the workflow. `workflow.failed` names the switch, since the step in the case has no id of its own (section 6).
- **The step's `Result` and the switch's.** Both are optional. The step's describes what that branch gives; the switch's what any branch gives, which is what the steps after the switch rely on. A step that stores `null` for one of the reasons above is not checked against the switch's `Result`, as a skipped step's `null` is not checked today.
- **The switch as the workflow's result.** A workflow without a resolver gives the value of the last step that produced one (WF-042). A switch that ran a step produced a value, `null` included, as a bundle whose resolver gives `null` does. A switch that was skipped didn't.
- **The steps of a bundle in a case** are the bundle's own, as anywhere: the steps after the switch don't read them.

## 5. Steps without ids

Every step type requires an id today, in its manifest (`id: required`), since a step's value is `state.<id>`. A step in a case stores nothing under its own name: an id there would suggest a `state.<id>` that never exists, and a script that read it would get `undefined`. So a step in a case has no id, and the DSL refuses one there.

The manifests already have what it takes to require an id in one place and not in another (DSL-109):

- **Every step type's id becomes `optional`**, in `@tessere/workflow` and in `@tessere/agent`.
- **`Workflow.Steps` and `BundleStep.Steps` require it**, with `x-tessere.id: required` on their `items`, as a listener's `Handlers` do. Every script that is valid today stays valid, and a step without an id there is still `DSL_ID_REQUIRED`.
- **A case's step refuses it**, with a new rule on the `items` of the collection that holds it, `x-tessere.noId: true`, an option of its own (section 12). A step with an id there is `DSL_ID_REQUIRED`, the code for an id given where none is allowed too (DSL-040), whose message says that the step's value is the switch's.

The collection that holds a case's step is an inline collection (DSL-126) of kind `step`, with `minItems: 1` and `maxItems: 1`, so that a case without a step, or with two, is an error that names the step types the case accepts. DSL-044 says that the blocks of an inline collection are told apart by their ids; a collection of one block needs no ids to tell its block apart, and DSL-044 and DSL-126 would say so.

Ids that are unique at any depth of a workflow (WF-022, `uniqueIds`) are unaffected: a step without an id has none to clash, the id of a `Case` is not a step's, and the steps of a bundle in a case keep their ids, which count as any other step's.

A step type that a distribution adds, and that keeps `id: required`, can't be written in a case: `tessere validate` reports the id it requires against the id the case refuses. It changes its id to `optional`, as the built-in step types do.

A test that runs one step of a workflow (WF-048) names the step by its id. A step in a case has none, so a test runs the switch, with the state that chooses the case it is about.

## 6. Events and telemetry

From outside, a switch is one step. It emits `step.started` and `step.completed`, or `step.failed`, with its own id in their records (EXC-005), and its `type`, `SwitchStep`. The step that runs in the case emits no `step.*` events of its own: what it does runs in the scope of the switch, so the events of a connector it calls, or of a workflow it runs, carry the switch's id as their step, and its failure is the switch's.

`step.started` gets one more public field (WF-041), `case`, which says which case ran:

| The switch ran           | `case`                                                       |
| ------------------------ | ------------------------------------------------------------ |
| A case with an id        | The id, such as `"premium"`                                  |
| A case without an id     | Its position among the cases, from 0, as text, such as `"1"` |
| `Default`                | `"default"`                                                  |
| Nothing: no case matched | No `case`                                                    |

- **Not the value.** The value a switch matched is data of the run, like a step's output, which is not public (WF-041), and a switch may branch on something a client following the run should not see, such as a customer's email address. The label is what the script's author wrote.
- **Name the cases that matter.** A position changes when a case is added above it, so a dashboard or an alert that counts `case: "1"` silently counts another case after such a change. The Reference says so, and recommends an id for every case that telemetry relies on.
- **No clash.** An id never starts with a digit (DSL-033), so a position can't be mistaken for one, and `default` is a reserved id of `Case` (`x-tessere.reservedIds`).
- **Text, always.** `case` has one type, a string, so that a backend that types its attributes, such as an OpenTelemetry collector, reads it the same way for every switch.
- **Before the step starts.** `value` is evaluated, and the case chosen, after the switch's `condition` and before its `step.started`, so that `step.started` can say which case runs. A `value` that can't be evaluated is reported as a condition that can't be: a `step.failed` without a `step.started` (the [workflow-steps proposal](workflow-steps.md), section 12).

The switch's span (OBS-003) gets the same label as `tessere.step.case`. The step in the case has no span of its own, as it has no events of its own. Its connector's call, or the workflow it runs, has the spans it has anywhere, inside the switch's.

## 7. Debugging

The switch has its step's point from the runner, as every step does (DBG-011, [the debugging proposal](debugging.md), section 5). The case is chosen before the point, so the point exposes the `case` it chose, besides `params` and `state`. It doesn't expose the value it matched: no schema describes that value, which an expression computes, so what a schema marks `sensitive` couldn't be masked in it (WF-024). The `state` it was computed from is shown, masked.

A switch runs the step of its case in a frame of its own, as a bundle runs its steps ("As Tessere grows": a step type that runs other steps opens a frame for them). The frame is named after the switch and the case, as the events name it: `SwitchStep(price) › Case(premium)`, `SwitchStep(price) › Case 1` or `SwitchStep(price) › Default`. The step in the case has its step's point there, at the step, where a breakpoint can go as on any step, and its failure point, if it fails.

- **Step over**, on the switch, runs it whole: the choice and the step of the case.
- **Step into** pauses at the step of the case. A switch that matched nothing, and has no `Default`, opens no frame, and step into goes to the next point after it.

## 8. How it works

`SwitchStep` is a step type of `@tessere/workflow`, with the nested types `Case` and `Default`, of a new kind, `case` (CORE-019). The kind has no Core interface, since its contract is the switch's, as a route's is its listener's, and no points of its own (section 7).

### Choosing before the step starts

The runner evaluates a step's `condition` before the step's point and its `step.started` (WF-041). It does the same for a choice that a step makes before it runs: a step type may give the runner an optional method of `IStep`, `start`, that the runner calls once the condition holds, which returns what the step chose and the public fields it adds to its `step.started`, its span and its point. The runner gives the choice to the step's `run`. A switch chooses its case there. Step types that make no such choice, all of today's, leave the method out, and nothing changes for them.

The choice is passed to `run`, rather than kept by the step, since one step instance serves every run of its workflow, and runs of a workflow overlap.

### Running the step of a case

The runner gets a second way to run a step, `IStepRunner.runPart`, for a step that is a part of another: it evaluates the step's `condition`, reports its points, runs it, and checks its value against its `Result`, as for any step, but in the scope of the step that holds it, without events or a span of its own, and without storing its value. A failure is reported as the holding step's. The switch runs the step of its case that way, and stores the value itself, as the runner stores any step's.

A step of the case that runs other steps, such as a bundle, runs them with the runner as it does anywhere: their events, spans and points are their own, inside the switch's.

### What the workflow finds when it is built

The switch gives its cases' steps, and its default's, through `IStep.getSteps()`, so that the workflow refuses a schema that is not valid in any of them when it is built, as it does for a bundle's steps.

### Durability

`value` gives the same value on every run (DSL-102), and the switch stores its value under its id, as any step does. A durable workflow that replays a switch chooses the same case, and nothing about storing state (DUR-002) changes.

## 9. Changes to existing packages

| Package             | Change                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/workflow` | `SwitchStep`, with `Case` and `Default`; `IStep.start`, for a choice made before the step starts, and `IStepRunner.runPart`, to run a step as a part of another (section 8); `case` in `step.started` and `tessere.step.case` on the span; every step type's id `optional`, required by `Workflow.Steps` and `BundleStep.Steps` |
| `@tessere/agent`    | `AgentStep`'s and `PromptStep`'s id `optional`                                                                                                                                                                                                                                                                                  |
| `@tessere/core`     | The kind `case` (CORE-019)                                                                                                                                                                                                                                                                                                      |
| `@tessere/manifest` | `noId`, which refuses ids on a collection's `items`, and `matchesValues`, among the options of `x-tessere` (CORE-018)                                                                                                                                                                                                           |
| `@tessere/dsl`      | Refuses an id where a collection's items refuse one; accepts a block without an id in an inline collection of one block; warns about a case that a case above it takes first (`DSL_NO_EFFECT`)                                                                                                                                  |
| `@tessere/vscode`   | Nothing of its own: it reads the step types and the kind from the distribution's export                                                                                                                                                                                                                                         |
| `packages/qa`       | Scripts with a switch end to end: each kind of case, `Default`, no match, a halt and a failure in a case, a bundle in a case, and the events and points of each                                                                                                                                                                 |
| Docs                | The [Reference](../reference.md) documents `SwitchStep`, `case` among the public fields of `step.started`, and the [User Guide](../user-guide.md) shows a switch where it now shows steps with opposite conditions                                                                                                              |

## 10. Alternatives considered

- **The value in the case's header, `Case("gold")`.** It reads well, but a block's header takes only an id (DSL-033), which can't be `1`, `true`, `null` or text with spaces, and can't tell `1` from `"1"`. Allowing values there would change the grammar of every block for one step type. An attribute takes any literal, and a list of them.
- **`equals` with a list, for any of its values.** One attribute instead of two. But `equals = ["gold", "platinum"]` reads as a comparison with a list, which a reader has to learn it is not, and `equals` could then never compare with a list, should a switch need to. `oneOf` says what it does.
- **`in` as the name for a list.** Short, and what SQL calls it. But it reads as an operator rather than an attribute, and as JavaScript's `in`, which tests an object's keys, not a list's values: in the expressions next to it, `"gold" in ["gold"]` is `false`. `oneOf` is also the word JSON Schema uses for "one of these".
- **A list of steps in each case.** A case would hold `Steps`, and the switch's value would be that of the last one, or of a `resolver`. One step per case, with a bundle for several, keeps the common case short and says where the value comes from: the bundle's `resolver` is the one place that builds it.
- **Steps in a case with ids of their own.** The DSL would need no change. But a reader would expect `state.<id>` of each, which doesn't exist after the switch, or the steps after it would read them, and depend on every branch. The switch's id is the one name its value has.
- **Cases matched by conditions**, each case with an expression of its own, as `if`/`else if` chains are written. A computed `value` covers them (section 3), a `condition` covers a single `if`, and with conditions as cases, the DSL could not tell which cases a case above them always takes first.
- **Failing when no case matches.** A switch would then need a `Default` whenever its cases don't cover every value, and a missing one would show only when a run fails. `null` is what a skipped step stores, and a `Default` gives any other value.
- **The matched value as the label in events.** It names the case without an id, but it is data of the run, which events don't make public, and a case with a list of values would have a label that changes from run to run.
- **Only positions as labels.** No case needs an id, but a case added above another changes its label without a warning, in every dashboard that relies on it.
- **A required id on every case.** Every label would be stable, but most cases would repeat their value as their id, `Case(gold)` with `equals = "gold"` below it, and a switch with many cases would read as a list of each twice.
- **The step's own events, under a name made from the switch's.** The runner would emit `step.started` and `step.completed` for the step of the case, under an id such as `price.premium`. The state, `workflow.failed` and the tests of a step would then know a name that is in no script, and the switch's events, which already say the case, would be repeated.

## 11. Phases

Each phase can be released on its own, with its tests and documentation. Phase 2 depends on phase 1, and phase 3 on phase 2.

| Phase                | Delivers                                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Steps without ids | Every step type's id `optional`, required by `Workflow.Steps` and `BundleStep.Steps`; the rule that refuses ids on a collection's items; inline collections of one block without ids. No change a script author sees |
| 2. Switch            | `SwitchStep`, `Case`, `Default` and the kind `case`; the runner's choice before a step starts, and its way of running a step as a part of another; `case` in the events and on the span; the warnings of section 3   |
| 3. Debugging         | The switch's point with its choice, and the frame of its case                                                                                                                                                        |

Each phase is tested as the workflow is now: the step type with stand-in steps and resolvers in `@tessere/workflow`, the rules on ids and the warnings in `@tessere/dsl`, the points with Core's `RecordingDebugger`, and a script of each kind end to end in `packages/qa` (NFR-019).

## 12. Open questions

- **The rule that refuses ids.** CORE-018 requires a new rule of `x-tessere` to be an option of its own, or a part of one that a reader that doesn't know it can ignore, so that an editor's older DSL checks less rather than reporting what isn't wrong. A new value of `id`, `none`, may not be such a part: an older DSL that reads it would have to ignore it, not misread it. Recommended: an option of its own on `items`, unless the manifest SPEC says how an older reader treats a value of `id` it doesn't know. Taken in the implementation: `x-tessere.noId: true`.
- **The warning about a case taken first.** DSL-127's `firstMatch`, with `per`, warns about a block whose values the blocks above it take. But a block there competes only with blocks that always match, and its `attribute` is a property of every type the collection accepts, which a case's `equals` and `oneOf` are not in that sense: a case never always matches. Recommended: a rule of its own for a collection whose blocks match by the literal values of an attribute, reported with `DSL_NO_EFFECT`, which a later step matching by values could use too. Taken in the implementation: `x-tessere.matchesValues: [equals, oneOf]`, DSL-137.
- **Steps that store nothing in a case.** A `LogStep` or an `AssertStep` as the only step of a case makes the switch store `null`. Neither is likely to be meant: a log in a branch belongs before or after the step that gives the value, in a bundle. Recommended: allow them, as a bundle does, and have `tessere validate` warn about a case whose step stores nothing. Open, as [OQ-73](../../SPEC.md#oq-73-a-case-that-stores-nothing): they are allowed, without a warning.
- **`equals` and `oneOf` as expressions.** A literal lets `tessere validate` check the cases against each other, and a case can't depend on the state. A value known only at run time, such as one from `config`, can't be written as a literal. Recommended: literals only for now, since `config` is known when the service starts, and a computed `value` can compare against it. Open, as [OQ-74](../../SPEC.md#oq-74-cases-that-match-a-computed-value): literals only.

## 13. Accepting the proposal

The proposal was accepted on 2026-12-07, once it was implemented. The specification got:

- **WF-049**, in the workflow SPEC: the switch, its `value`, `Cases` and `Default`; how a case matches; that a case holds one step, without an id; what the switch stores, including `null` without a match, which its `Result` doesn't check; that the step of a case has no events of its own, and fails as the switch; and the `case` its `step.started` gives.
- **WF-010**'s Condition / Branch says that a step's `condition` and a switch provide it, a bundle where a branch needs several steps; **WF-022** that the step of a case has no id, and so takes no part in the ids that must be unique; and **WF-041** has `case` among the public fields of `step.started`, as the [logger SPEC](../../packages/components/logger/SPEC.md)'s table of workflow events does. The workflow SPEC's sections on debugging and telemetry describe the switch's frame, its point and `tessere.step.case`.
- **CORE-018**, in the manifest SPEC, has `noId`, which refuses ids on a collection's items, and `matchesValues`, with the checks of both. **DSL-109** says that a collection may refuse ids, and that a collection of one block whose blocks have no id needs none to tell its block apart. **DSL-137** is the warning about a case taken first, and **DSL-135** no longer warns about a shadowed id inside a collection whose ids are unique at any depth, such as a workflow's steps, where the same id is an error already.
- **CORE-019** has the kind `case`, without a Core interface, and section 5 of the core SPEC lists it among the kinds without points of their own.
- **OQ-71** is resolved for Branch, and the two questions of section 12 still open are **OQ-73** and **OQ-74**.
- The [Reference](../reference.md) and the [User Guide](../user-guide.md) document the switch.
