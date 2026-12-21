# @tessere/listener-schedule specification

This document specifies the schedule listener, which starts workflows and agents on a timetable of cron expressions. It is part of the Tessere specification: read [section 3.4 of the top-level SPEC.md](../../../SPEC.md#34-listeners) first, which holds the requirements every listener must meet. Conventions for requirement IDs, keywords and status are in [About this document](../../../SPEC.md#about-this-document).

The design is in [the proposal](../../../docs/proposals/schedule-listener.md), a draft. Its requirements get ids, under the prefix `LSCH-`, when it is accepted; until then, this document describes what is implemented.

## 1. Manifest

The types this component provides to scripts, and how each is constructed, are declared in [manifest.yaml](manifest.yaml) (CORE-016):

| Script type                          | Export             | Kind       | Constructed as                                                                                                                                                                      |
| ------------------------------------ | ------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ScheduleListener`                   | `ScheduleListener` | `listener` | `(id, @Logger, $events, { description, enabled, config: Config, session: Session, traced, telemetry: $telemetry, debug: $debug, source: $source })`, then `setSchedules(Schedules)` |
| `ScheduleListener/Schedule`          | `Schedule`         | `route`    | `(id, description, cron, timezone, overlap, enabled, Workflow, Agent, $source)`, with exactly one of `Workflow` and `Agent`                                                         |
| `ScheduleListener/Schedule/Workflow` | `WorkflowCall`     | `call`     | `(id, params, $source)`, with the id of the workflow it calls (DSL-107)                                                                                                             |
| `ScheduleListener/Schedule/Agent`    | `AgentCall`        | `call`     | `(id, params, $source)`, with the id of the agent it calls (DSL-107)                                                                                                                |

The listener's `enabled` and `Config`, with `timezone` (`UTC`) and `drainTimeout` (10000 milliseconds), and a schedule's `cron`, `timezone` and `enabled` are expressions evaluated at instantiation. `Session` and `params` are run-time values, each one `IResolver` (CORE-037). `Session` has `schedule` in scope, and a schedule's call `schedule` and `session`, with `config` in both (DSL-092). The class takes what a script may leave out, its `Config` among it, in one last object, `ScheduleListenerOptions` ([Constructors](../SPEC.md#constructors)).

Its type declares `workers: one` ([the draft proposal for workers](../../../docs/proposals/workers.md)): in a service that runs on several workers, it runs in the first only, since each would otherwise run every schedule.

## 2. Behavior

- **Expressions** are read by `Timetable`, with [croner](https://github.com/Hexagon/croner), which only computes the next time an expression is due after a given time. An expression has five fields, minute, hour, day of month, month and day of week, or six with seconds first; or is one of `@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight` and `@hourly`. Each field takes values, `*`, lists, ranges and steps; months and days of the week also take their names; day of month takes `L` and `W`, and day of week `L` and `#`. A day of month and a day of week that are both given combine with OR.
- **Refused when built.** A `Schedule` refuses an expression that is not valid, including one of seven fields and `@reboot`, one that is never due, such as `0 0 30 2 *`, a time zone of its own that is not one, and a call that is not exactly one of a workflow and an agent. The listener refuses a `Config.timezone` that is not one. The runtime names the block and its place in the script with the error.
- **Time zones.** A schedule's times are wall-clock times in its own `timezone`, else the listener's `Config.timezone`, else `UTC`, named as in the IANA database and checked with `Intl.DateTimeFormat`. On the days the clocks change, Vixie cron's rules apply: a time written without `*` or a step in its seconds, minutes and hours is fixed, and when the clocks skip it, it is due at the first time after the gap, and when they repeat it, the first time only; any other time is an interval, not due in a gap and due twice when repeated. A list or a range of values counts as fixed, as in Vixie cron, which croner does not do by default (`fixedTimeRule: 'no-wildcard'`).
- **Waiting.** `start` computes the next time each enabled schedule is due, and waits for it with a timer of at most 60 seconds, after which it reads the clock again. A wake-up before the time waits again, so that a run never starts early. When the time has come, the next is the first after now, so that a run that starts late runs once, and the times missed meanwhile are not run. Nothing is kept between starts, so the times missed while the service was not running are not run either.
- **Each time** is handled in an execution of its own (LSN-007), started with the `execute` of the `ListenerContext`, with `schedule`, holding `id`, `cron`, `timezone`, `time` (when it was due, ISO 8601 in UTC) and `date` (that day in the schedule's time zone, `YYYY-MM-DD`), and with the session mapping (EXC-004). In it, the listener emits `session.unmapped` if the runtime reports that the mapping failed; emits `run.skipped` and ends, if the schedule's `overlap` is `skip` and its last run is still going, which is decided when the time comes; otherwise emits `run.started`, maps the call's `params` from the execution's values, starts the workflow or agent through the `WorkflowResolver`, sets the result on the execution as `workflow` or `agent`, and emits `run.completed`.
- **Outcomes.** Parameters that cannot be mapped, and a `WorkflowParamsError`, are mistakes in the script, since a schedule's parameters come from the script and its config (LSN-009): they end the time with `run.failed`, with the reason `mapping` and the mapping's `error`, or `parameters` and the `problems`, since a workflow that rejects its parameters reports nothing itself. A workflow or agent that fails ends it with `run.failed`, with the reason `workflow` or `agent`, and the run's `duration`; it reports its own error. Anything else that fails is written to the system log, with its stack, and ends the time with `run.failed`, with the reason `internal`; a time for which no execution can be started is written to the system log only.
- **Turned off.** A listener whose `enabled` is false starts, writes so to the system log, and runs nothing. A schedule whose `enabled` is false is never due, and is still checked when built.
- **Starting and stopping.** `start` resolves at once, and writes the next time each schedule is due to the system log. It rejects when the listener is already started, or two of its schedules have the same id. `stop` clears the timers, then lets the runs in flight finish (LSN-002), for up to `drainTimeout` milliseconds, after which it warns, naming the schedules whose runs are still going, and resolves. A run cannot be cancelled yet (WF-007). A listener that stopped can be started again.
- **Events**: `session.unmapped` (warn), `run.started` (debug), `run.completed` (info), `run.skipped` (warn) and `run.failed` (error), as the manifest declares them, with the schedule's id, the `workflow` or `agent` it runs, and the `time` it was due. None of their fields is public (CORE-039): no client follows a scheduled run.

## 3. Debugging

The listener reports its debug points (CORE-011, DBG-011) through its handle, `$debug`, as [section 5 of the core SPEC](../../system/core/SPEC.md#5-debugging) describes. Each time a schedule runs is a frame of its own, `Schedule(id)`, at the schedule, the first of its execution, whose thread is named after the schedule and the time it was due, as `nightly 2026-11-24T06:00:00.000Z`. The workflow or agent that its call starts runs in the same execution, so its frames are held by the schedule's. A time that is skipped, because the schedule's last run is still going, runs nothing of the script, and has no frame.

| Point     | At                                                                                                 | Exposes                                                                            |
| --------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `event`   | The schedule, each time it runs, before anything of the script runs for it                         | `schedule`                                                                         |
| `call`    | The schedule's `Workflow` or `Agent`, once its parameters are mapped, before it starts             | What the call's expressions read, `schedule` and `session`, and its `params`       |
| `failure` | The call, when its parameters can't be mapped, or what it calls rejects them, before the run fails | What the call's expressions read, the `params` that were rejected, and the `error` |

- **Breakpoints** go on schedules and their calls (`BREAKPOINT_KINDS`), whose types take `$source`. A breakpoint on a schedule pauses each time it runs.
- **No reply.** Nothing waits for a run, so the listener has no reply point. A failure of the workflow or agent is its own to report.
- **While a run is paused,** the schedule comes due as usual: with `overlap: skip`, a time that comes while the paused run is still going is skipped, and with `allow`, it runs beside it.

## Telemetry

The type takes its telemetry handle as `$telemetry` (FW-016), which records nothing in a distribution without a telemetry provider, as [the draft proposal for OpenTelemetry](../../../docs/proposals/opentelemetry.md) describes. Every span carries `tessere.component.type` and `tessere.component.id`. Durations are given in milliseconds, which the engine exports in seconds (NFR-014).

Its spans mirror the script (OBS-011, [Telemetry](../SPEC.md#telemetry)):

```text
ScheduleListener(jobs)                         starts a trace   tessere.schedule.id = clock
└─ Schedule(clock)
   └─ Workflow(@customer) > …
```

- **A run** is in the listener's span, which starts a trace of its own, since nothing calls it, named for the listener as the script writes it, `ScheduleListener(jobs)`, with `tessere.block.type`, `tessere.block.id`, and, for a listener written in a script, `code.file.path` and `code.line.number`, where it is written (its `$source`); and `tessere.schedule.id`, `tessere.session.id`, `tessere.session.<name>` for each `Session` value that `traced` names (LSN-011), and `tessere.outcome`: `completed` or `failed`. All its spans are `internal`.
- **Its schedule** has a span inside it, `Schedule(clock)`, with `tessere.block.type`, `tessere.block.id`, and the schedule's `code.file.path` and `code.line.number`, which holds the span of the run of the workflow or agent it calls, `Workflow(@customer)` or `Agent(@digest)`, which that names: the call and its run are one span. The mapping of the call's `params` is in it too. The listener's own events, such as `run.started` and `run.completed`, are emitted in the listener's span, so that their records carry it.
- **Outcomes.** A run that fails, or whose parameters can't be mapped or are refused, fails both spans: its parameters come from the script, so the mistake is the script's. A time it skips, since the last run is still going, has neither: `overlap` is the listener's policy, not a condition, and `tessere.schedule.runs.skipped` counts it. The listener builds each span's name and attributes once, the first time telemetry records one.
- **`tessere.listener.run.duration`**, a histogram of the duration of each run, with `tessere.component.id`, `tessere.schedule.id` and `tessere.outcome`.
- **`tessere.schedule.runs.skipped`**, a counter of the times a schedule was due and didn't run, with `tessere.schedule.id` and `tessere.reason`: `overlap`, for a time skipped while the last run was still going, or `missed`, for the times that passed while the process couldn't run, such as while its host was suspended. Missed times are counted only while telemetry records, since nothing else reports them.

## Status

Implemented as above, and tested with stand-in executions and workflows on Jest's fake clock: on the days the clocks change in Amsterdam in 2026, after the host was suspended, after the clock was set back, and for waits longer than Node's timers allow. The runtime runs it end to end for [examples/hello-schedule](../../../examples/hello-schedule/index.tess). Debugging works as section 3 describes, tested with Core's `RecordingDebugger`. Not yet done: coordination between the instances of a service, catching up missed times, and checking expressions and time zones when the script is validated; see the [proposal's open questions](../../../docs/proposals/schedule-listener.md#11-open-questions).

`ScheduleListener` implements `IInjectable`: `inject` handles one time a schedule is due, whether it is enabled or not, without being started, with the schedule's values for that time, refusing a schedule it doesn't have and a time its cron expression doesn't give, and gives the run's outcome, `completed` or `failed`, with the result. `handle` and `run` return the outcome for it (CORE-048).
