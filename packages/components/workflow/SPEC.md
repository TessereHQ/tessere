# @tessere/workflow specification

This document specifies the workflow component in detail. It is part of the Tessere specification: read [section 3.2 of the top-level SPEC.md](../../../SPEC.md#32-workflow) first, which explains what the workflow component is, which implementations exist, and the requirements other layers rely on. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The requirements here apply to every workflow implementation, such as `Workflow` and a future `TemporalWorkflow`, unless they name one.

## 1. Execution

- **WF-003** (MUST) Steps MUST run in the order they are defined, except where a step type defines otherwise (branches, loops, parallel blocks).
- **WF-004** (MUST) Each execution MUST have a unique execution id and its own state, isolated from other executions.
- **WF-005** (MUST) A workflow MUST be able to call another workflow as a step (a sub-workflow), passing it parameters and receiving its result.
- **WF-006** (MUST) A workflow MUST support an overall timeout, after which the execution is cancelled.
- **WF-007** (SHOULD) A workflow SHOULD support cancellation from outside, for example when a caller disconnects or an operator cancels a durable execution.
- **NFR-005** (MUST) A failure in one execution MUST NOT affect other executions in the same process.
- **NFR-006** (SHOULD) The engine's overhead per step SHOULD be small compared with typical connector latency. Concrete targets for overhead, throughput and start-up time are TBD and will be set once the engine has a baseline.

## 2. Step types

Step types are components (WF-012). The types the workflow component provides to scripts, `Workflow` with its nested `Field` and the step types implemented so far, are declared in its draft [manifest.yaml](manifest.yaml) (CORE-016). These are the step types the workflow component provides:

- **WF-010** (MUST) The engine MUST provide these step types:
  - **Connector**: calls a connector with a request built from the state, and stores the response.
  - **Assign / Transform**: computes values from the state with expressions and stores them.
  - **Condition / Branch**: chooses one of several step lists based on an expression.
  - **For each**: runs a step list once for each item in a collection.
  - **Sub-workflow**: runs another workflow (WF-005).
  - **Respond**: produces the workflow result early while the workflow continues (RSP-003).
  - **Try / Catch**: runs a step list and, if it fails, a handler step list (WF-030).
  - **Log**: writes an app record with a level, a message and data chosen by the author, for an outcome that matters to the application (LOG-015).
- **WF-041** (MUST) The workflow component MUST emit the events of a workflow and of its steps (`workflow.started`, `workflow.completed`, `workflow.failed`, `step.started`, `step.completed` and `step.failed`), and `Workflow` and every step type MUST accept a `logLevel` attribute that sets the minimum level of the app log while that workflow or step runs (LOG-014). Their public fields (CORE-039), which a client following the run may see (RSP-004), MUST be: of `workflow.completed`, `duration`; of `workflow.failed` and `step.failed`, `duration`, the `step` that failed and `error.code`; of `step.started`, the step's `type`; of `step.completed`, `duration` and `halted`. The parameters, the result, a step's output and error messages MUST NOT be public.
- **WF-044** (MUST) A workflow that finds a progress channel (`PROGRESS`, CORE-043) MUST report `started` to it once it has accepted its parameters, before its first event, so that a listener answers a request whose parameters it rejects as it would without one.
- **WF-042** (MUST) A workflow's `Result` MAY give a `resolver`, a run-time expression with `config`, `params` and `state` in scope, which the engine MUST evaluate once its steps have run to produce the result. A workflow without steps MUST go straight to its resolver. Without a resolver, the result MUST be the value of the last step that produced one, and `null` for a workflow with neither.
- **WF-043** (MUST) A halt step that ends a workflow early (WF-010) MUST give the workflow's result itself, from its own `resolver`: the `Result`'s resolver MUST NOT run, and the result MUST still be checked against the `Result` schema.
- **WF-045** (MUST) A workflow's `Params` MAY give `Rules`: conditions its parameters must meet besides their schema, each a `Rule(name)` with a `condition`, a run-time expression with `config` and `params` in scope; an `error`, an object of plain values whose attributes are the script's own; optionally `when`, the paths (SCH-033) of parameters that must all be given, present and not null, for the rule to run; and optionally `path`, the path of the parameter the rule is about. The engine MUST evaluate the rules, in order, only once the parameters match the schema, with its defaults applied, skipping a rule whose `when` is not met. Each rule whose condition does not hold MUST add `{ rule, path, error }` to a `WorkflowParamsError`: the rule's name, its `path` if it gives one, and its `error`. The error rejects the parameters as parameters of the wrong shape are, before the workflow starts (WF-044). A condition that cannot be evaluated is a mistake in the script, and MUST fail the workflow instead. An agent's `Params` MUST take `Rules` in the same way.
- **WF-011** (SHOULD) The engine SHOULD also provide:
  - **Parallel**: runs several step lists concurrently and waits for all, or the first, to finish. A `BundleStep` with `concurrent = true` runs its steps concurrently and waits for all of them.
  - **Wait / Delay**: pauses for a duration or until a time. Long waits require a durable workflow (DUR-007). `DelayStep` pauses for a duration, in the process, and stores the duration under its id.

## 3. State

- **WF-020** (MUST) The state MUST be a tree (`IState`) where each step's output is addressable by the step's id.
- **WF-021** (MUST) A step inside a nested structure (branch, loop, sub-workflow) MUST be able to read the state of the enclosing workflow up to that point, through the `RootStateResolver`.
- **WF-022** (MUST) Step ids MUST be unique within a workflow, and the DSL validator MUST reject duplicates.
- **WF-023** (MUST) An execution's state MUST be serializable to a snapshot and restorable from one, so that durability and debugging replay (DBG-009) can use it.
- **WF-024** (SHOULD) Values that hold secrets SHOULD be marked so they are redacted in logs, snapshots shown to users, and the debugger. A schema marks a parameter or a part of a result `sensitive` (SCH-009), and the workflow MUST leave such values out of `workflow.started` and `workflow.completed`.

## 4. Errors

- **WF-030** (MUST) When a step fails, the workflow MUST stop and report the error, unless the step is inside a Try / Catch, in which case the handler runs with the error available in the state.
- **WF-031** (MUST) An error reported by a workflow MUST identify the workflow, the execution, the step and the source location of the step in the script.
- **WF-032** (SHOULD) Steps SHOULD support a per-step retry policy (attempts, backoff, which errors to retry).
- **WF-033** (SHOULD) Steps SHOULD support a per-step timeout.

## 5. Durability

The top-level specification sets which implementations offer durability and how it is enabled (DUR-001, DUR-009 to DUR-012). These requirements define how a durable execution behaves.

- **DUR-002** (MUST) For a durable workflow, the implementation MUST persist the execution's state as a snapshot after each step completes, before the next step starts.
- **DUR-003** (MUST) After a crash or restart, unfinished durable executions MUST resume from their last persisted snapshot.
- **DUR-004** (MUST) A step interrupted by a crash MUST be re-run on resume, so durable executions give at-least-once execution of steps. The documentation MUST tell authors which connector operations are safe to repeat, and connectors SHOULD support idempotency keys where the target system allows it.
- **DUR-005** (MUST) The behavior of a durable workflow MUST depend only on its parameters, its state and the results of its steps, so that resuming produces the same path. Sources of non-determinism, such as the current time or random values, MUST be recorded in the state when first used.
- **DUR-006** (MUST) Operators MUST be able to list durable executions and see each one's status, current step and history, and to cancel or retry them.
- **DUR-007** (SHOULD) Durable workflows SHOULD support long waits that do not hold resources: timers (WF-011) and waiting for an external signal or event, such as an approval.
- **DUR-008** (MUST) The implementation MUST define what happens to in-flight executions when a new version of a script is deployed. At minimum, an execution MUST continue on the workflow version it started with or fail with a clear error; it MUST NOT silently continue on changed steps.

## 6. Debugging

To be specified: how the workflow implements the debug points of the Core workflow interface (CORE-011, WF-040, DBG-011), including stepping into nested steps and sub-workflows.

## Status

`Workflow` runs its steps in order, each with `config`, `params` and `state` in its context (DSL-092), and builds its state with `State`, one entry per step under the step's id. It checks the parameters against its `Params` schema with the engine of `@tessere/schema`, applying defaults, then against the rules of `Params` (WF-045), through `ParamsChecker`, and rejects invalid ones with a `WorkflowParamsError` that holds each problem, or the error of each rule that does not hold (WF-002); without `Params` it takes none. Its result is what its `Result` resolver produces, else the value of the last step that ran, checked against the `Result` schema, which the manifest requires of every workflow in a script (WF-008, WF-042); a halt step's result skips the `Result`'s resolver (WF-043). `DataStep` and `HaltStep` work; `HaltStep` ends the workflow whenever it runs, with what its `resolver` produces. Every step type takes a `condition`, which `StepRunner` evaluates in the step's scope before the step starts: a step whose condition gives `false` is skipped, emits `step.skipped` in place of `step.started` and `step.completed`, stores `null`, unless its type never stores a value (`IStep.storesValue()`), and is not the workflow's result; a condition that gives anything but a boolean fails the step with `StepConditionError` (`WORKFLOW_INVALID_CONDITION`). `HaltStep` and `LogStep` have no condition of their own, but the shared one. Every step type that stores a value takes an optional `Result`, a schema, which `StepRunner` checks the step's value against when it has run, with the workflow's `$formats` and the schema's defaults applied: a value that does not match fails the step with `StepResultError` (`WORKFLOW_STEP_INVALID_RESULT`), which holds the problems; a skipped step's `null` is not checked; and `step.completed` leaves out what the schema marks `sensitive`. The workflow refuses a step's schema that is not valid when it is built, at any depth, through `IStep.getSteps()`. `DelayStep` waits the milliseconds its `duration` produces, in the process, and stores that number, the duration it was given rather than the time it measured, so that its value is the same on every run; a duration that is not a whole number from 0 to 2147483647, the most Node's timers wait, fails the step with `WORKFLOW_INVALID_DELAY`. `ConnectorStep` calls its connector with the request its `options` produce, which the DSL checks against the `request` its connector's type declares, as [the draft proposal for the Postgres connector](../../../docs/proposals/postgres.md) proposes, and `WorkflowStep` runs another workflow, a sub-workflow (WF-005), whose parameters its `params` map, checked against that workflow's `Params` (DSL-063); scripts can use it, and the DSL rejects workflows that call each other in a cycle. When the other workflow rejects its parameters, the step fails with `WorkflowStepParamsError` (`WORKFLOW_STEP_INVALID_PARAMS`), which holds the problems and the original error as its cause, so that a listener reports a failure of the script rather than a rejected request. `getSignature()` gives the workflow's `Params` and `Result` schemas, and the formats of the distribution, `$formats` (SCH-021), which agents and the MCP listener describe it with (AGT-010, LMCP-002). `ParamsChecker`, and `assertSchema`, which refuses a schema that is not valid, are exported for other components, such as agents. Values its schemas mark `sensitive` are left out of `workflow.started` and `workflow.completed` (WF-024). `LogStep` emits `outcome.logged` with the block's level, message and data each time it runs, and produces no value, so it leaves the state and the result as they were (LOG-015). The workflow emits the events of the workflow and of each step, through `StepRunner`, which it gives each step's `run` as its second argument, so that a step that holds steps runs them as the workflow runs its own: each in its own scope and between its events, with a failure naming the innermost step that failed, and a halt ending the workflow. `BundleStep` runs its steps one after another, or, with `concurrent = true`, all at once, and then stores what its `resolver` produces from the state before the bundle and its steps' values; the steps after it read only that value. A failing step fails it, in a concurrent bundle at once, and a halting step ends the workflow without its resolver, the first in the order of the steps for a concurrent one. `Workflow.Steps` sets `uniqueIds`, so that the DSL rejects a step id used twice at any depth of a workflow (WF-022). It runs in the scope of its execution with its id, without the id of a step that runs it, and each step with the step's id (EXC-005), and either with the app log's level its `logLevel` sets, if any (WF-041, LOG-014, EXC-006). Error handling, durability and debugging support do not exist yet.
