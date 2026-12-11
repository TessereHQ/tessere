# Proposal: debugging scripts in VS Code

Status: accepted, 2026-12-04, and implemented, in both its phases ([#149](https://github.com/TessereHQ/tessere/issues/149)). The specification now holds its requirements: CORE-011 and CORE-014, amended, in [section 2.4 of SPEC.md](../../SPEC.md#24-debugging); FW-019 in [section 4.3](../../SPEC.md#43-instantiating-components); DBG-008 and DBG-012, amended, and DBG-013 to DBG-018 in [section 4.6](../../SPEC.md#46-debug-sessions); CLI-004 and CLI-005 in [section 5.3](../../SPEC.md#53-the-tessere-command); DBG-001 to DBG-007 and EXT-002, which refer to [section 1 of the vscode SPEC](../../packages/vscode/SPEC.md#1-debugging); the debug points of every kind, the rules for those added later, and the contract, as CORE-049, with CORE-050 for the service definition, in the [Core SPEC](../../packages/system/core/SPEC.md#5-debugging); `$debug` in CORE-020 and `debugger: true` in CORE-044, in the [manifest SPEC](../../packages/system/manifest/SPEC.md); the session in [the debugger-dap SPEC](../../packages/components/debugger-dap/SPEC.md); `tessere debug` in the [distro SPEC](../../packages/distro/SPEC.md), and `tessere test --debug` there and in TEST-014 and section 3 of the [test SPEC](../../packages/components/test/SPEC.md#3-debugging); [OQ-13](../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core), resolved for debugging and the execution context, and [OQ-22](../../SPEC.md#oq-22-logs-in-debug-sessions), resolved; and the open questions of section 16 as [OQ-61](../../SPEC.md#oq-61-the-debug-port) to [OQ-72](../../SPEC.md#oq-72-failures-that-a-catch-handles). Where the implementation differs from this text, the specification is authoritative. Building phase 1 changed these details:

- **A connection becomes the debugger with its first request,** not when it connects, so that the extension's check that the port listens takes nothing, and one that asks nothing is closed after 10 seconds (section 8).
- **The session frames DAP's messages itself,** a few dozen lines, rather than with `@vscode/debugadapter`, so that it depends on nothing but Core (section 8).
- **Each launch gets a token of its own,** which the extension chooses and gives in its `launch` request, so that no other program on the machine can take the session first (section 10).
- **An attach connects to `127.0.0.1`** by default, as `tessere debug` listens, rather than `localhost`, which may resolve to `::1` (section 10).
- **A connector's `getType()`** gives its type as scripts write it, such as `HttpConnector` rather than `HTTP`, since the frame of its call is named after it (section 12).
- **Left for phase 2:** a launch on `tessere.image`, which fails, saying to run the image with `debug` and attach; the launch's `test`, `only` and `logLevel`, with `tessere test --debug` and the app log; and the OpenAPI listener's points, whose definitions have their places, but which doesn't take `$debug` yet.

This proposal lets an author debug a script in VS Code as a developer steps through code: pause at a route, a call, a workflow, a step or an agent's turn, step over, into and out, see the parameters, the state and what a connector was sent and answered, and evaluate expressions where the script is paused. It specifies the debug points of Core's interfaces (CORE-011, [#147](https://github.com/TessereHQ/tessere/issues/147)), answers whether Core provides base classes for them (CORE-014, OQ-13, [#101](https://github.com/TessereHQ/tessere/issues/101)), and designs the debug session and `tessere debug` ([#148](https://github.com/TessereHQ/tessere/issues/148)), the points of each component ([#149](https://github.com/TessereHQ/tessere/issues/149)) and the extension's debugger ([#150](https://github.com/TessereHQ/tessere/issues/150)).

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 17 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [What an author gets](#3-what-an-author-gets)
4. [Threads, frames and points](#4-threads-frames-and-points)
5. [The debug points](#5-the-debug-points)
6. [Core's debugging contract](#6-cores-debugging-contract)
7. [No base classes](#7-no-base-classes)
8. [The debug session](#8-the-debug-session)
9. [Starting a session](#9-starting-a-session)
10. [The VS Code extension](#10-the-vs-code-extension)
11. [Security](#11-security)
12. [Changes to existing packages](#12-changes-to-existing-packages)
13. [Testing](#13-testing)
14. [Alternatives considered](#14-alternatives-considered)
15. [Phases](#15-phases)
16. [Open questions](#16-open-questions)
17. [Accepting the proposal](#17-accepting-the-proposal)

## 1. Summary

- **What an author does.** Sets breakpoints in a script, on a route, a call, a responder, a workflow, an agent, a step, a test or a mock, starts the script with F5, and steps through what it does in VS Code's own debugging views. The Variables view shows what the paused point exposes, such as a step's `params` and `state`, or a connector call's `request` and `response`. The debug console evaluates expressions against them, and shows the app log, each record linked to where the script was when it was written.
- **Where the points are.** Core defines them for each of its interfaces that takes part in an execution: a listener's events, calls and replies; a workflow's runs and steps, and an agent's turns and tools; a connector's calls (section 5). Every point is at a definition of the script, and a breakpoint can go on any definition of a kind that has points: `route`, `call`, `responder`, `workflow`, `agent`, `step`, `test` and `mock`.
- **How components report them.** Through a handle that each instance gets as `$debug`, as it gets `$telemetry`: `frame` runs code in a frame of the call stack, and `point` reports a point, where the debugger may pause. Outside debug mode, the handle does nothing. Few places report points: the workflow's step runner reports every step, at any depth, and the connector calls its steps make; the agent its turns and tools; each listener its events. Connectors and models report none themselves, so Core provides no base classes (section 7).
- **The session.** A component, `@tessere/debugger-dap`, that a distribution wires as its `debugger`, as it wires its `telemetry`. It speaks the Debug Adapter Protocol (DAP) itself, over a TCP port on the loopback interface, so VS Code connects to it directly, whether the service runs on the author's machine or in a container. Each execution is a thread of its own, and pausing one leaves the service serving the others.
- **Debug mode is a command.** Only `tessere debug` and `tessere test --debug` run in debug mode, in one process. Nothing turns it on for `tessere run`, so a service started with `run` can't be debugged, whatever its environment says (DBG-008).
- **The extension** contributes a `tessere` debugger, with launch configurations that run a script, or its tests, with the project's own `tessere`, found as the language server finds it, and attach configurations for a service in a container.

## 2. Where things stand

**Specified, not designed.** CORE-011 sets the minimum: a listener's incoming event, before the workflow starts, and its reply; the start of each step, with continue, step over, into and out, and evaluating expressions; and a connector's call, before and after. CORE-014 allows Core to provide base classes that implement them. DBG-001 to DBG-012 ask for a VS Code debugger, connected to a debug session of the runtime, and CLI-005 for `tessere debug`. Everything below that is "To be specified": the core SPEC's section 5, the debugging section of every component's SPEC, the vscode SPEC's section 1 and the test SPEC's section 3. Four listeners sketch their points: those for schedules, files, Kafka and AMQP. Core has no types for debugging, `tessere debug` doesn't exist, and the extension has no debugger.

**What debugging can build on:**

- **Places.** The DSL keeps the place of every definition (DSL-014), as `SourceLocation`: its file, the files that imported it, and a line and column counted from 0. `Workflow` and every step type receive theirs as `$source`.
- **One runner for every step.** The workflow's `StepRunner` runs every step, of every type and at any depth: the steps of a bundle, those of a sub-workflow, which runs its own runner, and the agent's `AgentStep` and `PromptStep`. It already evaluates each step's condition, starts its span, emits its events, and finds the innermost step of a failure. A bundle runs its steps one after another, or all at once.
- **One step for every connector call of a workflow.** `ConnectorStep` resolves its `options` into the request and calls `connector.do(request)`. The only other caller is the agent, for the tools of a connector that offers them (`IToolProvider.callTool`).
- **The execution context.** An execution (EXC-003) is kept with `AsyncLocalStorage`, and a value kept under a key (EXC-006) reaches all the code the execution runs from there, as a workflow's app log level does.
- **Expressions at run time.** An engine compiles any expression, given the names it may read (`IExpressionEngine.compile`), which is what evaluating in the debugger, and a breakpoint's condition, need.
- **The telemetry handle,** `$telemetry`, which the service locator gives each instance from the provider a distribution names under `telemetry` (CORE-047), or `NOOP_TELEMETRY` without one. This proposal follows the same pattern.
- **Event subscribers** are called synchronously, in the async context of the code that emitted the event (CORE-041), so a subscriber knows where an execution was when it emitted one.
- **One process.** [The workers proposal](workers.md) has `tessere debug` run one worker. The Docker script mounts the home and working folders at the same paths in the container, and uses the host's network by default, so a script's paths and a service's ports are the same inside the container as outside.
- **The extension** finds a project's `tessere` command, or a distribution's image, for its language server ([the language-server proposal, section 6](language-server.md#6-choosing-the-distribution)).

**What stands in the way:**

- **Concurrency within an execution.** A concurrent bundle, and an agent that calls several tools in one turn, run more than one step or tool of an execution at once, while a DAP thread has one call stack.
- **Where things are.** `IExecutionContext.scope()` gives the current workflow and step, not the stack that led there. A listener's routes, calls and responders, an agent and an agent's tools don't receive their places.
- **Timeouts of Tessere's own.** An agent's run times out after 120 seconds by default. An author who paused in it for longer would find it failed on going on.
- **Secrets lose their marking.** A `%secret()%` placeholder is resolved to a plain string when the script is built, after which its value can't be told from any other. What a schema marks `sensitive` (WF-024) is left out of events by `redact`, which removes it, rather than show that it is there.
- **The clocks of other systems.** A client waiting for an answer may give up while its request is paused, and a broker delivers a message again when the listener that holds it unacknowledged loses its partition or its connection. Tessere can't stop those.

## 3. What an author gets

The examples use this script, a route whose workflow calls another service:

```
Project
  title = "Greetings"

  HttpConnector(hello)
    Config
      baseUrl = "http://localhost:8080"

  HttpListener(api)
    Config
      port = 8081

    Routes
      Route(greet)
        method = "GET"
        path = "/greet/{name}"

        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.params.name }}

            Responders
              Responder(ok)
                body = {{ workflow }}

  Workflow(greet)
    Params
      name: string

    Result
      greeting: string

      resolver = {{ ({ greeting: state.hello.data.message }) }}

    Steps
      DataStep(upper)
        resolver = {{ params.name.toUpperCase() }}

      ConnectorStep(hello)
        connector = @hello
        options
          method = "POST"
          path = "/hello"
          body
            name = {{ state.upper }}
```

With a launch configuration (section 10), F5 runs `tessere debug` on the script, with the project's own `tessere`, in a terminal, and connects to it. With a breakpoint on `Route(greet)`, `curl localhost:8081/greet/Ada` pauses there:

- **The call stack** has a thread, `GET /greet/Ada`, with one frame, `Route(greet)`.
- **The Variables view** shows `request`, with its `method`, `path`, `params`, `query`, `headers` and `body`, and `Config`, the project's config.

From there:

| Action    | Pauses at                                            | Variables                                                                   |
| --------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| Step over | `Workflow(@greet)`, the handler's call               | `request`, `session`, `vars`, and `params`: `{ name: "Ada" }`               |
| Step into | `Workflow(greet)`, the start of its run              | `params`                                                                    |
| Step over | `DataStep(upper)`                                    | `params`, and `state`: `{}`                                                 |
| Step over | `ConnectorStep(hello)`                               | `params`, and `state`: `{ upper: "ADA" }`                                   |
| Step into | `HttpConnector(hello)`, before the call, at the step | `request`: `{ method: "POST", path: "/hello", body: { name: "ADA" } }`      |
| Step over | The same call, after it                              | `response`: its `status`, `statusText`, `headers` and `data`                |
| Step out  | `Workflow(greet)`, the end of its run                | `params`, `state` and `result`                                              |
| Step out  | `Responder(ok)`, the reply                           | `request`, `session`, `vars`, `workflow`, and `response`: what will be sent |
| Continue  | The next breakpoint, or none: the reply is sent      |                                                                             |

And:

- **Evaluating.** Paused at `ConnectorStep(hello)`, `state.upper.length` in the debug console gives `3`, and hovering over `params.name` in the script shows `"Ada"`.
- **Conditions and logpoints.** A breakpoint on `Route(greet)` with the condition `request.params.name == "Bob"` pauses only for Bob. A logpoint on `ConnectorStep(hello)`, `greeting {state.upper}`, writes to the debug console without pausing.
- **Failures.** With **Failures** ticked in the Breakpoints view, a step that fails pauses where it failed, with its `error`, before the failure reaches the listener.
- **Other requests.** While `GET /greet/Ada` is paused, the service answers other requests. Those that reach a breakpoint pause too, each as a thread of its own.
- **The log.** The debug console shows the app log's records, each linked to the definition the execution was at when it was written, such as a `LogStep`.
- **Tests.** A launch configuration with `test` runs `tessere test --debug`. Breakpoints on a `Test`, its call, an `Expect` or a mock, and in the script, pause the test that reaches them.
- **A container.** A service started with `tessere debug` in a container is debugged with an attach configuration that names its port.

## 4. Threads, frames and points

What a debugger shows, in Tessere's terms:

- **A debug point** is a moment of an execution, at a definition of the script, at which a component reports what it has, such as a step about to run, with the parameters and the state. The debugger may pause there, and nowhere else: not inside an expression, and not during a connector's call. A thread that is waiting on another system pauses at its next point, once the wait is over.
- **A frame** is the part of an execution that one definition runs: an event of a listener, the run of a workflow or an agent, the steps of a bundle, the call of a connector or a model, a tool, a test. Frames nest, and the call stack shows them innermost first, each at the place of the last point it reached.
- **A thread** runs one frame after another. An execution (EXC-003) has one, named after the event that started it, such as `GET /greet/Ada`, or after its first frame, for an execution that no listener started. A frame that runs alongside its siblings, such as each step of a concurrent bundle, or each tool that an agent calls in parallel, runs on a thread of its own, which ends with it and is named after both, as `GET /greet/Ada › DataStep(rates)`. Its call stack shows the frames that hold it below its own, so that it still reads from the event.

Stepping is defined on these:

- **Step over** pauses at the next point of the same frame or, once that has ended, of the frame that holds it. It passes over the points of the frames it opens, so that on a step, it runs the step: a bundle's steps, a sub-workflow, a connector's call.
- **Step into** pauses at the next point, in whatever frame. Into a concurrent bundle, it pauses each of its steps, each on its thread.
- **Step out** pauses at the next point of a frame that holds the current one.
- **Continue** runs until a breakpoint, a pause, or a failure while **Failures** is on.
- **Pause** pauses a thread at its next point.

Each thread pauses and goes on by itself: pausing one doesn't pause the others, and stepping one runs no other thread than those it starts. A service in debug mode goes on answering the events that reach no breakpoint.

A breakpoint pauses at the points that are at its definition, and nowhere else. Some points are reached only by stepping, by pausing, or for a failure, such as the end of a workflow's run and the response to a connector's call. The call stack shows them at their frame's definition, but a breakpoint there doesn't pause at them, so that a breakpoint on a workflow pauses once for each run, at its start (section 5).

## 5. The debug points

Core defines the points of each of its interfaces that takes part in an execution (CORE-011): `IListener`, `IWorkflow`, which an agent implements too, and `IConnector`. A route, a call, a responder and a step have no Core interface (CORE-019), so their points are those of the component they belong to: a route's are its listener's, a step's its workflow's.

Each table gives, for each point, when it is reached, which definition it is at, whether a breakpoint there pauses at it, and what it exposes. A point that a breakpoint doesn't pause at is reached by stepping, by pausing, or for a failure. What a point exposes is plain data, in which a schema's `sensitive` values are masked (section 11), and the debugger shows the project's `config` beside it.

### Listeners

| Point   | When                                                                                                                                                                          | At                                                                                                                             | Breakpoint | Exposes                                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Event   | Each event a route takes, before anything of the script runs for it: validators, the session's mapping, handlers. It opens the event's frame, at the bottom of the call stack | The route                                                                                                                      | Yes        | The event, by the name the route's expressions read it as: `request`, `message`, `schedule`, `file`                                 |
| Call    | Before each workflow or agent that the listener calls for the event, once its parameters are mapped                                                                           | The call                                                                                                                       | Yes        | The execution's values (EXC-002): the event, `session`, `vars`, and what earlier calls gave, as `workflow` or `agent`; and `params` |
| Reply   | When the listener answers, before it sends                                                                                                                                    | The responder that answered, or the route, for an answer of the listener's own, such as a 400 for parameters that aren't valid | Yes        | The execution's values, and `response`: what is sent, such as the status, the headers and the body                                  |
| Failure | An expression of the listener's that fails, such as a mapping or a response's body, before the listener answers the event, or retries it, because of it                       | The definition that holds the expression                                                                                       | No         | What the point before it exposed, and `error`                                                                                       |

For a listener whose calls take the events themselves, such as the MCP listener's tools, a call's point is its event's too. A listener that doesn't answer, as those for schedules, files, Kafka and AMQP don't, has no reply point.

### Workflows

| Point   | When                                                                                                                                                                                 | At           | Breakpoint | Exposes                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ---------- | ------------------------------------------------------------------------------------------ |
| Start   | Each run, once its parameters are checked. It opens the run's frame. A run whose parameters are refused has none: the call before it shows them, and the reply after it the problems | The workflow | Yes        | `params`                                                                                   |
| Step    | Before each step runs, once its condition is known. A step whose condition is false pauses too, marked as skipped, so that stepping shows why it didn't run                          | The step     | Yes        | `params`, and `state` as the step's expressions read it: the values of the steps before it |
| Failure | A step that fails, before its failure goes on. A failure that steps holding it pass on is reported once, by the innermost                                                            | The step     | No         | `params`, `state` and `error`                                                              |
| End     | When the run ends                                                                                                                                                                    | The workflow | No         | `params`, `state` and `result`                                                             |

A bundle runs its steps in a frame of its own; a concurrent bundle runs each in a frame, and on a thread, of its own. A step that runs something else opens its frame: a `WorkflowStep` the run of its workflow, an `AgentStep` the run of its agent, a `ConnectorStep` its connector's call, and a `PromptStep` its model's call. Step into goes there, and step over doesn't.

### Agents

| Point      | When                                                                                                                                                                                         | At                               | Breakpoint | Exposes                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------- | -------------------------------------------------------------------------------------------------- |
| Start      | Each run, once its parameters are checked. It opens the run's frame                                                                                                                          | The agent                        | Yes        | `params`                                                                                           |
| Turn       | Before each call of the model                                                                                                                                                                | The agent                        | No         | `turn`, counted from 1, and `request`: the instructions, the messages so far and the tools offered |
| Reply      | When the model answers                                                                                                                                                                       | The agent                        | No         | `turn`, and `reply`: its text, the tools it asks for, why it stopped and its tokens                |
| Tool       | Before each tool that the model asks for. It opens the tool's frame, in which its workflow or agent runs, or its connector is called. Tools that run in parallel run on threads of their own | The tool, in the agent's `Tools` | Yes        | `tool`, `args` as the model gave them, and `params` as the tool receives them                      |
| Tool's end | When the tool ends                                                                                                                                                                           | The tool                         | No         | `result`, or `error`                                                                               |
| End        | When the run ends                                                                                                                                                                            | The agent                        | No         | `result` and `turns`                                                                               |

Turns are points of the run's own frame, so stepping over goes from one turn to the next, and stepping into a reply that asks for tools goes to the first of them. A model's call made by a `PromptStep` has a frame of its own, at the step, with a point before the call, exposing `request`, and one after it, exposing `reply` or `error`, as a connector's call has. Models report nothing themselves: their calls are the agent's and the prompt step's, which `@tessere/agent` defines, since `model` has no Core interface (CORE-019).

### Connectors

| Point    | When                 | At                                                                        | Breakpoint | Exposes                                       |
| -------- | -------------------- | ------------------------------------------------------------------------- | ---------- | --------------------------------------------- |
| Call     | Before the operation | The definition that makes the call: a `ConnectorStep`, or an agent's tool | No         | `request`, as the connector receives it       |
| Response | After it             | The same                                                                  | No         | `response`, or `error` for a call that failed |

The call has a frame of its own, named after the connector as the script writes it, such as `HttpConnector(hello)`. The code that makes the call reports both points, the workflow's `ConnectorStep` and the agent, so that every connector has them without code of its own. A breakpoint on the step pauses before the step, and step into goes to the call.

### Tests

A test, its call, its expectations and its mocks have no Core interface either (CORE-019): their points are those of `@tessere/test`, which runs them.

| Point  | When                                                                                   | At           | Breakpoint | Exposes                                                                                               |
| ------ | -------------------------------------------------------------------------------------- | ------------ | ---------- | ----------------------------------------------------------------------------------------------------- |
| Test   | Each test, before its call. It opens the test's frame, at the bottom of the call stack | The `Test`   | Yes        | `fixtures`                                                                                            |
| Call   | Before the test's call                                                                 | The call     | Yes        | `params`, or the `event` that a listener is given                                                     |
| Expect | Before each expectation is checked                                                     | The `Expect` | Yes        | The call's outcome, as the expectations read it, such as `result`, `state`, `error` or `reply`        |
| Mock   | When a mock answers                                                                    | The mock     | Yes        | What it was given, `request` for a connector's, `params` for a workflow's or an agent's, and `answer` |

### Where breakpoints go

A breakpoint can go on a definition of kind `route`, `call`, `responder`, `workflow`, `agent`, `step`, `test` or `mock` (CORE-019). Anywhere else, VS Code shows it as unverified, with the reason. A definition that imports put in more than one place (DSL-085) is one line in its file, and a breakpoint there pauses at each copy.

The other kinds have no points of their own: `project`, `config`, `listener`, `connector`, `handler`, `validator`, `query`, `model`, `stream`, `stream-event`, `sink`, `logger` and `suite`. They either take no part in an execution, or their part is a point of another kind: a handler's are those of its call and its responders, a validator's that of the responder that refuses, a connector's those of its caller.

### As Tessere grows

The tables above cover the kinds, the step types and the components that exist. Those added later get their points by the same rules, so that neither the session nor the extension changes for them (DBG-011):

- **A new kind** (CORE-019) is added to the kinds that breakpoints go on, with its points, or to the others, with why it has none. A kind with a Core interface has the points that interface defines (CORE-011); one without has those that the component accepting it defines, as a route has its listener's.
- **A new listener**, whatever its protocol, has the event, call, reply and failure points of the listeners' table, with its event by the name its routes' expressions read it as. One that doesn't answer has no reply point.
- **A new step type** has its step's point from the runner, as every step does. One that runs other steps opens a frame for them, as a bundle does, and one that calls something opens the call's frame, as `ConnectorStep` does.
- **New code that calls a connector or a model** for a script, such as an agent's tool, or a lock taken through a connector ([#176](https://github.com/TessereHQ/tessere/issues/176)), reports the call's points, as `ConnectorStep` does.
- **A new timeout of Tessere's own** takes its signal from `debug.timeout`, so that it doesn't count the time paused.
- **The session knows no kind and no component.** It pauses at the points it is given, and the runtime finds the places that breakpoints go on from Core's list of the kinds with points, so that a new kind changes that list and nothing else.

## 6. Core's debugging contract

Core defines what components report through, in a new module, `packages/system/core/src/Debugger.ts`. It names nothing of DAP, though its terms follow it:

```ts
// packages/system/core/src/Debugger.ts (sketch)

/**
 * What a component reports its debug points through (CORE-011). Each instance
 * that names `$debug` among its arguments gets its own. Outside debug mode it
 * is `NOOP_DEBUGGER`.
 */
export interface IDebugger {
  /** Whether the service runs in debug mode, so that a component builds what its points expose only then. */
  readonly enabled: boolean;
  /**
   * Runs `fn` in a new frame, held by the current one, which the call stack
   * shows while `fn` runs. A concurrent frame runs on a thread of its own.
   */
  frame<T>(frame: DebugFrame, fn: () => Promise<T>): Promise<T>;
  /**
   * Reports a point of the current frame. It resolves at once, unless the
   * debugger pauses there, and then when the author goes on. It never rejects.
   */
  point(point: DebugPoint): Promise<void>;
  /**
   * A signal that aborts after `ms` milliseconds of the current execution, not
   * counting the time it spends paused, for a timeout of the component's own,
   * such as an agent's run. Outside debug mode, `AbortSignal.timeout(ms)`.
   */
  timeout(ms: number): AbortSignal;
}

export type DebugFrame = {
  /** Its name in the call stack: the definition as the script writes it, such as `Route(greet)` or `Workflow(greet)`. */
  readonly name: string;
  /** For the first frame of an execution, the name of its thread: the event, such as `GET /greet/Ada`. */
  readonly thread?: string;
  /** The definition the frame runs. */
  readonly source: SourceLocation;
  /** Whether it runs alongside its siblings, on a thread of its own. */
  readonly concurrent?: boolean;
};

export type DebugPoint = {
  /**
   * The definition the point is at, where a breakpoint pauses at it, such as a
   * step. Left out for a point that no breakpoint pauses at, which is shown at
   * its frame's definition.
   */
  readonly source?: SourceLocation;
  /** What the point exposes, by name, as plain data: the debugger shows it, and evaluates expressions against it. */
  readonly values: Readonly<Record<string, unknown>>;
  /** The failure the point reports, which pauses while "Failures" is on. */
  readonly error?: unknown;
  /** Why the point is reached, when that isn't plain, such as `skipped: its condition is false`. */
  readonly note?: string;
};

/** What the shared service a distribution names under `debugger` implements. */
export interface IDebuggerProvider {
  /** The handle of one instance, by its type, id and package. */
  forComponent(component: DebugComponent): IDebugger;
  /**
   * Starts the session, when a service starts in debug mode, once it is built
   * and before its listeners start. With `wait`, it resolves once a debugger
   * has set its breakpoints.
   */
  start(service: DebugService, log: ILogger): Promise<void>;
  /** Lets every paused thread go on, and stops listening, when the service stops. */
  stop(): Promise<void>;
}

/** What the session is started with. */
export type DebugService = {
  /** The definitions that breakpoints can go on, with their kinds and places (section 5). */
  readonly places: readonly DebugPlace[];
  /** The engines that evaluate expressions, and the one used when none is named. */
  readonly engines: ExpressionEngines;
  /** The project's config, which the debugger shows beside every point. */
  readonly config: Config;
  /** The values of the script's secrets, which the session never shows (NFR-002). */
  readonly secrets: readonly string[];
  /** Where to listen, whether to wait for a debugger, and the token one must give. */
  readonly options: DebugOptions;
  /** The names and versions of the service, its distribution and Tessere's runtime (VER-007). */
  readonly versions: DebugVersions;
  /** Stops the service, for a debugger that ends it. */
  stop(): Promise<void>;
};
```

- **The handle.** The service locator gives each instance that names `$debug` its handle, from the provider's `forComponent`, while the service runs in debug mode, and `NOOP_DEBUGGER` otherwise, also in a distribution without a `debugger` (FW-019). Its `frame` only runs its function, `point` resolves at once, and `enabled` is false, so a component that checks `enabled` before it builds a point's values costs a service that isn't debugged one property read for each of its points.
- **Frames in the execution context.** The provider keeps the current frame under a key of its own (EXC-006), so that a frame reaches all the code its function runs, across `await`, and the frames of an execution's concurrent steps stay apart. This answers OQ-13's question for debugging: its context is the execution context, as the app log's level is, not a store of its own.
- **Steps report through the runner.** `IStepRunner`, which every step is given, gains `debug`, the workflow's handle, so that a step that opens a frame, as `ConnectorStep` and `PromptStep` do, reports through it. No step type takes `$debug`.
- **`RecordingDebugger`**, as `RecordingTelemetry` is for spans, keeps the frames and points it is given, in order, with their threads, and pauses at the points a test chooses until the test lets them go on, for the tests of components.

## 7. No base classes

OQ-13 asks whether an abstract base class for each kind of component should trigger its debug points (CORE-014), and says it depends on how much of debugging is independent of each component's technology. Section 5 answers that: so much that the points need no class at all.

- **Most points need no code in the component.** The calls of connectors and models are reported by the code that makes them, and every step by the workflow's runner. A new connector, model or step type has its points without a line of its own.
- **What remains depends on each component's definitions, which Core can't see.** A listener's routes, calls and responders are the listener's own (CORE-019), and what an event is differs from one protocol to the next. A base listener could only wrap `start`, which knows nothing of events.
- **The shared part is the handle**, with which a listener's points take a few lines:

```ts
// The HTTP listener, for a request that a route takes (sketch)
const frame = {
  name: `Route(${route.getId()})`,
  thread: `${request.method} ${request.path}`,
  source: route.getSource(),
};
return this.debug.frame(frame, async () => {
  if (this.debug.enabled) await this.debug.point({ source: route.getSource(), values: { request } });
  // … the validators and the session, then, for each handler's call, once its parameters are mapped:
  if (this.debug.enabled)
    await this.debug.point({ source: call.getSource(), values: { ...execution.values(), params } });
  // … and for the responder that answers:
  if (this.debug.enabled)
    await this.debug.point({ source: responder.getSource(), values: { ...execution.values(), response } });
});
```

Base classes would also tie components to a class hierarchy that Core avoids for every other contract, and make every change to them a change to each component that extends them. CORE-014 stays a MAY, which Core doesn't use for debugging.

## 8. The debug session

The session is a component, `@tessere/debugger-dap`, whose `DebugAdapter` implements `IDebuggerProvider` and speaks DAP. It reads and writes the protocol's messages itself: each is JSON after a `Content-Length` header, which takes a few dozen lines, so that it depends on nothing but Core. Microsoft's `@vscode/debugadapter` package would bring a session class of its own, built for an adapter that runs a debuggee, not one that is part of the service.

- **Connecting.** It listens on TCP, on `127.0.0.1` and port 4711, unless the command says otherwise (section 9), and accepts one debugger at a time. A connection becomes the debugger with its first request, so that a check that the port listens, which connects and closes, takes nothing; a connection that asks nothing is closed after 10 seconds, and one that asks while another debugger is connected is refused. VS Code connects to it as to a debug adapter server. A debugger sends `initialize`, then `launch` or `attach`, its breakpoints, and `configurationDone`, after which a service that waits for it starts its listeners. While `TESSERE_DEBUG_TOKEN` is set, the session answers nothing but `initialize`, `launch`, `attach` and `disconnect` until a `launch` or an `attach` gives that token as `token`.
- **What it supports**, as it tells the debugger: conditional breakpoints, hit counts, logpoints, evaluating for hovers, copying a value, `terminate`, and one exception filter, **Failures**, off by default.
- **Breakpoints** are checked against the places of section 5, by file and line. One elsewhere is unverified, with a message saying where breakpoints go. A condition is an expression, which pauses when its value is truthy; one that fails pauses, with its error, so that the author sees why. A hit count pauses from the nth time the point is reached. A logpoint writes its message, each `{expression}` in it evaluated, to the debug console, and doesn't pause.
- **Failures.** While **Failures** is on, a failure pauses at the first point that reports it, and not again at the points that pass the same failure on, such as the step whose connector's call failed.
- **Threads.** `threads` lists the threads in progress, and `thread` events say when one starts and ends. A `stopped` event names one thread, never all of them (`allThreadsStopped`), and why it paused: `breakpoint`, `step`, `exception` for a failure, or `pause`, with the note of its point.
- **The call stack** (`stackTrace`) is the thread's frames, innermost first, each at the place of the last point it reached, or at its definition before it reached one. A skipped step's frame says so.
- **Variables** (`scopes`, `variables`): each frame shows what its last point exposed, and **Config**, the project's config. Objects and lists open level by level, in pages of 100 entries.
- **Evaluating** (`evaluate`), in the debug console, in a watch or on hover: an expression is written as between `{{ }}` in a script, in the distribution's default engine, or as `(pour){{ … }}` for another. It reads the names that the frame's last point exposed, and `config`, which are the scope it is compiled with. Its value is shown as variables are.
- **Paths.** Places are given as absolute paths of the service's machine. `pathMappings` in a configuration, pairs of a `localRoot` and a `remoteRoot`, translate them both ways, for a container that holds the scripts at other paths than the editor's.
- **The app log** (OQ-22). The session subscribes to events (CORE-041), and writes those the app log would write to the debug console, from the level that `logLevel` gives in the configuration, `info` by default, or that a workflow's or a step's own `logLevel` gives (LOG-014), each with the place of the frame its execution was at, which the console links. The sinks get them as before: the debug console adds to them.
- **Ending.** `disconnect` lets every paused thread go on and clears the breakpoints. For a session that the debugger launched, it stops the service too, as `terminate` does. A service whose debugger leaves keeps running in debug mode, and waits for another. A service that stops ends the session with `terminated`.
- **Versions.** After `initialize`, a custom event, `tessere`, gives the names and versions of the service, its distribution and Tessere's runtime, for the extension's warning (VER-007).

**Time while paused.** Timeouts that Tessere enforces itself don't count the time a thread spends paused: a component that has one, such as the agent's run timeout, takes its signal from `debug.timeout`, which leaves the paused time out (DBG-016). The clocks of other systems keep running: an HTTP client may give up on a paused request, and a message from Kafka or AMQP stays unacknowledged, so that a listener that loses its partition or its connection meanwhile gets it again. The user guide says so where it explains debugging.

## 9. Starting a session

**`tessere debug`** (CLI-005) runs a script as `tessere run` does, but in debug mode, and in one process, whatever `TESSERE_WORKERS` says:

```
tessere debug --script index.tess [--root .] [--debug-host 127.0.0.1] [--debug-port 4711] [--no-wait]
```

- It validates and builds the script, and starts the session. Unless `--no-wait`, it waits for a debugger to set its breakpoints before it starts the listeners, so that an event at the start, such as a schedule that is due, doesn't go past a breakpoint.
- It writes to the system log where it waits: `Waiting for a debugger on 127.0.0.1:4711`.
- `--debug-host` other than a loopback address, without `TESSERE_DEBUG_TOKEN`, is accepted with a warning in the system log: anyone who reaches the port can run expressions in the service (section 11).
- A distribution without a `debugger` refuses to start, saying so.

**`tessere test --debug`** runs the tests of `tessere test` (TEST-014) in debug mode: one at a time, each on a thread named after it, after waiting for a debugger. `--only` chooses the tests to debug, and `--debug-host` and `--debug-port` are those of `tessere debug`.

**In a container,** the image is run with `debug` in place of `run`. On a network of its own, the container listens on its own addresses and publishes the port to the host's loopback only:

```
docker run -p 127.0.0.1:4711:4711 ghcr.io/acme/orders:1.4 debug --script /srv/app/index.tess --debug-host 0.0.0.0
```

The Docker script does this itself for `debug` and `test --debug` when `TESSERE_NETWORK` isn't `host`. In Kubernetes, `kubectl port-forward` reaches the port, as it reaches Node.js's inspector.

## 10. The VS Code extension

The extension contributes a debugger of type `tessere`, for the `tessere` language, and breakpoints in scripts (`contributes.debuggers` and `contributes.breakpoints`). A launch configuration:

```json
{
  "type": "tessere",
  "request": "launch",
  "name": "Debug the greetings",
  "script": "${workspaceFolder}/index.tess"
}
```

**Launch** takes:

- `script`: the script to run, the file open in the editor by default;
- `test`: a test file or a folder, to debug its tests with `tessere test --debug` in place of running `script`, and `only`, as `--only`;
- `root`, as `--root`; `cwd`, `env` and `envFile`, the command's working folder and environment; `args`, more arguments for the command;
- `logLevel`, the level from which the debug console shows the app log.

**Attach** takes `host`, `127.0.0.1` by default, as `tessere debug` listens, rather than `localhost`, which may resolve to `::1`, `port`, 4711 by default, `token`, best written as `${env:TESSERE_DEBUG_TOKEN}`, `pathMappings` and `logLevel`.

**How it launches.** It runs the `tessere` that the language server checks the script with: `tessere.path`, or the one the search finds, the project's own first. The Standard Distribution built into the extension is an export, which can't run a script: without a `tessere`, the launch fails, saying how to select one. With `tessere.image`, it runs the image as the Docker script does: the folder mounted at the same path, on the host's network, or with the port published to the host's loopback where that isn't available. It chooses a free port, and a token of the launch's own, unless the configuration or its environment gives `TESSERE_DEBUG_TOKEN`, so that no other program on the machine can take the session before VS Code does. It runs the command in a terminal of its own, which shows what the command writes, connects once the port accepts, and hands VS Code the address; the `launch` request gives the token. A command that ends before it listens ends the launch, with its output. When the debugging ends, the session stops the service, and the extension stops the command if it is still running a few seconds later.

**Commands.** **Tessere: Debug Script** debugs the script open in the editor, and **Tessere: Debug Tests** the test file open, or the folder's tests, each with a configuration of their own when `launch.json` has none (EXT-002).

**Trust.** VS Code doesn't debug in Restricted Mode, and the extension looks for a project's own `tessere` only in a trusted workspace ([the language-server proposal, section 12](language-server.md#12-security-and-workspace-trust)).

**Versions.** On the session's `tessere` event, the extension warns, as its language server does for an export, when the service's Tessere is of another line than its own, its major version, or its minor version before 1.0 (VER-007).

The extension gains no dependency, since VS Code speaks DAP to the session itself. What it adds, resolving configurations, launching and waiting for the port, lives in modules that Jest tests, beside the entry points that run only in VS Code.

## 11. Security

- **Off unless asked for** (DBG-008, NFR-004). Only `tessere debug` and `tessere test --debug` run in debug mode. No variable, setting or script turns it on, so an image whose command is `run`, as every distribution's is, can't be debugged without being run differently. A distribution meant only for production can leave the debugger out of its wiring altogether.
- **On the loopback interface by default.** Another address is the command's explicit choice, and a token closes the session to whoever doesn't give it (section 8). DAP isn't encrypted: across a network, an SSH tunnel or `kubectl port-forward` carries it, as they carry Node.js's inspector.
- **Expressions run in the service.** The expression engines' checks are a guard rail, not an isolation boundary (EXJS-003, OQ-2): whoever can evaluate expressions can do what an expression can, with the service's access. That is why the session listens only where it is told to, and why a token exists.
- **Secrets** (NFR-002). The builder keeps the values that `%secret()%` placeholders resolve to, and the session replaces each of them, wherever it appears in what it sends, variables, values of expressions, the debug console, with `‹secret›`, as CI systems mask secrets in their logs. A value derived from a secret, such as a part of it, isn't caught.
- **Sensitive values** (WF-024). What a schema marks `sensitive` is masked, as `‹sensitive›`, in what a point exposes, and so in what expressions read there. The debugger shows that a value is there, not what it is. `redact` gains a mask for this.
- **Nothing written down.** The session doesn't log what points expose. The debug console gets only the records that the app log writes anyway.
- **Paused executions hold what they hold,** such as a connection from a pool, or a client's request. A debugger that leaves lets them go on.

## 12. Changes to existing packages

**`@tessere/core`**

- A new module, `Debugger.ts`: the contract of section 6, `NOOP_DEBUGGER` and `isDebuggerProvider`, with tests of the no-op.
- `RecordingDebugger`, for the tests of components.
- The list of the kinds with points (section 5), from which the runtime finds the places that breakpoints go on.

**`@tessere/manifest`**

- `construct.args` and the arguments of calls accept `$debug` (CORE-020), and a manifest's `services` accept `debugger: true` (CORE-044).

**`@tessere/schema`**

- `redact` masks, instead of removing, when asked to.

**`@tessere/runtime`**

- `ServiceLocator` reads `debugger` from a service definition and checks it, and gives each instance that names `$debug` its handle, or the no-op outside debug mode.
- `Builder` keeps the values of `%secret()%` placeholders.
- `Runtime` starts a service in debug mode when asked: it finds the places of section 5 in the service model, starts the provider after the build and before the listeners, waiting for a debugger if asked to, adds it to the event subscribers, and stops it first when the service stops. `tessere test` does the same, with the test files' places.

**`@tessere/distro`**

- `tessere debug`, and `--debug`, `--debug-host` and `--debug-port` for `tessere test`, each in one process.
- `tessere-distro update` names a service declared with `debugger: true` under `debugger`, unless another is named there.

**`@tessere/workflow`**

- `Workflow` takes `$debug`. `StepRunner` reports a run's start and end, its steps and their failures, and opens the frames of bundles, a concurrent bundle's on threads of their own. `IStepRunner` gains `debug`. `ConnectorStep` reports its call's points.

**`@tessere/agent`**

- `Agent` takes `$debug` and `$source`, and the calls of its tools `$source`. It reports its points, and its run's timeout comes from `debug.timeout`. `PromptStep` reports its model's call.

**The listeners**

- Each takes `$debug`. Its types of kinds `route`, `call` and `responder` take `$source` and give it with `getSource()`. It reports its event, call, reply and failure points. The OpenAPI listener's come from the HTTP listener it is built on, with its own definitions' places.

**`@tessere/test`**

- The points of tests, their calls, their expectations and mocks, and one test at a time in debug mode.

**Connectors, models, sinks, the logger, `project` and `config`**

- No code. Each SPEC's debugging section says why it has no points of its own (DBG-011).
- A connector's `getType()` gives its type as scripts write it, such as `HttpConnector`, since the frame of its call is named after it. Only that frame reads it.

**`@tessere/debugger-dap`**, new

- The session of section 8, with a README, a SPEC, a manifest that declares its `DebugAdapter` among its `services` with `debugger: true`, and the LICENSE.

**`@tessere/tessere`**

- Depends on `@tessere/debugger-dap`, and names its `DebugAdapter` under `debugger` in `services.yaml`. The Docker script publishes the debug port for `debug` when the container has a network of its own.

**`@tessere/framework`**

- Unchanged. A service defined in code gets the no-op, since its definitions have no place in a script ([OQ-16](../../SPEC.md#oq-16-the-dsl-and-cli-as-system-packages), [#102](https://github.com/TessereHQ/tessere/issues/102), after 1.0).

**`packages/vscode`**

- The debugger of section 10.

## 13. Testing

- **Each component,** with `RecordingDebugger`: which frames and points it reports, in which order, on which threads, with which values, masked where a schema says so; that a paused point holds its own execution and no other; and that it builds nothing while `enabled` is false. For the workflow: every step type, bundles one after another and at once, sub-workflows, a skipped step, a failure reported once by its innermost step, a connector's call. For the agent: its turns, tools in parallel, a timeout that doesn't count the time paused. For each listener: its event, call, reply and failure.
- **The session,** with a DAP client of the test's own, over a socket, against handles that the test drives (NFR-017): initializing and attaching, breakpoints and where they go, conditions, hit counts, logpoints, failures, stepping over, into and out across frames and threads, concurrent threads, evaluating, masking, paths, the token, one debugger at a time, leaving and ending.
- **The runtime and the command:** the handle and the no-op, the places, waiting for the breakpoints, one process, a distribution without a debugger, `tessere test --debug`.
- **End to end,** in `packages/qa` (NFR-019): a script with a route, a workflow with a concurrent bundle, a sub-workflow, a connector step against a stand-in server of the test's own, and an agent with a scripted model, debugged by a DAP client: breakpoints, stepping, variables, evaluating, a failure, masked secrets.
- **The extension:** resolving configurations, the command it runs, waiting for the port, path mappings and the version warning, in modules that Jest tests.

## 14. Alternatives considered

- **The adapter in the extension,** speaking a protocol of Tessere's own to the service, as VS Code's JavaScript debugger speaks the Chrome DevTools Protocol to Node.js. That is two protocols to keep in step, and every editor would need Tessere's adapter. With DAP in the service, as DBG-012 already asks, other editors with a DAP client, such as Neovim's, connect to it too, which is a step towards the editor-independent design that section 2.4 of the specification leaves for v2.
- **Node.js's own debugger.** Tessere doesn't compile scripts to JavaScript: steps are definitions that the runtime runs, and stepping in Node.js would step through the runtime's code, not the script's.
- **Base classes** for each kind of component (CORE-014): section 7.
- **Connectors and models reporting their own calls.** Ten connectors and three models would repeat the same lines, while the place of a call is its caller's anyway, and the caller has the request as the script wrote it. A connector may report more within a call later, such as each retry (section 16).
- **Pausing every thread** when one pauses. Simpler to explain, but a service being debugged would stop answering health checks and other requests, and their timeouts would fire, so debugging a busy test environment would break it.
- **A variable that turns debug mode on,** for `tessere run`. Convenient in a container, but an environment is easily changed unnoticed, and DBG-008 asks for an explicit choice: a command of its own can't be turned on by accident.
- **A field in manifests for the types that have points.** The kinds say it already: a component whose types are of a kind with points must report them (DBG-011).

## 15. Phases

| Phase                  | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Workflows over HTTP | Core's contract, the no-op and `RecordingDebugger`; `$debug`, `debugger`, the places and the secrets in the runtime; `@tessere/debugger-dap` with breakpoints and their conditions, stepping, variables, evaluating, failures, masking and the token; `tessere debug`; the points of workflows, steps, bundles, sub-workflows and connector calls, and of the HTTP listener; the extension's launch and attach; the Standard Distribution; the end-to-end test; the docs |
| 2. Every component     | The agent and the prompt step; the other listeners; `tessere test --debug` and the points of tests; hit counts and logpoints; the app log in the debug console (OQ-22); the Docker script; the extension's commands                                                                                                                                                                                                                                                      |
| Later                  | Replaying an execution from a snapshot (DBG-009), once executions are durable ([#142](https://github.com/TessereHQ/tessere/issues/142)); services defined in code (#102); the questions of section 16                                                                                                                                                                                                                                                                    |

Phase 1 is useful on its own: most services are HTTP routes whose workflows call connectors.

## 16. Open questions

- **The port.** 4711 is the port of DAP's own examples. Is another less likely to be taken?
- **The token.** Should a session on an address other than loopback require one, rather than warn without it? In a container on a network of its own, the session listens on all the container's addresses, though the port is published to the host's loopback only.
- **Breakpoints on a connector's definition,** pausing at every call of it, from any step or tool. The session would find a connector's definition by its id.
- **Breakpoints on a listener's definition,** pausing at each of its events.
- **Changing values while paused,** such as a parameter or a step's value, as DAP's `setVariable` allows.
- **A connector's own points within a call,** such as the request the HTTP connector sends, after its `baseUrl` and headers, and each retry. Related: what the HTTP connector sends in tests ([OQ-52](../../SPEC.md#oq-52-what-the-http-connector-sends)).
- **The clocks of other systems.** Should the Kafka and AMQP listeners stop consuming while one of their messages is paused? Both read on, so a Kafka consumer stays in its group, but other messages run meanwhile, and a rebalance gives the paused message to another member.
- **Reloading a script while debugging** (CLI-009, OQ-8).
- **Several processes.** Is a session for each worker ever worth it, or is one process always enough to debug?
- **`config` beside every point.** Secrets are masked by value only, so a value derived from one shows. Should **Config** be left out, and only expressions read it?
- **For each and Branch** ([#145](https://github.com/TessereHQ/tessere/issues/145)): the frames they open, such as one for each item of a For each, named after its index, and whether the steps a Branch chooses run in a frame of their own.
- **Try/Catch** ([#143](https://github.com/TessereHQ/tessere/issues/143)): whether **Failures** pauses at a failure that a Catch handles, or only at one that reaches the listener, as a debugger's filters for caught and uncaught exceptions do. As section 8 has it, **Failures** pauses at every failure, at its first point, before a Catch could handle it.

## 17. Accepting the proposal

If the proposal is accepted:

- **Section 2.4 of the specification**: CORE-011 points to the debug points in the core SPEC's section 5, and says that a breakpoint goes on a definition of a kind with points. **CORE-014** says that Core provides no base classes for debugging (section 7).
- **Section 4.3** gains **FW-019** (MUST): the runtime gives each instance that names `$debug` a handle from the distribution's `debugger` while the service runs in debug mode, and the no-op otherwise.
- **Section 4.6**: **DBG-012** says that the session is a component that the distribution wires as its `debugger`, and that it speaks DAP over TCP. **DBG-008** says that only `tessere debug` and `tessere test --debug` run in debug mode, on the loopback interface unless told otherwise. New: **DBG-013** (MUST), threads, frames and stepping, each thread pausing by itself (section 4); **DBG-014** (MUST), secrets and sensitive values masked (section 11); **DBG-015** (MUST), one process; **DBG-016** (SHOULD), Tessere's own timeouts don't count the time paused; **DBG-017** (SHOULD), the app log in the debug console; **DBG-018** (SHOULD), a token.
- **Section 5.3**: **CLI-005** gains its options, and CLI-004 points to `--debug` (TEST-014).
- **Section 6.2**: DBG-001 to DBG-007 point to the vscode SPEC's section 1, and EXT-002 names the commands.
- **OQ-13** is resolved for debugging and the execution context; **OQ-22** is resolved; OQ-16's question about services defined in code stays open.
- **Appendix C** names the session's address and the masking.
- **The roadmap**: P2's debugging becomes the phases of section 15.
- **The glossary** gains **Frame** and **Thread**, and **Debug session** says that it is a component.
- **[The core SPEC](../../packages/system/core/SPEC.md)**: section 5 holds the points of section 5, with the rules of "As Tessere grows" and the list of the kinds with points; section 6 holds the contract, as **CORE-049** (MUST); section 8 gains **CORE-050** (MUST): a service definition MAY name its debugger under `debugger`, which MUST implement `IDebuggerProvider`.
- **[The manifest SPEC](../../packages/system/manifest/SPEC.md)**: CORE-020 gains `$debug`, and CORE-044 `debugger: true`.
- **[The components SPEC](../../packages/components/SPEC.md#naming)**: the table of names gains `debugger-<type>`.
- **Every component's SPEC**: its debugging section says which points it reports and how, or why it has none (DBG-011), and the component leaves the exemptions of the `specs` step of `npm run lint`. The workflow's meets WF-040.
- **[The test SPEC](../../packages/components/test/SPEC.md)**: section 3, and TEST-014 gains `--debug`.
- **[The distro SPEC](../../packages/distro/SPEC.md)**: `tessere debug` and `tessere test --debug`.
- **[The vscode SPEC](../../packages/vscode/SPEC.md)**: section 1.
- **A new SPEC** for `@tessere/debugger-dap`.
- **Open questions:** the questions of section 16 become open questions of the specification.
