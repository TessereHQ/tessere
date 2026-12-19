# @tessere/core specification

This document specifies `@tessere/core` in detail. It is part of the Tessere specification: read [section 2 of the top-level SPEC.md](../../../SPEC.md#2-system) first, which explains the System that Core belongs to, Core's role in it, and the rules that apply to it. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> This document is a skeleton. The interfaces will be specified here as they are designed.

## 1. Component contract

Every component exposes an id, a description, a type and its configuration (CORE-001), as `IConnector` and `IListener` already do through `getId()`, `getDescription()`, `getType()` and `getConfig()`. Configuration is a `Config`, currently `Record<string, unknown>`. Each component type publishes its configuration schema (CORE-006) in its package's component manifest ([manifest SPEC](../manifest/SPEC.md)).

Every component type has a kind, such as `listener` or `connector`, which its manifest declares:

- **CORE-019** (MUST) Core MUST define the set of kinds. Component slots and references refer to kinds, so that, for example, `Connectors` accepts every connector type in the distribution. The initial kinds are `service`, `config`, `connector`, `listener`, `route`, `handler`, `call`, `validator`, `responder`, `workflow`, `step`, `sink` and `logger`; for agents, `model` and `agent`; for following a run (CORE-043), `stream` and `stream-event`; for the statements a connector holds, `query`; for testing scripts (TEST-001), `suite`, `test` and `mock`; for the cases of a switch step, `case`; and for command-line apps (CORE-052), `app`, the root of one, `command` and `parameter`. A kind MUST have a Core interface, which the type's export implements, only if the interface applies to every component of that kind, as `IListener` does to every listener and `IConnector` to every connector. A kind whose contract belongs to the components that use it, such as `route`, `handler`, `validator` and `responder`, whose shape depends on the listener, MUST NOT have a Core interface: each component that accepts it declares the interface it needs, even if other components declare a similar one. So `model` has none: its contract, `IModel`, is `@tessere/agent`'s, whose agents and prompt steps use models. Nor has `query`: a query's contract is that of the connector that holds it, as a route's is its listener's. Nor have `suite`, `test` and `mock`: their contracts are `@tessere/test`'s, which runs a script's tests (TEST-007). Nor has `case`: a case's contract is that of the switch step that holds it, `@tessere/workflow`'s. Nor have `command` and `parameter`: their contracts are `@tessere/app`'s, whose apps hold them, as a route's is its listener's; an app's outputs are of kind `responder`. An `agent`'s Core interface is `IWorkflow`, since to the runtime an agent is a workflow. A `stream`, the block in which a script says what a client that follows a run sees, such as an HTTP listener's `Stream`, and a `stream-event`, one of its events in the script's own form, have no interface to implement: every listener that lets a client follow a run exports Core's own classes for them, `ProgressOptions` and `ProgressEventForm` (CORE-043), so that they mean the same in each.

The root of a script is a component too:

- **CORE-038** (MUST) The instance built from a script's root block MUST implement `IService` or `IApp`, so that the runtime can run any root type a distribution names (CORE-023). Both extend `IRoot`: its name, its global config (`getConfig`), and its connectors and workflows, with `getWorkflow(id)` finding a workflow, or an agent, by id. A service adds its listeners, and runs until it is stopped; it holds its components, and the runtime starts and stops them (FW-005). An app adds `run`, and runs once for each command line (CORE-052). `isService` and `isApp` tell them apart.
- **CORE-052** (MUST) Core MUST define `IApp`, the root of a command-line app. `run(context, invocation)` MUST run one command line: given the `ListenerContext` that a listener is started with (LSN-001), and an `Invocation`, the line's arguments, without the program and what runs it, and the streams the app writes to, `stdout` and `stderr`, it MUST resolve with the exit code. A stream is anything with `write(text)`, and may say whether it is a terminal with `isTTY`, so that Core needs no Node.js types, and an app can write to streams other than the process's, as a test's. `run` MUST NOT reject for anything the line or the script does: it writes what went wrong, and gives an exit code that says so. For a line that `answersWithoutCommand` of `@tessere/cli` holds (CLI-016), such as `--help`, `-v` or an empty line, `run` MUST NOT run a command, nor use the app's connectors, models, workflows, agents or `Logger`, since the runtime answers such a line, when the app's `Config` can't be evaluated, with an app built without them and with only the keys of the `Config` that can be (`Runtime.invoke`): an app that gives such a directive a meaning of its own, such as `-v` for more output, would otherwise run a command without what it needs.

## 2. Workflow contract

The workflow contract defines only how a workflow is started and what it returns, because that is what listeners and the runtime rely on:

- **`IWorkflow`**: a workflow with an id and a description. `run(params, config)` runs it once and returns its result. `config` is the service's global config, which every expression in the workflow reads (DSL-103). `getSignature()` gives its id, its description, the schemas (`Schema`, SCH-001) of its parameters and its result, and the formats of the distribution they may name (`WorkflowSignature`), so that a component can describe it to others, such as an agent offering it to a model as a tool (AGT-010) or a listener offering it over MCP (LMCP-002).
- **`WorkflowResolver`**: the function the runtime gives a listener at start-up. Given a workflow id and parameters, it runs the workflow and returns its result (CORE-009).
- **`WorkflowParamsError`**: thrown when the parameters are not valid (WF-002), with its `problems`: the problems their schema finds (SCH-030), or each rule that doesn't hold, as `{ rule, path, error }` (WF-045), so that a listener can report what is wrong with the parameters its script mapped (LSN-009).

Steps and the state of an execution are not part of Core (CORE-019): they belong to the workflow implementation, which defines them in its own package. Execution semantics, step types, error handling and durability are specified by the workflow component ([packages/components/workflow/SPEC.md](../../components/workflow/SPEC.md)).

## 3. Listener, session and connector contracts

- **`IListener`** is started with `start(context)` and stopped with `stop()`. Between the two, it receives events and starts workflows, as described in the [request flow](../../../SPEC.md#23-request-flow). The runtime starts a service's listeners (FW-005), each with a **`ListenerContext`**: `workflowResolver`; `config`, the service's global config, which every expression the listener evaluates reads as `config` (DSL-103); and `execute`, with which the listener handles each event in an execution of its own (EXC-003).
- **`IInjectable`** is what a listener that can be given one event to handle implements beside `IListener`, as a test gives it one (CORE-048), and what a command of an app implements, given a command line (APP-017): `inject(context, event)`, with `isInjectable`, which tells whether a value is one.
- **`IExecutionContext`** is what a component reads the execution of the running code through: its session, its values and its scope, which the runtime keeps and starts ([SPEC, Execution context](../../../SPEC.md#execution-context)). A component receives it as `$context` (CORE-020).
- **`IConnector`** performs one operation against another system per `do(request)` call and returns a response. Its type arguments are the request and the response of its connector type, as in `IConnector<HttpConnectorRequest, HttpConnectorResponse>`, while code that calls any connector, such as a `ConnectorStep`, uses `IConnector`, whose request and response are `unknown` (`ConnectorRequest`, `ConnectorResponse`), and through which every connector can be used (CORE-007). One that holds something between calls, such as a session, implements `close()`, which the runtime calls when the service stops (CONN-005). What a step gives a connector is declared by the connector's type, as `request` in its manifest (CONN-008), and a step may refer to a query of a Postgres connector with a reference of the kind `query` (CORE-019).
- **`IToolProvider`** is what a connector whose system offers tools, such as an MCP server, implements beside `IConnector`, so that agents offer the tools to their models: `listTools(signal)` and `callTool(name, args, signal)`, with `ProvidedTool` and `ProvidedToolResult`, free of any protocol's types. `isToolProvider` tells whether a value is one. It comes with [the draft proposal for the MCP connector](../../../docs/proposals/mcp-connector.md).

Requirements:

- **CORE-042** (MUST) Core MUST define the execution context contracts: the session (`Session`: its `id` and, beside it, its attributes, EXC-001); the values of an execution (`ExecutionValues`, and `EXECUTION_VALUES`, the names every execution has: `config`, `session`, `workflow`, `agent` and `vars`, EXC-002); where the running code is in its execution (`ExecutionScope`: the workflow and step ids, EXC-005); the key a component keeps a value under for the code it runs (`ScopeKey<T>`, EXC-006), which says whether its value is carried into the executions that code starts; what components read and scope executions through (`IExecutionContext`: `session`, `values`, `scope`, `get`, `within` and `withValue`, EXC-002), which cannot start an execution or set its values; and the starter the runtime gives listeners (`ExecutionStarter`, with `ExecutionInput` and `Execution`, through which the listener that started an execution sets its values, EXC-003). These contracts MUST NOT depend on the logger, or on any other component.
- **CORE-048** (MUST) Core MUST define `IInjectable`, the contract of a listener that can be given one event to handle, rather than receive it, such as an event a test describes (TEST-007), and of a command of an app, whose event is a command line (APP-017). `inject(context, event)`, given what the listener would be started with (LSN-001), MUST handle the event as the listener handles one it receives, in an execution of its own (LSN-007), without the listener being started, and MUST give back what it would have sent: for a protocol that answers, the reply, and otherwise how the handling ended. It MUST fail for an event the listener can't handle, such as a time its schedule is not due at. A listener type or a command type that implements it MUST declare the shape of the event in its manifest, as `inject.event` (CORE-016), and MAY declare that of what it gives back, as `inject.reply`.
- **CORE-007** (SHOULD) Request and response types for connectors SHOULD be specific to each connector type rather than `unknown`, while still being usable through the generic `IConnector` contract. A connector type meets it for code with the type arguments of the `IConnector` it implements, and for scripts with the request its manifest declares (CONN-008).

## 4. Errors, logging and events

- **CORE-004** (MUST) Errors raised by components for expected failure cases MUST extend `DomainError`, carry a stable machine-readable code, and be distinguishable from programming errors so that workflows can handle them (WF-030).
- **CORE-005** (MUST) Components MUST write to the system log through `ILogger`, never directly to the console, and MUST NOT write to the app log themselves: they emit events (CORE-040), which the logger writes as app records (LOG-021). Expensive log events SHOULD be passed as a `LogFactory` so they are built only when the level is enabled.
- **CORE-034** (MUST) Core MUST define the logging contracts that the logger and log sinks share ([logger SPEC](../../components/logger/SPEC.md)): the log record (`LogRecord`), with its level (`LogLevel`), its stream (`LogStream`: `system` or `app`), the component that wrote it, and the session and workflow it belongs to (LOG-003); the key under which a workflow or step sets the minimum level of the app log for the code it runs (`APP_LOG_LEVEL`, LOG-014, EXC-006); and the sink interface (`ILogSink`), whose batches hold each record with what its stream's layout gave for it (`LogEntry`, LOG-029, LOG-033), which is the record itself, the same object, for a stream without a layout, and with why the layout failed, as `layoutFailed`, for one whose layout failed (LOG-032), whose `flush` takes a signal that aborts at the logger's deadline (LOG-012), and whose optional `stats` gives what a sink holds and has dropped (`LogSinkStats`, LOG-037). These contracts MUST NOT depend on OpenTelemetry (LOG-018).

- **CORE-040** (MUST) Core MUST define the event contracts that components, the runtime and subscribers share ([logger SPEC, section 6](../../components/logger/SPEC.md#6-events)):
  - `ComponentEvent`: one occurrence, with its `name`, the `type` that declared it, the id of the `component` that emitted it, its `level`, its `message` and its `data`.
  - `IEventEmitter`: what a component emits through. `emit(name, data)` emits an event its type declares (CORE-039). An emitter belongs to one instance, so a component never passes its own type or id, nor the event's level. Nor does it pass the event's message, unless its type declares the message as a run-time value, as a log step's is (CORE-039): it then evaluates the message and passes it with `emit(name, data, message)`.
  - `IEventSubscriber`: what receives events. `receive(event)` is called once for every event emitted in the service.

  These contracts MUST NOT depend on the logger: an event says what happened, and a subscriber decides what to do with it. They replace `EventDispatcher`, `AbstractEventEmitter`, `Event`, `SysEvent` and `AppEvent` of the earlier design, which MUST be removed.

- **CORE-043** (MUST) Core MUST define the progress contracts, through which a client follows a run (RSP-004), so that the listener that sets a channel and the workflows, agents and runtime that report to it need not depend on each other:
  - `IProgress`: what a listener gives the code of a call, under the key `PROGRESS` (EXC-006). A workflow or agent calls `started(id)` once it has accepted its parameters, which gives the `ProgressRun` it reports its text with; an agent calls `text`, `partial` and `retry`. The runtime's emitter asks `accepts(name, scope)` and gives `event(...)` a `ProgressEvent`, with a copy of its data and its public part (FW-012). Its `signal` is aborted when nobody follows the run any more.
  - `ProgressOptions` and `ProgressEventForm`: what a client may see, as the script says it in a listener's `Stream` or `Progress` block, and an event in the script's own form (its `Event` blocks). `matchesEvent` matches a name against one with a `*` for a word.
  - `ProgressChannel`: the part of a channel that every protocol shares: which runs and events reach the client, by the call's options (the call's own, or with `nested` those of the runs it calls; a nested agent's text only with `nestedText`), in which form, and in the order they happened. A listener extends it with how its protocol sends them.

## 5. Debugging

Each kind of component and definition has the debug points that its Core interface, or else the component that accepts it, defines, and what each exposes (CORE-011, DBG-011). This section holds them, the contract components report them through (CORE-049), and the rules for the kinds, the step types and the components added later, from [the debugging proposal](../../../docs/proposals/debugging.md). The contract names nothing of the Debug Adapter Protocol, so that components report their points without depending on it, and no base class implements it (CORE-014): few places report points, and those that do report them through a handle.

### The debug points

Core defines the points of each of its interfaces that takes part in an execution: `IListener`, `IWorkflow`, which an agent implements too, and `IConnector`. A route, a call, a responder and a step have no Core interface (CORE-019), so their points are those of the component they belong to: a route's are its listener's, a step's its workflow's.

Each table gives, for each point, when it is reached, which definition it is at, whether a breakpoint there pauses at it, and what it exposes. A point that a breakpoint doesn't pause at is reached by stepping, by pausing, or for a failure. What a point exposes is plain data, in which a schema's `sensitive` values are masked, and the debugger shows the service's `config` beside it.

**Listeners.**

| Point   | When                                                                                                                                                                          | At                                                                                                                             | Breakpoint | Exposes                                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Event   | Each event a route takes, before anything of the script runs for it: validators, the session's mapping, handlers. It opens the event's frame, at the bottom of the call stack | The route                                                                                                                      | Yes        | The event, by the name the route's expressions read it as: `request`, `message`, `schedule`, `file`                                 |
| Call    | Before each workflow or agent that the listener calls for the event, once its parameters are mapped                                                                           | The call                                                                                                                       | Yes        | The execution's values (EXC-002): the event, `session`, `vars`, and what earlier calls gave, as `workflow` or `agent`; and `params` |
| Reply   | When the listener answers, before it sends                                                                                                                                    | The responder that answered, or the route, for an answer of the listener's own, such as a 400 for parameters that aren't valid | Yes        | The execution's values, and `response`: what is sent, such as the status, the headers and the body                                  |
| Failure | An expression of the listener's that fails, such as a mapping or a response's body, before the listener answers the event, or retries it, because of it                       | The definition that holds the expression                                                                                       | No         | What the point before it exposed, and `error`                                                                                       |

For a listener whose calls take the events themselves, such as the MCP listener's tools, a call's point is its event's too. A listener that doesn't answer, as those for schedules, files, Kafka and AMQP don't, has no reply point.

**Apps.** A command of an app (CORE-052) is where a run starts, as a route is, and reports the same points: its event at the command, for each command line that runs it, exposing `command`; its call; its reply at the output it writes, or at the command when none is written or the default is, exposing what is written, `stdout`, `stderr` and the `exitCode`; and a failure at its call. [The app SPEC](../../components/app/SPEC.md#4-debugging) gives them in full.

**Workflows.**

| Point   | When                                                                                                                                                                                 | At           | Breakpoint | Exposes                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ---------- | ------------------------------------------------------------------------------------------ |
| Start   | Each run, once its parameters are checked. It opens the run's frame. A run whose parameters are refused has none: the call before it shows them, and the reply after it the problems | The workflow | Yes        | `params`                                                                                   |
| Step    | Before each step runs, once its condition is known. A step whose condition is false pauses too, marked as skipped, so that stepping shows why it didn't run                          | The step     | Yes        | `params`, and `state` as the step's expressions read it: the values of the steps before it |
| Failure | A step that fails, before its failure goes on. A failure that steps holding it pass on is reported once, by the innermost                                                            | The step     | No         | `params`, `state` and `error`                                                              |
| End     | When the run ends                                                                                                                                                                    | The workflow | No         | `params`, `state` and `result`, or, for a run that failed, the `state` it had and `error`  |

A bundle runs its steps in a frame of its own; a concurrent bundle runs each in a frame, and on a thread, of its own. A step that runs something else opens its frame: a `WorkflowStep` the run of its workflow, an `AgentStep` the run of its agent, a `ConnectorStep` its connector's call, and a `PromptStep` its model's call. Step into goes there, and step over doesn't.

**Agents.**

| Point      | When                                                                                                                                                                                         | At                               | Breakpoint | Exposes                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------- | -------------------------------------------------------------------------------------------------- |
| Start      | Each run, once its parameters are checked. It opens the run's frame                                                                                                                          | The agent                        | Yes        | `params`                                                                                           |
| Turn       | Before each call of the model                                                                                                                                                                | The agent                        | No         | `turn`, counted from 1, and `request`: the instructions, the messages so far and the tools offered |
| Reply      | When the model answers                                                                                                                                                                       | The agent                        | No         | `turn`, and `reply`: its text, the tools it asks for, why it stopped and its tokens                |
| Tool       | Before each tool that the model asks for. It opens the tool's frame, in which its workflow or agent runs, or its connector is called. Tools that run in parallel run on threads of their own | The tool, in the agent's `Tools` | Yes        | `tool`, `args` as the model gave them, and `params` as the tool receives them                      |
| Tool's end | When the tool ends                                                                                                                                                                           | The tool                         | No         | `result`, or `error`                                                                               |
| End        | When the run ends                                                                                                                                                                            | The agent                        | No         | `result` and `turns`                                                                               |

Turns are points of the run's own frame, so stepping over goes from one turn to the next, and stepping into a reply that asks for tools goes to the first of them. A model's call made by a `PromptStep` has a frame of its own, at the step, with a point before the call, exposing `request`, and one after it, exposing `reply` or `error`, as a connector's call has. Models report nothing themselves: their calls are the agent's and the prompt step's, which `@tessere/agent` defines, since `model` has no Core interface (CORE-019).

**Connectors.**

| Point    | When                 | At                                                                        | Breakpoint | Exposes                                       |
| -------- | -------------------- | ------------------------------------------------------------------------- | ---------- | --------------------------------------------- |
| Call     | Before the operation | The definition that makes the call: a `ConnectorStep`, or an agent's tool | No         | `request`, as the connector receives it       |
| Response | After it             | The same                                                                  | No         | `response`, or `error` for a call that failed |

The call has a frame of its own, named after the connector as the script writes it, such as `HttpConnector(hello)`. The code that makes the call reports both points, the workflow's `ConnectorStep` and the agent, so that every connector has them without code of its own. A breakpoint on the step pauses before the step, and step into goes to the call.

**Tests.** A test, its call, its expectations and its mocks have no Core interface either (CORE-019): their points are those of `@tessere/test`, which runs them ([the test SPEC](../../components/test/SPEC.md#3-debugging)).

| Point  | When                                                                                   | At                                                   | Breakpoint | Exposes                                                                                              |
| ------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| Test   | Each test, before its call. It opens the test's frame, at the bottom of the call stack | The `Test`                                           | Yes        | `fixtures`                                                                                           |
| Call   | Before the test's call                                                                 | The call                                             | Yes        | `params`, or the `event` that a listener is given                                                    |
| Expect | Before each expectation is checked                                                     | The `Expect`                                         | Yes        | The call's outcome, as the expectations read it, such as `result`, `state`, `error` or `reply`       |
| Check  | Before each of an expectation's checks                                                 | The `Check`                                          | Yes        | The same                                                                                             |
| Mock   | When a mock is asked                                                                   | The mock                                             | Yes        | What it was given, `request` for a connector's or a model's, `params` for a workflow's or an agent's |
| Answer | When a mock answers, or can't                                                          | The call or the reply that answers, or else the mock | Yes        | What it was given, and its `answer`, or the `error` it gives                                         |

**Where breakpoints go.** A breakpoint can go on a definition of kind `route`, `call`, `responder`, `workflow`, `agent`, `step`, `test` or `mock` (`BREAKPOINT_KINDS`). Anywhere else, the debugger shows it as unverified, with the reason. A definition that imports put in more than one place (DSL-085) is one line in its file, and a breakpoint there pauses at each copy. The other kinds have no points of their own: `service`, `config`, `listener`, `connector`, `handler`, `validator`, `query`, `model`, `stream`, `stream-event`, `sink`, `logger`, `suite` and `case`. They either take no part in an execution, or their part is a point of another kind: a handler's are those of its call and its responders, a validator's that of the responder that refuses, a connector's those of its caller, a case's those of its switch and of its step.

### The contract

- **CORE-049** (MUST) Core MUST define the debugging contract, in [src/Debugger.ts](src/Debugger.ts), through which components report their frames and points: the handle, `IDebugger`, with `DebugFrame` and `DebugPoint`; the session, `IDebuggerProvider`, with what it is given; `BREAKPOINT_KINDS`; the masks; and `NOOP_DEBUGGER`. It MUST name nothing of the Debug Adapter Protocol, or of any debugger, so that components report their points without depending on one.

- **`IDebugger`**, the handle each component instance gets as `$debug` (FW-019): `frame(frame, fn)` runs `fn` in a frame of the call stack, held by the current one, until `fn` settles; `point(point)` reports a point of the current frame, and resolves at once, unless the debugger pauses there, and then when the author goes on, and never rejects; `timeout(ms)` gives a signal that aborts after `ms` milliseconds of the execution's time, not counting the time it spends paused (DBG-016), for a timeout of the component's own; and `enabled` says whether the service runs in debug mode, so that a component builds what a point exposes only then.
- **`DebugFrame`**: its `name` in the call stack, the definition as the script writes it, as `debugName(type, id)` gives it, such as `Route(greet)`; for the first frame of an execution, `thread`, the event that started it, such as `GET /greet/Ada`; its `source`, the definition it runs; and `concurrent`, for a frame that runs alongside its siblings, on a thread of its own.
- **`DebugPoint`**: its `name`, such as `step` or `call`; its `source`, the definition a breakpoint pauses it at, left out for a point that only stepping reaches; its `values`, what it exposes, by the names the definition's expressions read them as, as plain data; its `error`, for a point that reports a failure; and its `note`, why it is reached when that isn't plain, such as `skipped: its condition is false`.
- **`IDebuggerProvider`**, what the shared service a distribution names under `debugger` implements (CORE-050, `isDebuggerProvider` tells one): `forComponent`, the handle of an instance, by its type, id and package; `start`, once a service in debug mode is built and before its listeners start, with a `DebugService`: the `DebugPlace`s of its definitions that breakpoints go on, of the kinds in `BREAKPOINT_KINDS`, its expression engines, its config and the values of its secrets, which the session reads when it needs them, since a run of tests has them for each test, its `DebugOptions` (where to listen, whether to wait for a debugger, and the token one must give), its `DebugVersions` (VER-007), and `stop`, which stops the service for a debugger that ends it; and `stop`, when the service stops. A provider that also implements `IEventSubscriber` (CORE-041) gets the events of a service in debug mode, as the subscribers the service definition names do, for its debug console (DBG-017).
- **Masks.** A component shows a value that a schema marks `sensitive` as `SENSITIVE_MASK`, `‹sensitive›`, in what its points expose (WF-024), and the session shows the value of a secret as `SECRET_MASK`, `‹secret›`, wherever it appears (NFR-002).
- **`NOOP_DEBUGGER`** is the handle outside debug mode, also in a distribution without a debugger: `frame` only runs its function, `point` resolves at once, `timeout` is `AbortSignal.timeout`, and `enabled` is false, so a component that checks `enabled` before it builds a point's values costs a service that isn't debugged one property read for each point.
- **`RecordingDebugger`** keeps the frames and points it is given, in order, with their threads, for the tests of components, and pauses at the points a test chooses until the test lets them go on. Its `handle(type, id)` is the handle of one component.

A provider keeps the current frame in the execution context, under a key of its own (EXC-006), so that a frame reaches all the code its function runs, across `await`, and the frames of an execution's concurrent work stay apart. A frame is opened inside an execution, or around the executions its code starts, as a test's is around the one its call starts: the key is carried into them (`ScopeKey`'s `carried`), so that what they run is in the frame, on its thread. Steps report through their runner: `IStepRunner`, which every step is given, holds the workflow's handle as `debug` ([the workflow SPEC](../../components/workflow/SPEC.md#6-debugging)).

### As Tessere grows

A kind, a step type or a component is added with its points, or the reason it has none, in its SPEC (DBG-011), so that the session and the debugger need no change: a new kind has those of its Core interface, or else of the component that accepts it, and goes in `BREAKPOINT_KINDS` if a breakpoint goes on its definitions; a listener for a new protocol reports its event, call, reply and failure points; a new step type has its step's point from the runner, and opens a frame if it runs other steps, as a bundle does, or calls something, as `ConnectorStep` does; code that calls a connector or a model for a script reports the call's points; and a timeout of Tessere's own uses `timeout`.

A component's `getType()` is its type as scripts write it, such as `HttpConnector`, which names its frames in the call stack (CORE-001).

## 6. Shared abstractions

Which shared abstractions or base classes Core provides (CORE-013) is open ([OQ-13](../../../SPEC.md#oq-13-shared-abstractions-and-base-classes-in-core)), except for debugging, whose contract is in section 5, without base classes (CORE-014). The first is telemetry, from [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md#4-cores-telemetry-contract), in [src/Telemetry.ts](src/Telemetry.ts). It names nothing of OpenTelemetry, so that components record their telemetry without depending on it (CORE-012):

- **`ITelemetry`**, the handle each component instance gets as `$telemetry`: `span(name, options, fn)` runs `fn` in a span, a child of the current one, or of the trace an incoming event gave, and ends it when `fn` settles, marking it failed if `fn` throws; `startSpan` starts one that no function encloses; `extract` reads the trace an incoming event's caller sent, and `inject` writes the current one into the headers of an outgoing call; `histogram`, `counter`, `upDownCounter` and `observableUpDownCounter` give its instruments, whose durations are in milliseconds (NFR-014); and `enabled` says whether anything is recorded now.
- **`ISpan`**: `setAttributes`, `setName`, `fail`, `end`, `run` and `isRecording`. `fail` gives the span `errorType(error)`: a string as it is, such as a status code, the code of an error that has one (CORE-004), the name of another error, or `_OTHER`.
- **`ITelemetryProvider`**, what a distribution's telemetry shared service implements (`isTelemetryProvider` tells one): `forComponent`, the handle of an instance, by its type, id and package; `current`, the trace and span of the code running now, as `TraceIds`; `start`, when a service starts; and `flush`, when it stops.
- **`NOOP_TELEMETRY`** and **`NOOP_SPAN`** record nothing, and `span` only runs its function.
- **`sessionAttributes(session, traced)`** gives the attributes of a session that a listener puts on the span of an event (LSN-011): its id, as `tessere.session.id`, and each of its own values that `traced` names, as `tessere.session.<name>`. A value is converted as JSON writes it, with a BigInt as its digits: a string, a number or a boolean as it is, a list of one of them as a list, and anything else, such as an object or a list that mixes them, as its JSON text. A name the session doesn't have, `id`, which stays the runtime's, and a value that converts to nothing or to null, such as a function, NaN or one that holds itself, add nothing.
- **`RecordingTelemetry`** keeps all it records in memory, for the tests of components: the spans with their parents, attributes and outcomes, and the values of instruments. It follows the current span across `await`, with `AsyncLocalStorage`, as the engine does, and reads and writes W3C `traceparent` as its default propagator does. Created with `false`, it gives handles that are off, whose `enabled` is false, but which still record what they are asked to, so that a component's tests can check that it builds nothing for telemetry that is off (OBS-006).

`IExecutionContext.trace()` gives the trace and span of the code running now, from the provider, so that the logger ties each record to them (LOG-034), and `LogRecord` holds them as `trace`.

## 7. Component manifests

Component manifests, in which each component package declares the types it provides, are specified with the package that reads them: [packages/system/manifest/SPEC.md](../manifest/SPEC.md). Core keeps the set of kinds and the rule for which kinds have a Core interface (CORE-019, [section 1](#1-component-contract)).

## 8. Service definition

The service definition is the distribution's half of the service wiring (FW-011, DIST-007). It lists the component packages the distribution includes, whose manifests together define the types a script can use, and the shared services injected into components:

```yaml
# services.yaml of a distribution
# The name the tessere command shows for the distribution (DIST-011).
name: Acme Distribution
root: Service
# The type of a test file's root block (CORE-023).
testRoot: TestSuite

components:
  - '@tessere/service'
  - '@tessere/workflow'
  - '@tessere/listener-http'
  - '@tessere/connector-http'
  - '@tessere/test'
  - package: '@acme/connector-sap'
    exclude: [SapLegacyConnector]

services:
  # The system log (LOG-013): the logger, with the service's executions
  # (EXC-002), and the sinks the system stream is delivered to.
  SystemConsole:
    class: '@tessere/sink-console#ConsoleSink'
    args: ['Writes the system log to stdout.', true, 'stdout', 'json']
  Logger:
    class: '@tessere/logger#Logger'
    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole']]
  # The JavaScript engine, and the helpers its expressions find on util
  # (CORE-051): exports of packages or of the distribution's own files.
  # Every engine has util.std too, Tessere's own (CORE-053).
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
    util:
      lodash: './lib/util.js#lodash'
      slugify: './lib/util.js#slugify'
      uuid:
        from: 'node:crypto#randomUUID'
        varies: true
        description: A random UUID, different on every run.
  MustacheExpressions:
    class: '@tessere/expression-mustache#ExpressionEngine'
  # CoffeeScript runs on the JavaScript engine, with its helpers (EXCS-001).
  CoffeeScriptExpressions:
    class: '@tessere/expression-coffeescript#ExpressionEngine'
    args: ['@JavaScriptExpressions']
  # What a script's Config reads as process: some of the values that
  # @tessere/config's ProcessValues can give.
  Process:
    class: '@tessere/config#ProcessValues'
    args: [[pid, cpus, hostname]]
  # The debug session, which keeps each execution's frames in $context.
  Debugger:
    class: '@tessere/debugger-dap#DebugAdapter'
    args: [$context]

# The expression engines scripts can use, by the indicator that selects them.
expressions:
  default: js
  engines:
    js: '@JavaScriptExpressions'
    mus: '@MustacheExpressions'
    pour: '@CoffeeScriptExpressions'

# The shared services that receive the events components emit. The logger
# writes them to the app log, which goes with the system log until a script
# configures its own (LOG-026, LOG-027).
events:
  subscribers: ['@Logger']

# The shared service that gives what a script's Config reads as process.
process: '@Process'

# The debug session of tessere debug (CORE-050).
debugger: '@Debugger'
```

- **CORE-022** (MUST) A service definition MUST list the component packages it includes. The distribution's top-level types MUST be the union of the top-level types in their manifests. An entry MAY `exclude` types or `rename` them. Two packages that provide the same top-level type name MUST be an error unless one of them is excluded or renamed.
- **CORE-023** (MUST) A service definition MUST name its root type: the type of a script's root block (DSL-072). It MAY name its test root, `testRoot`: the type of a test file's root block, which the DSL checks as a block of the script's root (DSL-133), such as `@tessere/test`'s `TestSuite` (TEST-001). A distribution without one runs no tests.
- **CORE-024** (MUST) A service definition MAY declare shared services. Each MUST have a name, a `class` written as `<package>#<export>`, and constructor `args`, in which `@Name` refers to another shared service, `%env(NAME)%` to an environment variable, `%env(NAME, "default")%` to one with the text to give when it is not set, as in a script (DSL-052), `$context` to the service's executions (EXC-002), and a whole value written `{{ ... }}`, or `(indicator){{ ... }}`, to an expression, which the service receives compiled, by the engine of the indicator or the default engine, with `config` and the names the service's `scope` lists in scope. An expression that is part of a longer string MUST be an error. An argument MAY be a list or an object, whose items and values follow the same rules, at any depth. Shared services MUST be created once and injected wherever a manifest names them (CORE-020), and a service that another's `args` refer to MUST be created first. A manifest that names a shared service the service definition does not declare MUST be an error when the service definition is loaded. A shared service MAY have `util`, the helpers of an expression engine (CORE-051).

- **CORE-035** (MUST) A service definition MUST name the shared services that are its expression engines, each under an indicator, and which indicator is the default (DSL-098). Core MUST define the contract of an engine, `IExpressionEngine`: `check` reports problems with an expression, what it reads and whether its result can differ between runs, without evaluating it, given the names in scope where they are known, so that it reports a declaration that hides one (DSL-110), and `compile` returns an `IResolver` that evaluates it against an `ExpressionContext`. An engine MUST declare how the end of its expressions is found (DSL-090). An engine MAY take helpers, with `withUtil` and `util` (CORE-051). The DSL and the runtime engine MUST use the same engines, so that a script that validates also compiles.
- **CORE-051** (MUST) What expressions find on `util` MUST be the distribution's choice: the helpers that its service definition mounts on an expression engine, under `util` on the engine's shared service, and nothing else, apart from `util.std`, Tessere's own (CORE-053). Each helper MUST have a name that an expression writes after `util.`, and MUST be written `<module>#<export>`, or as `from` with an optional `description` and `varies`, and the module MUST be resolved as a `class` is, so that it is a package's or a file of the distribution's own, or MAY be a module of Node.js, such as `node:crypto`. A helper MUST be a function, a plain object of helpers at any depth, or a function with such properties, such as lodash's; a value that is neither, such as the instance of a class, MUST be an error when the service definition is loaded, as MUST an async function, since an expression can't await a helper: a helper that gives a promise MUST fail the expression, naming it. A helper whose value can differ between runs MUST be marked `varies: true`, or `varies` MUST list the paths of its members that do, and an engine MUST report an expression that can reach one as not deterministic (DSL-102). An engine takes helpers if it implements `withUtil`, which gives the engine with them, from which the runtime creates the shared service, and `util`, the description of what its expressions find there, without their code, which the distribution's export carries (DIST-005), so that a tool such as an editor checks expressions against stand-ins (`standInUtil`). `util` on a service that isn't such an engine MUST be an error when the service definition is loaded. Core MUST give the engines one way of mounting helpers, `mountUtil`, which copies and freezes them, so that an expression can't change them, and of reading them, `readUtil`, which reports a helper that isn't mounted, with those that are. How an expression calls a helper is the engine's, so helpers are mounted on each engine of their own: an engine that runs on another, as CoffeeScript runs on JavaScript (EXCS-001), shares its helpers. An engine with none gives its expressions no `util`. A helper MAY describe its members, by their dotted paths (`descriptions`), as `std` does, for the export and an editor.
- **CORE-053** (MUST) Tessere MUST reserve `util.std` for helpers of its own, which every expression engine that takes helpers (CORE-051) MUST have in every distribution, whatever its service definition mounts: the runtime MUST give each such engine Tessere's own helpers, as `std`, beside the distribution's, also when the definition mounts none on it, so that an engine without helpers of the distribution's, such as Mustache in the Standard Distribution, has a `util` with only `std`; an engine that runs on another shares them, as it shares the others (EXCS-001). Core MUST define them once, and give them with the distribution's helpers (`withStd`), to the runtime, and to code that creates an engine itself, for library use (FW-009). They MUST follow three rules: they expose only what Node.js itself provides, and never wrap a third-party dependency; they never give a different value from one run to the next, such as a random value or the clock (DUR-005), which stay helpers of the distribution, as `util.uuid` is; and each is a function that takes and gives plain values, text, numbers, booleans, objects and lists, never an object of Node.js, such as a `Buffer`, so that every member is described in the export (DIST-005), and an expression reaches nothing else through it. A value they can't take MUST fail the expression with an `ExpressionError` that names the helper. A service definition that mounts a helper named `std` MUST be an error when it is loaded, and so `tessere distro check` refuses it (DIST-010). They are:
  - `util.std.url.encode(value)`: text, a number or a boolean percent-encoded as `encodeURIComponent` does, for a path segment or a value of a query: `a b&c/é` is `a%20b%26c%2F%C3%A9`.
  - `util.std.url.decode(text)`: what percent-encoded text holds, as `decodeURIComponent` gives it. Text with a `%` that starts no escape of UTF-8, such as `%E0%A4%A`, MUST fail the expression.
  - `util.std.url.query(object)`: a query string, without its `?`, of the keys and values of an object, each encoded as by `url.encode`, in the object's order, leaving out a value that is `undefined` or `null`, and repeating the key for each item of a list: `{ a: "x y", b: undefined, c: [1, 2] }` is `a=x%20y&c=1&c=2`. A value that is an object, or a list in a list, MUST fail the expression.
  - `util.std.base64.encode(text)` and `util.std.base64.decode(text)`: the Base64 of text's UTF-8 bytes, with padding, and the text that Base64 holds, read as UTF-8. Each takes a string only.
  - `util.std.hash.<algorithm>(text, encoding?)`, for `sha256`, `sha512`, `sha1` and `md5`: the digest of text's UTF-8 bytes, by `node:crypto`, as text in the `encoding`, which is `"hex"`, in lower case, by default, or `"base64"` or `"base64url"`: `util.std.hash.sha256("abc")` is `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`. Text that isn't a string, and any other `encoding`, MUST fail the expression. `sha1` and `md5` are there for systems that ask for them, not for security, which the docs MUST say.
  - `util.std.hmac.<algorithm>(key, text, options?)`, for `sha256` and `sha512`: the HMAC of text's UTF-8 bytes with the key's, in the same encodings: `util.std.hmac.sha256("key", "The quick brown fox jumps over the lazy dog")` is `f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8`. `options` is the `encoding`, as text, or an object `{ encoding?, key? }`, whose `key` says how the key is written: `"text"`, whose UTF-8 bytes are the key, by default, or `"hex"`, `"base64"` or `"base64url"`, which write the key's bytes, as a secret of bytes is given, or as AWS SigV4 keys an HMAC with another's digest: `util.std.hmac.sha256(util.std.hmac.sha256(k, a), b, { key: "hex" })`. `util.std.hmac.sha256("6b6579", text, { key: "hex" })` and `util.std.hmac.sha256("a2V5", text, { key: "base64" })` are `util.std.hmac.sha256("key", text)`. A key in hex or Base64 MUST be read strictly, rather than as Node.js reads it, which skips what it can't read: hex MUST be an even number of hex digits, and Base64 and Base64url MUST be their own alphabet, as Node.js writes the bytes they hold, with or without their padding; any other key MUST fail the expression, with an error that doesn't hold the key. A key or text that isn't a string, any other `encoding` or `key`, an option other than these, and `options` that are neither text nor a plain object MUST fail the expression. Encryption and decryption are not among Tessere's own helpers, since they need keys to be handled.

- **CORE-041** (MUST) A service definition MAY name the shared services that subscribe to events, under `events.subscribers`. Each MUST implement `IEventSubscriber` (CORE-040). The runtime delivers every event to each of them (FW-012). A distribution adds a subscriber, such as one that keeps an audit trail, without changing any component.
- **CORE-045** (MUST) A service definition MAY name, under `process`, the shared service that gives what a script's `Config` reads as `process` (DSL-130): facts about the process that runs the service, which the distribution chooses, such as its id or how many CPUs it may use. It MUST implement `IProcessValues`: `schema`, an object schema in the schema language (SCH-001) whose properties are the names on `process`, which the DSL checks scripts against without starting the service, and `getValues()`, which gives the values as plain JSON data, or a promise of them. The runtime MUST read the values once each time it builds a script, before it evaluates the `Config`, and MUST check them against the schema, failing the start, naming the problem, if they don't match. What expressions receive MUST be data, never an object of Node.js such as its `process`, so that an expression can reach nothing else through it (Appendix C). A service definition that names a service that does not exist, or one that doesn't implement `IProcessValues`, MUST be an error when it is loaded. Without `process`, a script's `process` has no values.
- **CORE-050** (MUST) A service definition MAY name, under `debugger`, the shared service that is its debug session (DBG-012), which MUST implement `IDebuggerProvider` (CORE-049). In debug mode, the runtime gives each component its handle from it (FW-019), and starts it once the service is built, before its listeners. A service definition that names a service that does not exist, or one that doesn't implement `IDebuggerProvider`, MUST be an error when it is loaded. Without `debugger`, a distribution can't run in debug mode, and says so.

A service definition may also give the distribution a name for people to read, `name`, which the `tessere` command shows in place of the package's name (DIST-011).

The same structure MUST be constructible in TypeScript for library use (FW-009, FW-011).

A distribution's maintainer chooses its components as the dependencies of its package. `tessere distro update` brings the parts of the service definition that follow from them in step: `components`, `root` and `testRoot`, and the shared services that packages declare in their manifests (CORE-044). The rest, such as the system log's sinks, is the maintainer's, and kept as written ([packages/distro/SPEC.md](../../distro/SPEC.md)).

## 9. Service model

The service model (CORE-015) is the parsed form of a script: a tree of nodes, one for each block. The DSL produces it ([DSL SPEC, section 10](../dsl/SPEC.md#10-output)), and the runtime engine instantiates components from it with the manifests. It does not depend on the DSL's syntax (DSL-095).

Its types are in [`src/ServiceModel.ts`](src/ServiceModel.ts). A node looks like this:

```ts
interface ServiceModelNode {
  type: string; // qualified type name, such as "HttpListener/Route" (DSL-073)
  kind: string; // CORE-019
  id?: string;
  attributes: Record<string, ServiceModelValue>;
  children: Record<string, ServiceModelNode | ServiceModelNode[]>;
  source?: SourceLocation; // file, import chain, line and column
}
```

The root node is the model. A value that is not plain data is an object with a `$__value__` property naming what it is (`reference`, `placeholder`, `expression` or `template`). A reference holds the node it resolves to, so a model is a graph in memory, and references need handling to serialize one.

- **CORE-025** (MUST) The service model MUST be a tree of nodes, one for each component block, each recording its qualified type, kind, id, attributes, and children and collections by name, with collections in order. A data child (CORE-028) has no type or kind of its own, and MUST be recorded as an attribute holding an object. An alias (DSL-106) MUST be recorded as a node of its type and id, without attributes or children, whose `alias` refers to the node of the definition it stands for, so that the model stays a tree and the runtime builds that definition once for both. A block whose id is a reference (DSL-107) MUST record what it refers to as its `target`.
- **CORE-026** (MUST) An attribute value MUST be one of: a JSON value; a reference, to the node it resolves to; a placeholder, with its source (`env`, `secret`, or for a file `file`, `json` or `yaml`) and name, which for a file is its path; an expression, with its source text and the indicator of its engine; or a template, as a list of strings and expressions. Values from secrets MUST be marked as secret.
- **CORE-036** (MUST) A value that is not plain JSON MUST be marked by the key `$__value__` (exported as `SERVICE_MODEL_VALUE_KEY`), naming what it is. Tessere reserves that key, so that plain data is never mistaken for a marked value: an object in a script MUST NOT use it (DSL-036), and nor MUST a manifest's `default` (CORE-031).
- **CORE-027** (MUST) Nodes, expressions and placeholders produced by the DSL MUST carry their source location (DSL-014), so that an error found when the service starts or runs can point at the script. Those built by hand MAY omit it. Plain values carry none: an error in one names its block and the attribute.

## Status

`src/` holds `IListener` with `ListenerContext`, `IInjectable` with `isInjectable`, `IConnector`, `IToolProvider` with `ProvidedTool`, `ProvidedToolResult` and `isToolProvider`, `IWorkflow` with `WorkflowSignature`, the schema types (`Schema`, `SchemaProperty`, `SchemaType`, `Problem`, `SchemaFormat`, `SchemaFormats`), `ParamsProblem`, `IRoot`, `IService` with `isService`, `IApp` with `Invocation`, `TextStream` and `isApp` (CORE-052), `WorkflowResolver`, `WorkflowParamsError`, `IResolver` with `ResolverOrigin`, the expression a resolver evaluates and its place in the script, and `resolver`, which makes a resolver of a function, for code that creates components without a script (FW-009), `IExpressionEngine`, with the helpers it may take (`Util`, `UtilEntry`, `UtilDescription`, `UtilMember`, `MountedUtil`, `UtilRead`, and `mountUtil`, `readUtil` and `standInUtil`, CORE-051) and Tessere's own (`STD_UTIL` and `withStd`, CORE-053), the execution context contracts (`Session`, `ExecutionValues`, `EXECUTION_VALUES`, `ExecutionScope`, `ScopeKey`, `IExecutionContext`, `ExecutionInput`, `Execution`, `ExecutionStarter`), the logging contracts (`ILogger`, `LogLevel`, `LogRecord`, `LogStream`, `APP_LOG_LEVEL`, `ILogSink`, `LogEntry`, `LogSinkStats`) with `parseLogLevel`, which reads a level's name, the event contracts (`ComponentEvent`, `IEventEmitter`, `IEventSubscriber`), `IProcessValues` (CORE-045), the progress contracts (`IProgress`, `PROGRESS`, `ProgressRun`, `ProgressEvent`, `ProgressOptions`, `ProgressEventForm`, `ProgressChannel`, `matchesEvent`, CORE-043), the telemetry contracts of section 6 with `RecordingTelemetry` and `sessionAttributes`, the debugging contracts of section 5 with `RecordingDebugger`, and the service model. The types of component manifests, with each type's configuration schema (CORE-006), are in `@tessere/manifest`. Gaps against the specification:

- There are no base classes (CORE-014). The shared abstractions are telemetry (section 6) and debugging (section 5), whose contract, `IDebugger`, `IDebuggerProvider`, `NOOP_DEBUGGER` and `RecordingDebugger`, meets CORE-049. Every kind of section 5 with points has them reported: the workflow's and its steps' by `@tessere/workflow`, the agent's and its model calls' by `@tessere/agent`, the listeners' by each listener, and the tests' and their mocks' by `@tessere/test`. The other kinds have none, and the `SPEC.md` of each component that is built says why (DBG-011).
