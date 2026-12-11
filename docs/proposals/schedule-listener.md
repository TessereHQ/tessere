# Proposal: the schedule listener

Status: draft, 2026-11-22. Phases 1 and 2 are implemented; the specification's requirements wait for the proposal to be accepted (section 12).

This proposal adds a listener that starts workflows and agents on a timetable. A new component, `@tessere/listener-schedule`, provides `ScheduleListener`: a list of schedules, each a cron expression and the one workflow or agent to run when it is due. It meets LSN-006, which asks the Standard Distribution for "a schedule listener that starts workflows on a timer", and is the `listener-schedule` that [section 3.5 of the specification](../../SPEC.md#35-standard-components) proposes.

It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Nothing here is a requirement yet. Section 12 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [A schedule](#2-a-schedule)
3. [What a run reads](#3-what-a-run-reads)
4. [When a schedule is due](#4-when-a-schedule-is-due)
5. [The listener](#5-the-listener)
6. [More than one instance](#6-more-than-one-instance)
7. [How it works](#7-how-it-works)
8. [Changes to existing packages](#8-changes-to-existing-packages)
9. [Alternatives considered](#9-alternatives-considered)
10. [Phases](#10-phases)
11. [Open questions](#11-open-questions)
12. [Accepting the proposal](#12-accepting-the-proposal)

## 1. Summary

A service does something only when something calls it: an HTTP request, or an MCP client's tool call. Work that is due at a time, such as a report every night or a sync every 15 minutes, needs something outside the service to call it, such as a Kubernetes CronJob, a cloud scheduler or a crontab with `curl`. The timetable then lives outside the script, where the people who own the service's behavior can't read, review or validate it (G1, G2), and the service has to offer the scheduler an endpoint, and secure it.

The proposal adds:

- **`ScheduleListener`**: a listener whose `Schedules` are its timetable, as the lines of a crontab are. Each is a cron expression, with an optional time zone, and the workflow or agent to run when it is due, as `Workflow(@id)` or `Agent(@id)` with its `params`.
- **What a run reads**: each time a schedule is due is handled in an execution of its own, as a request is, with `schedule` in scope: its id, and when the run was due, as `time` and `date`. A workflow can't read the clock, so this is how it learns which day or hour it is about.
- **Outcomes as events**: nobody waits for a scheduled run, so how each one ended is an event in the app log: `run.completed`, `run.failed` or `run.skipped`.
- **A service that stays up**: `tessere run` keeps running until it is stopped, even when no listener holds anything open, as a disabled schedule listener doesn't.

Core and the runtime don't change: `ListenerContext` gives a listener all it needs, and nothing in it assumes a listener replies to anyone.

## 2. A schedule

```hcl
ScheduleListener(jobs) {
  Config {
    timezone = "Europe/Amsterdam"
  }

  Session {
    job = {{ schedule.id }}
  }

  Schedules [
    Schedule(daily-report) {
      description = "Yesterday's sales, every weekday at 7"
      cron = "0 7 * * MON-FRI"

      Workflow(@send-sales-report) {
        params = {
          day = {{ util.date(schedule.date).subtract(1, 'day').format('YYYY-MM-DD') }}
        }
      }
    }

    Schedule(sync-stock) {
      cron = {{ config.sync_cron }}
      timezone = "UTC"
      Workflow(@sync-stock)
    }

    Schedule(weekly-digest) {
      cron = "0 9 * * MON"
      Agent(@digest-writer) {
        params = { week = {{ schedule.date }} }
      }
    }
  ]
}
```

- **A crontab in the script.** The listener's `Schedules` are its lines: when, and what to run. The workflows they run are the script's like any other, and can be called by a route or an agent too.
- **One call per schedule.** A schedule runs exactly one workflow or agent. A job of several steps is a workflow, which can run others with `WorkflowStep`s, so that what happens, and in which order, is in one place.
- **Values from config.** `cron`, `timezone` and `enabled` are evaluated when the service starts, so that each environment can set its own, such as from an environment variable.

## 3. What a run reads

`params` and `Session` read `schedule`, beside `config`; `params` reads `session` too:

| Key        | Value                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------- |
| `id`       | The schedule's id                                                                        |
| `cron`     | Its cron expression                                                                      |
| `timezone` | The time zone it is read in                                                              |
| `time`     | When the run was due, ISO 8601 in UTC, as log timestamps are: `2026-11-23T06:00:00.000Z` |
| `date`     | The day it was due in the schedule's time zone, as `YYYY-MM-DD`                          |

A workflow can't read the clock: `util.date()` needs a value, so that a workflow gives the same result on every run, and a durable workflow can be replayed (DUR-005, DSL-102). A scheduled workflow is given the time instead. `time` is when the run was due, not when it happened to start, so it is the same on every replay; and a run for a day that failed can be repeated by calling the workflow with that day. `date` is the day in the schedule's time zone, since `util.date` works in UTC, in which a run at 00:30 in Amsterdam falls on the day before.

Each run's session has an id of its own, and what `Session` gives, as for a request (EXC-004), so its records can be told apart and followed.

## 4. When a schedule is due

**The expression** has five fields, or six with seconds first:

| Field        | Values                               | Also                                                   |
| ------------ | ------------------------------------ | ------------------------------------------------------ |
| Second       | `0`–`59`                             | Only in six fields, first                              |
| Minute       | `0`–`59`                             |                                                        |
| Hour         | `0`–`23`                             |                                                        |
| Day of month | `1`–`31`                             | `L`, the last day; `15W`, the weekday nearest the 15th |
| Month        | `1`–`12`, `JAN`–`DEC`                |                                                        |
| Day of week  | `0`–`7`, `SUN`–`SAT`, 0 and 7 Sunday | `5#2`, the second Friday; `FRI#L`, the last Friday     |

Each field takes `*`, lists (`1,15`), ranges (`MON-FRI`) and steps (`*/15`). The nicknames `@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight` and `@hourly` stand for the common expressions. When both a day of month and a day of week are given, either one makes the day due, as in every cron: `0 9 1 * MON` is due on the 1st, and on every Monday.

- **Refused when the service starts**: an expression that isn't valid, including one of seven fields and `@reboot`; one that is never due, such as `0 0 30 2 *`; and a time zone that isn't one. `tessere run` stops with an error that names the schedule and its place in the script: `Cannot build ScheduleListener/Schedule 'good-morning' at index.tess:52:9: The cron expression '0 25 * * MON-FRI' is not valid: Invalid value for hour: 25`. `tessere validate` can't check them yet (section 11).
- **Time zones.** A schedule's times are wall-clock times in its `timezone`, or else the listener's `Config.timezone`, or else UTC. A zone is named as in the IANA database, such as `Europe/Amsterdam`.
- **Daylight saving time**, as Vixie cron handles it. A time written without `*` or a step in its seconds, minutes and hours, such as `30 2 * * *` or `0 9,17 * * *`, is a fixed time. On the day the clocks go forward, one that falls in the hour they skip runs at the first time after it, the same day. On the day they go back, one in the hour they repeat runs once, the first time. Any other time is an interval, such as `*/15 * * * *`: those in the skipped hour don't run, and those in the repeated hour run twice. UTC has no daylight saving time, so the documentation recommends it for intervals.
- **On time, never early.** A run starts when its time has come, and each time runs at most once. A run never starts before its time, even when the clock is set back.
- **Late and missed times.** A run that starts late, such as after the host was suspended or the service was too busy, runs once, with the `time` it was due. `run.started` gives how late, as `delay`. The times missed meanwhile, and those while the service wasn't running, are not run: nothing is caught up (section 11).
- **Overlap.** When a schedule is due while its last run is still going, `overlap = "skip"`, the default, leaves that time out and emits `run.skipped`. `overlap = "allow"` runs it alongside.
- **Turned off.** `enabled = false` on the listener makes none of its schedules due; on a schedule, that one. A schedule that is turned off is still checked.

## 5. The listener

| Entry                                        | Default        | Meaning                                                                |
| -------------------------------------------- | -------------- | ---------------------------------------------------------------------- |
| `enabled`                                    | `true`         | Whether any of its schedules is due, evaluated when the service starts |
| `Config.timezone`                            | `UTC`          | The time zone of the schedules that name none                          |
| `Config.drainTimeout`                        | `10000`        | Milliseconds to let runs in flight finish when the service stops       |
| `Session`                                    |                | The session mapping, from `schedule`                                   |
| `Schedules`                                  |                | Required, at least one                                                 |
| A schedule's `cron`                          |                | Required, evaluated when the service starts                            |
| A schedule's `timezone`                      | The listener's | Its own time zone, evaluated when the service starts                   |
| A schedule's `overlap`                       | `skip`         | `skip` or `allow`                                                      |
| A schedule's `enabled`                       | `true`         | Whether it is ever due, evaluated when the service starts              |
| A schedule's `Workflow(@id)` or `Agent(@id)` |                | Exactly one, with `params`                                             |

- **Starting and stopping.** `start` resolves at once; the system log's `The schedule listener started` gives when each schedule is next due. `stop` stops waiting for new times, then lets the runs in flight finish, for up to `drainTimeout` milliseconds (LSN-002). A run can't be cancelled yet (WF-007), so after the timeout the listener names the schedules whose runs are still going, and stops.
- **Each time** is handled in an execution of its own (LSN-007). The listener reports a failed session mapping first, as `session.unmapped`; skips the time if it must; maps the call's `params`; runs the workflow or agent through the workflow resolver; and keeps its result as `workflow` or `agent`.
- **Events**, at most one of `info` or above for each time. None is public, since no client follows a scheduled run:

| Event              | Level | When                                                                                                                                          | Data                                                                                                                                                                                                          |
| ------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped` | warn  | The session mapping failed, didn't give an object, or gave `id`                                                                               | `schedule`, `error`. Comes first                                                                                                                                                                              |
| `run.started`      | debug | A schedule was due, and its run starts                                                                                                        | `schedule`, `workflow` or `agent`, `time`, `delay`                                                                                                                                                            |
| `run.completed`    | info  | The workflow or agent finished                                                                                                                | `schedule`, `workflow` or `agent`, `time`, `duration`                                                                                                                                                         |
| `run.skipped`      | warn  | The schedule was due while its last run was still going                                                                                       | `schedule`, `time`                                                                                                                                                                                            |
| `run.failed`       | error | The parameters couldn't be mapped, or the workflow or agent rejected them; the workflow or agent failed; or something the script didn't cause | `schedule`, `workflow` or `agent`, `time`; `reason`: `mapping`, `parameters`, `workflow`, `agent` or `internal`; `error`, for `mapping`; `problems`, for `parameters`; `duration`, for `workflow` and `agent` |

Parameters that can't be mapped, or that the workflow or agent rejects, are the script's mistake, since they come from the script and its config (LSN-009); the workflow hasn't started, so the listener's event says what is wrong. A workflow that fails reports its error itself, in `workflow.failed`; the listener's event says which schedule it was. With the reason `internal`, the error is in the system log, as for the HTTP listener's `request.failed`.

## 6. More than one instance

Every instance of a service runs every schedule: three replicas send a nightly report three times. Until instances can agree on which of them runs a time (section 11), a service with schedules runs on one instance, or turns its schedules off on the others:

```hcl
Config {
  run_schedules = %env(RUN_SCHEDULES, "true")%
}

ScheduleListener(jobs) {
  enabled = {{ config.run_schedules }}
  ...
}
```

A service that has to scale can also keep its schedules in a script of their own, run on one instance, which imports the workflows it shares with the rest (DSL-005).

## 7. How it works

```
Timetable (croner) ──next time──> ScheduleListener ──execute({ schedule })──> WorkflowCall ──workflowResolver──> Workflow or Agent
```

- **`Timetable`** reads a cron expression in a time zone, with [croner](https://github.com/Hexagon/croner): MIT, typed, and with no dependencies of its own. The listener uses it only to compute the next time an expression is due, after a given time, never to wait. It refuses seven fields and `@reboot`, which croner reads, and an expression that is never due, and counts a list or a range of values as fixed times, as Vixie cron does, where croner by default counts only a single value. Its tests pin the rules of section 4 on the days the clocks change in 2026, so that an upgrade of croner that changes them fails.
- **The listener waits itself**, with one timer for each schedule. A timer waits at most 60 seconds; when it fires, the listener reads the clock, and either runs the time that has come or waits again. So a wait longer than Node's timers allow, about 24.8 days, as for `@yearly`, works; a time is never run early, since a wake-up before it only waits again; and a change of the system clock delays a run by a minute at most. After a run starts, the next time is the first after now, which is what makes missed times not run.
- **`Schedule`** is the script type `ScheduleListener/Schedule`. Its expression and time zone are checked when it is built, so that an error names it and its place in the script; its timetable, in its own time zone or the listener's, is made when the listener gets its schedules.
- **`WorkflowCall` and `AgentCall`** are a schedule's calls, as the HTTP listener's are, without streaming.
- **`tessere run`** waits for its stop signal with a timer. Listening for a signal doesn't keep Node's process alive, so a service whose listeners hold nothing open, such as a schedule listener that is turned off, would otherwise end at once.

## 8. Changes to existing packages

| Package                      | Change                                                                                         | Files                                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@tessere/listener-schedule` | New                                                                                            | `packages/components/listener-schedule`                                                              |
| `@tessere/tessere`           | The Standard Distribution includes the schedule listener; `tessere run` stays up until stopped | `services.yaml`, `package.json`, `tsconfig.json`, `src/bin.ts`                                       |
| Examples                     | `hello-schedule`, the smallest scheduled service; the extended example uses every feature      | `examples/hello-schedule`, `examples/extended`                                                       |
| Documentation                | The Reference, the User Guide, the Internals and the logger SPEC's events                      | `docs/reference.md`, `docs/user-guide.md`, `docs/internals.md`, `packages/components/logger/SPEC.md` |

## 9. Alternatives considered

- **An external scheduler calling an HTTP route.** It works today, and copes with several instances, since the scheduler calls once. But the timetable lives outside the script, in a different place on each platform, where authors can't review or validate it; the service has to offer and secure an endpoint for it; and the workflow learns the time only if the caller sends it. It stays the way to go for a service on several instances, until instances can agree (section 11).
- **A crontab file.** Familiar to operators, but its lines name commands rather than workflows, and have no parameters, time zones or overlap; nothing in it can be checked against the workflows it starts (DSL-012). The listener's `Schedules` are the crontab instead, a block for each line.
- **A schedule on the workflow**, as `Workflow(report) { schedule = "0 2 * * *" }`. Shorter, but a workflow mustn't know what starts it (WF-009), and one workflow may be due at several times with different parameters.
- **A workflow that waits in a loop**, with a `DelayStep`. It needs a run that never ends, which outlives a restart only once workflows are durable (DUR-007), and it hides the timetable in steps.
- **Croner as the scheduler.** Croner can run a function on a schedule itself, with protection against overruns. But then croner, not the listener, would decide what a late or a missed time does, and the listener would neither drain runs nor report them; and the tests would depend on croner's timers. Using it only to compute times keeps those decisions in the listener.
- **A parser of our own.** No dependency, but daylight saving time, `L`, `W` and `#`, and how a day of month and a day of week combine are where cron implementations differ, and where they break. Croner is small and follows Vixie cron.
- **Other libraries.** `cron-parser` computes times as croner does, but depends on Luxon. `node-cron` runs its own timers, and doesn't compute times for others.
- **The name `CronListener`.** The familiar word, but it names the notation rather than what the listener does, and leaves no room for times that are not cron expressions (section 11). The specification already proposed `listener-schedule`.
- **`run.rejected`**, an outcome of its own for parameters that can't be mapped or are rejected, as the first draft had it. A schedule's parameters come from the script and its config, so they are the script's mistake, as the parameters an HTTP listener's handler gives are (LSN-009), and the run fails: `run.failed`, with the reason `mapping` or `parameters`, says what is wrong.

## 10. Phases

| Phase                        | Contents                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. The component             | `ScheduleListener`, `Schedule`, `Timetable`, `WorkflowCall` and `AgentCall`, with their tests                                                                                  |
| 2. Distribution and examples | The Standard Distribution includes the listener; `tessere run` stays up; `examples/hello-schedule` and the extended example; the Reference, the User Guide and the logger SPEC |
| Later                        | Section 11                                                                                                                                                                     |

## 11. Open questions

- **Several instances.** How do the instances of a service agree on which of them runs a time? A lock for each time, named after the listener, the schedule and the time, taken through a connector, such as Redis's `SET NX PX` or a PostgreSQL advisory lock, would let exactly one run it, without electing a leader. The agent uses tools through a contract in Core, `IToolProvider`, rather than depending on MCP; a lock could be a contract in the same way, written `lock = @redis` on the listener. It needs a Redis or PostgreSQL connector that works first.
- **Catching up.** Should a time missed while the service was down run when it starts? It needs the last time each schedule ran to be kept somewhere that outlives the service, as durable workflows will need (OQ-3), and a limit on how late is too late, as Kubernetes's `startingDeadlineSeconds`.
- **Checking when the script is validated.** `tessere validate` doesn't run components' code (CORE-017), so it can't check a cron expression or a time zone; `tessere run` refuses them. A format of the schema language for cron expressions and time zones, built into the DSL, could, if its parser and the listener's agree.
- **Times that aren't cron expressions.** `every = 300_000` for an interval from when the service started, and `at` for one time. Cron covers intervals aligned to the clock, which is usually what is meant.
- **Stopping a run that takes too long.** A run can't be cancelled yet (WF-007). With `overlap = "skip"`, a run that never ends skips every time after it; until then, the timeouts of connectors and agents bound a run.
- **Retrying a failed run**, before the next time it is due.
- **Trying a schedule.** A `tessere` command that lists when a script's schedules are next due, so that an author can check an expression, or runs one now.
- **Jitter**, so that many services due at `0 * * * *` don't all call the same system at once.
- **On failure.** Should a schedule be able to run a workflow when its run fails, such as to alert someone? Until then, `run.failed` is an error in the app log, which alerting can follow.
- **Checking what expressions read of `schedule`.** The DSL checks what an expression reads of `workflow` against the workflow's `Result` (DSL-122). The shape of `schedule` is fixed, so it could be checked too, if a manifest could declare the shape of a name it puts in scope.

## 12. Accepting the proposal

If the proposal is accepted:

- A new section of requirements, `LSCH-`, is added to the [listener-schedule SPEC](../../packages/components/listener-schedule/SPEC.md): the syntax of expressions and what is refused, time zones and the rules of daylight saving time, never early and at most once, late and missed times, overlap, `enabled`, the `schedule` value, how each time is run and how it ends, starting and draining, and the events. They get their ids then, since ids are never reused.
- LSN-006 names `ScheduleListener`, with cron expressions and time zones, as the Standard Distribution's schedule listener; the roadmap's P4 notes it; section 3.5 no longer lists `listener-schedule` as proposed.
- CLI-002 says that `tessere run` runs until it is stopped, whatever its listeners hold open.
- The [logger SPEC](../../packages/components/logger/SPEC.md)'s table of events adds the listener's, and DSL-092's table of what expressions read adds `schedule`.
- The open questions of section 11 become open questions of the specification.
