# @tessere/debugger-dap specification

This document specifies the debug session: the debugger provider a distribution names under `debugger` (CORE-050), which receives the debug points of every component of a service in debug mode, pauses and resumes its executions, and speaks the [Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/) (DAP) to a debugger, such as VS Code's, over TCP (DBG-012). It is part of the Tessere specification: read [section 4.6 of the top-level SPEC.md](../../../SPEC.md#46-debug-sessions) and [the core SPEC](../../system/core/SPEC.md) first. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

> The session follows [the debugging proposal](../../../docs/proposals/debugging.md), accepted, whose sections 4 and 8 design it. The requirements of the top-level SPEC and the core SPEC that this document cites, such as CORE-049, CORE-050, FW-019 and DBG-012 to DBG-018, come from it.

## 1. Manifest

The package provides no types to scripts. Its [manifest](manifest.yaml) declares one service, `Debugger`, the session, with `debugger: true` (CORE-044), which `tessere distro update` wires into a distribution that depends on the package and names under `debugger`:

```yaml
# The service definition of a distribution, as tessere distro update writes it
services:
  Debugger:
    class: '@tessere/debugger-dap#DebugAdapter'
    args: [$context]

debugger: '@Debugger'
```

`DebugAdapter` implements Core's `IDebuggerProvider` (CORE-049). It takes the service's execution context, `$context`, in which it keeps the current frame of each execution (EXC-006). The runtime gives each component instance that names `$debug` its handle, from `forComponent`, while the service runs in debug mode, and starts the session after the build and before the listeners (FW-019).

## 2. Connecting

- **DDAP-001** (MUST) `start` MUST listen on the host and port of its options, a port of 0 being one the system chooses, and MUST write where to the system log: `Waiting for a debugger on <host>:<port>` with `wait`, and `The debug session listens on <host>:<port>` without. With `wait`, it MUST resolve once a debugger has sent `configurationDone`, and MUST reject if the service stops first. It MUST reject, saying where, if it can't listen. It MUST start once.
- **DDAP-002** (MUST) The session MUST accept one debugger at a time. A connection MUST become the debugger with its first request, not when it connects, so that a check that the port listens, such as the VS Code extension's before it attaches, takes nothing. A connection whose first request comes while another debugger is connected MUST get an error in answer to it, `Another debugger is connected to the service`, or `The service is stopping` once the service stops, and be closed. A connection that sends nothing within 10 seconds MUST be closed. A connection that sends what isn't the protocol's framing MUST be closed, with a warning in the system log.
- **DDAP-003** (MUST) A debugger MUST send `initialize`, then `launch` or `attach`, its breakpoints, and `configurationDone`, after which points pause. Once it has launched or attached, the session MUST send the `initialized` event, then a custom event, `tessere`, which gives the names and versions of the service, its distribution and Tessere's runtime (VER-007).
- **DDAP-004** (MUST) While the session has a token (DBG-018), it MUST answer nothing but `initialize`, `launch`, `attach` and `disconnect` until a `launch` or an `attach` gives that token as `token`, and MUST send no event before. A `launch` or an `attach` without the token, or with another, MUST fail and close the connection, with a warning in the system log. Tokens MUST be compared in constant time.
- **DDAP-005** (MUST) In answer to `initialize`, the session MUST say that it supports `configurationDone`, conditional breakpoints, hit counts, logpoints, evaluating for hovers and the clipboard, `terminate`, `terminateDebuggee` and exception information, and one exception filter, `failures`, labelled **Failures**, off by default. A request it doesn't support MUST fail, naming it.

The session reads and writes the protocol's messages itself: it needs only their framing, a `Content-Length` header before each JSON message, and the requests of this document, so it depends on no package of DAP's.

## 3. Threads and frames

- **DDAP-006** (MUST) A frame opened outside any other MUST start a thread, named after the frame's `thread`, the event that started the execution, or else after the frame. A frame opened with `concurrent` MUST start a thread of its own, named after the thread that holds it and the frame, as `POST /rates › DataStep(eur)`. Any other frame MUST run on the thread of the frame that holds it. The session MUST send a `thread` event when a thread starts and when it ends, with its first frame.
- **DDAP-007** (MUST) The current frame MUST be kept in the execution context, under a key of the session's own, so that it reaches all the code its function runs, across `await`, and the frames of concurrent work stay apart. A point reported outside any frame MUST NOT pause.
- **DDAP-008** (MUST) A point MUST be kept as its frame's last, with what it exposes and its `error`, as `error`, whether or not it pauses.
- **DDAP-009** (MUST) A thread MUST pause by itself (DBG-013): its `stopped` event MUST name it, with `allThreadsStopped` false, and the other threads MUST go on. A point that a thread reports while it is paused, from code that runs beside it, MUST NOT pause.
- **DDAP-010** (MUST) `stackTrace` MUST give the frames of a paused thread, innermost first, down to the first frame of its execution, through the frames of the threads that started it, each at the place of the last point it reached, or at its definition before it reached one, and with the note of that point, if any, in its name. A thread that runs has no frames. Frame ids MUST hold only while their thread is paused.

## 4. Breakpoints

- **DDAP-011** (MUST) A breakpoint MUST be verified on a line of a file that has the place of a definition the runtime gave, of a kind in Core's `BREAKPOINT_KINDS`, and MUST be unverified anywhere else, with a message that names those kinds. `setBreakpoints` MUST replace the breakpoints of its file. Files MUST be compared as absolute paths of the service's machine.
- **DDAP-012** (MUST) A point with a `source` and no `error` MUST pause at the breakpoints on its line, by file and line, with `hitBreakpointIds`. A point that reports a failure MUST NOT pause at a breakpoint: it pauses only for **Failures** (section 6).
- **DDAP-013** (MUST) A condition MUST be checked by its engine when it is set, and its breakpoint unverified, with the engine's message, if it isn't valid. A breakpoint with a condition MUST pause where its value is truthy, evaluated as section 5 evaluates, and MUST pause where it fails, with the error in the `stopped` event, so that the author sees why.
- **DDAP-014** (MUST) Lines and columns MUST count from 1 unless `initialize` says that the debugger counts them from 0.
- **DDAP-026** (MUST) A breakpoint's hit count, `hitCondition`, MUST be a whole number, which pauses from the nth time its breakpoint is reached on, or a whole number after `>`, `>=`, `=` or `==`, `<`, `<=` or `%`, which pauses after the nth time, from it, at it only, before it, up to it, or every nth time. Anything else MUST leave its breakpoint unverified, saying what a hit count takes. A breakpoint MUST count the times it is reached where its condition holds, or every time for one without a condition, and pause only where its hit count holds. One whose condition fails pauses, whatever its hit count (DDAP-013).
- **DDAP-027** (MUST) A logpoint, a breakpoint with a `logMessage`, MUST NOT pause. Where it would pause, it MUST write its message to the debug console, as an `output` event in the category `stdout`, linked to its place, with each expression written between `{` and `}`, whose braces may hold others, as an object's, replaced by its value, evaluated as section 5 evaluates, and as text unless it is a string, or by `<error: …>` for one that fails. Its expressions MUST be checked when it is set, as a condition is (DDAP-013). One whose condition fails MUST write why, in the category `stderr`.
- **DDAP-028** (MUST) A breakpoint that `setBreakpoints` sets again unchanged, on the same line with the same condition, hit count and message, MUST keep its id and the times it has been reached, since a debugger sends every breakpoint of a file when one of them changes; any other starts counting anew. The breakpoints at a point's place MUST count it, and their logpoints write, whatever else pauses its thread there, such as a step.

## 5. Stepping, variables and evaluating

- **DDAP-015** (MUST) Stepping MUST follow section 4 of the proposal: `next` pauses at the next point of the frame the thread was at or of a frame that holds it; `stepIn` at the next point, in whatever frame, and a frame that starts a thread while its thread steps into pauses at its own first point; `stepOut` at the next point of a frame that holds the one it was at; `continue` runs to a breakpoint, a pause or a failure. A step that a thread of a concurrent frame hasn't finished when the thread ends MUST go on in the thread that started it, from the frame that held its first, unless that thread steps itself. `pause` MUST pause a thread at its next point.
- **DDAP-016** (MUST) `scopes` MUST give, for a frame, what its last point exposed, named after the point, as `Step`, and **Config**, the service's config. `variables` MUST open objects and lists level by level, a list by index and an object with more than 100 entries in pages of 100, each variable with the expression that reads it. Variable references MUST hold only while their thread is paused.
- **DDAP-017** (MUST) `evaluate` MUST evaluate an expression written as between `{{ }}` in a script, in the distribution's default engine, or as `(engine){{ … }}` for another, against the names its frame's last point exposed, and `config`, which are the names it is compiled with, and, without a frame, against `config` alone. Its value MUST be shown as variables are, and copied as indented JSON for the clipboard. One that fails MUST fail the request with its error.

## 6. Failures

- **DDAP-018** (MUST) While **Failures** is on, a point with an `error` MUST pause, with the reason `exception` and the error's message, at the first point that reports that error, and not again at the points that pass the same error on, which the session tells by its identity. `exceptionInfo` MUST give the error's code, or else its name, and its message.

## 7. Masking

- **DDAP-019** (MUST) The session MUST replace each value of the script's secrets that the runtime gives it, wherever it appears in what it sends, with `‹secret›` (DBG-014): in variables, their names, values of expressions, the clipboard, thread and frame names, `stopped` events and error messages. A value is masked before it is quoted, and every string of a message's body is masked again before it is sent, with Core's `Secrets`, which the telemetry engine masks them with too. A value derived from a secret, such as a part of it, isn't caught.
- **DDAP-020** (MUST) The session MUST log nothing of what points expose.

What a schema marks `sensitive` is masked by the components, in what their points expose (WF-024), and so in what expressions read there.

## 8. Paths

- **DDAP-021** (MUST) `pathMappings` in the `launch` or `attach` arguments, a list of pairs of a `localRoot` and a `remoteRoot`, MUST translate the debugger's paths to the service's, for breakpoints, and the service's to the debugger's, for the call stack, through the first pair whose root holds the path, with the separator of the other side. A drive letter's case MUST NOT matter.

## 9. Leaving and ending

- **DDAP-022** (MUST) When the debugger leaves, by `disconnect` or because its connection drops, the session MUST let every paused thread go on and forget its breakpoints, its **Failures** and its steps, and the service MUST keep running in debug mode, waiting for another. `disconnect` MUST also stop the service, through the service's `stop`, for a debugger that launched it unless `terminateDebuggee` is false, and for one that attached when `terminateDebuggee` is true.
- **DDAP-023** (MUST) `terminate` MUST stop the service, through its `stop`.
- **DDAP-024** (MUST) `stop`, which the runtime calls first when the service stops, MUST let every paused thread go on, send `terminated` to the debugger, close its connection and stop listening. From then on no point pauses.

## 10. Time while paused

- **DDAP-025** (MUST) A handle's `timeout(ms)`, in a frame, MUST give a signal that aborts after `ms` milliseconds of its execution's time, not counting the time any thread of the execution spends paused (DBG-016), with a `TimeoutError`, as `AbortSignal.timeout`'s, whose timer, like its, doesn't keep the process alive. Once the execution's first frame has ended, it counts on, unpaused. Outside a frame, it MUST be `AbortSignal.timeout(ms)`.

## 11. The app log

- **DDAP-029** (MUST) The session MUST implement Core's `IEventSubscriber` (CORE-041), so that the runtime gives it the events of a service in debug mode (FW-019), and MUST write each event to the debug console as the app log would write it (DBG-017): from the level of the debugger's `logLevel`, in the `launch` or `attach` arguments, `info` by default, or of a workflow's or a step's own `logLevel`, which the execution context gives (LOG-014). A record MUST give the event's level, its message, the id of the component that emitted it, and its data, as JSON, as an `output` event, in the category `stderr` from `warn` up and `stdout` below, linked to the place of the frame its execution was at when it was emitted: the last point that frame reached, or else its definition, and none outside an execution. A `logLevel` that isn't a level MUST fail the request, naming the levels.
- **DDAP-030** (MUST) Records MUST be written in the order their events came, once their data, which a `LogFactory` may give as a promise (CORE-005, LOG-025), has settled, and only to a debugger that has launched or attached. What they hold MUST be masked as everything the session sends is (DDAP-019). The sinks MUST get the events as before: the debug console adds to them, and the session MUST NOT write them to the system log.

## 12. Debugging

The session reports no debug points of its own: it is where the points of every component go, and it pauses them. What it does while an execution is paused is sections 3 and 10: the other threads go on, and its timeouts don't count the time paused. The clocks of other systems keep running, such as a client waiting for a reply.

## 13. Unit tests

The session is tested with a DAP client of the tests' own, over a socket on a free port, against handles that the tests drive, which report frames and points as the components do (NFR-017), with an execution context and an expression engine of their own: connecting, the token, one debugger at a time, a connection that asks nothing taking nothing, breakpoints and where they go, conditions, hit counts, logpoints, stepping over, into and out across frames and threads, concurrent threads, pausing, variables, evaluating, failures, masking, paths, leaving and ending, timeouts, and the app log, from the events the tests give it. Its modules, the protocol's framing, variables, breakpoints, evaluating and threads, have tests of their own, and `Secrets` has Core's.

## Status

`DebugAdapter` implements DDAP-001 to DDAP-030. The Standard Distribution wires it, `tessere debug` and `tessere test --debug` start it, and the VS Code extension launches and attaches to it; `packages/qa`'s `Debugging.test.ts` debugs a script over HTTP, and the tests of an agent whose model is a mock, end to end with it, from a DAP client of its own. Not yet done: changing values while paused ([OQ-65](../../../SPEC.md#oq-65-changing-values-while-paused)), and the other open questions of debugging, [OQ-61](../../../SPEC.md#oq-61-the-debug-port) to [OQ-72](../../../SPEC.md#oq-72-failures-that-a-catch-handles).
