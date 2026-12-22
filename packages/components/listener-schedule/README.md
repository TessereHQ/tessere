# @tessere/listener-schedule

Schedule listener component for Tessere: starts workflows and agents on a timetable, written as cron expressions.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

> A draft: the design is in [the proposal](../../../docs/proposals/schedule-listener.md).

## Usage

A `ScheduleListener` is your service's crontab. Each `Schedule` is one line of it: a cron expression, and the workflow or agent to run when it is due.

```text
ScheduleListener(jobs)
  Config
    timezone = "Europe/Amsterdam"

  Schedules
    Schedule(daily-report)
      description = "Yesterday's sales, every weekday at 7"
      cron = "0 7 * * MON-FRI"

      Workflow(@send-sales-report)
        params
          day = {{ util.std.date.subtract(schedule.date, { days: 1 }) }}

    Schedule(weekly-digest)
      cron = "0 9 * * MON"
      Agent(@digest-writer)
        params
          week = {{ schedule.date }}
```

Nobody waits for a scheduled run, so there are no responders: how each run ended is written to the app log, as `run.completed`, `run.failed` or `run.skipped`. [examples/hello-schedule](../../../examples/hello-schedule/index.tess) is a small service to try.

## The listener

| Entry                 | Default | Meaning                                                                                                                                                                                             |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`         |         | A description                                                                                                                                                                                       |
| `enabled`             | `true`  | Whether any of its schedules runs. Evaluated when the service starts                                                                                                                                |
| `Config.timezone`     | `UTC`   | The time zone of the schedules that name none, such as `Europe/Amsterdam`                                                                                                                           |
| `Config.drainTimeout` | `10000` | Milliseconds that runs in flight get to finish when the service stops                                                                                                                               |
| `Session`             |         | Attributes of each run's session, from `schedule`                                                                                                                                                   |
| `traced`              |         | Names of `Session` values that also go on the span of each run, as `tessere.session.<name>`, while telemetry is on, or a map of values of your own, as `tessere.traced.<name>`. Never personal data |
| `Schedules`           |         | Required: one or more `Schedule` blocks                                                                                                                                                             |

## A schedule

| Entry                           | Default        | Meaning                                                                                 |
| ------------------------------- | -------------- | --------------------------------------------------------------------------------------- |
| `description`                   |                | A description                                                                           |
| `cron`                          |                | Required: when it is due. Evaluated when the service starts, so it can come from config |
| `timezone`                      | The listener's | The time zone of its times. Evaluated when the service starts                           |
| `overlap`                       | `skip`         | What happens when it is due while its last run is still going: `skip` or `allow`        |
| `enabled`                       | `true`         | Whether it is ever due. Evaluated when the service starts                               |
| `Workflow(@id)` or `Agent(@id)` |                | Required, exactly one: what it runs, with `params`                                      |

A call's `params` read `config`, `schedule` and `session`, and are checked against the `Params` of what it runs. `Session` reads `config` and `schedule`.

### What a run reads

| `schedule.` | Value                                                                     |
| ----------- | ------------------------------------------------------------------------- |
| `id`        | The schedule's id                                                         |
| `cron`      | Its cron expression                                                       |
| `timezone`  | The time zone it is read in                                               |
| `time`      | When the run was due, ISO 8601 in UTC, such as `2026-11-23T06:00:00.000Z` |
| `date`      | The day it was due in the schedule's time zone, such as `2026-11-23`      |

A workflow can't read the current time, so pass it the time it is about: `schedule.time` or `schedule.date`. They are when the run was due, not when it happened to start, so a run gives the same result when it is repeated, and you can run the workflow again for a day that failed.

Use `schedule.date` for the day, rather than `schedule.time`, which is in UTC, in which 00:30 in Amsterdam is the day before. `util.std.date` reads both, and gives the day before as `util.std.date.subtract(schedule.date, { days: 1 })`, or the time in the schedule's own time zone as `util.std.date.toZone(schedule.time, schedule.timezone)`.

## Cron expressions

Five fields, or six with seconds first:

```
┌───────────── minute (0–59)
│ ┌───────────── hour (0–23)
│ │ ┌───────────── day of month (1–31)
│ │ │ ┌───────────── month (1–12, or JAN–DEC)
│ │ │ │ ┌───────────── day of week (0–7, or SUN–SAT; 0 and 7 are Sunday)
│ │ │ │ │
* * * * *
```

| Expression        | Due                                                           |
| ----------------- | ------------------------------------------------------------- |
| `0 7 * * MON-FRI` | At 07:00, Monday to Friday                                    |
| `*/15 * * * *`    | Every 15 minutes                                              |
| `0 9,17 * * *`    | At 09:00 and 17:00                                            |
| `30 2 1 * *`      | At 02:30 on the 1st of every month                            |
| `0 0 L * *`       | At midnight on the last day of every month                    |
| `0 9 * * 1#1`     | At 09:00 on the first Monday of every month                   |
| `0 18 * * FRI#L`  | At 18:00 on the last Friday of every month                    |
| `0 8 15W * *`     | At 08:00 on the weekday nearest the 15th                      |
| `*/10 * * * * *`  | Every 10 seconds (six fields)                                 |
| `@daily`          | At midnight; also `@hourly`, `@weekly`, `@monthly`, `@yearly` |

A field takes `*`, lists (`1,15`), ranges (`MON-FRI`) and steps (`*/15`). Two things to know:

- **A day of month and a day of week together mean either.** `0 9 1 * MON` is due on the 1st of the month, and on every Monday, as in every cron.
- **Mistakes stop the service when it starts.** An expression that isn't valid, one that is never due, such as `0 0 30 2 *`, and a time zone that isn't one make `tessere run` stop with an error that names the schedule and its line. `tessere validate` doesn't check them yet.

## Time zones and daylight saving time

A schedule's times are wall-clock times in its time zone: its own `timezone`, else the listener's, else UTC. Name a zone as the IANA database does, such as `Europe/Amsterdam` or `America/New_York`.

On the days the clocks change, cron follows Vixie cron's rules:

- **A fixed time**, written without `*` or a step in its minutes and hours, such as `30 2 * * *` or `0 9,17 * * *`, runs once a day. When the clocks go forward past it, it runs at the first time after the gap; when they go back and repeat it, it runs the first time.
- **An interval**, such as `*/15 * * * *`, doesn't run the times the clocks skip, and runs the times they repeat twice.

UTC has no daylight saving time, so use it for intervals that must not skip or repeat.

## When a run is late, or still going

- A run never starts before its time, even when the clock is set back.
- A run that starts late, such as after the host was suspended, runs once, with the `time` it was due. The times missed meanwhile, and those while the service wasn't running, are not run.
- With `overlap = "skip"`, the default, a schedule that is due while its last run is still going leaves that time out, and writes `run.skipped`. With `overlap = "allow"`, the runs go side by side.

## Running more than one instance

Every instance of a service runs every schedule: three replicas send a nightly report three times. Run a service with schedules on one instance, or turn its schedules off on the others, such as with an environment variable:

```text
Config
  run_schedules = %env(RUN_SCHEDULES, "true")%

ScheduleListener(jobs)
  enabled = {{ config.run_schedules }}
  …
```

Workers are not instances: a service that runs on several workers, with `TESSERE_WORKERS`, runs its schedules in its first worker only, by itself, so that each schedule runs once on each instance.

## Events

| Event              | Level | When                                                                                                                               |
| ------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `session.unmapped` | warn  | The `Session` failed, didn't give an object, or gave `id`                                                                          |
| `run.started`      | debug | A schedule was due, and its run starts                                                                                             |
| `run.completed`    | info  | The workflow or agent finished                                                                                                     |
| `run.skipped`      | warn  | The schedule was due while its last run was still going                                                                            |
| `run.failed`       | error | Its parameters couldn't be mapped, or the workflow or agent rejected them, mistakes in the script; or the workflow or agent failed |

Each time a schedule is due ends in exactly one of `run.completed`, `run.skipped` and `run.failed`. The [Reference](../../../docs/reference.md#schedulelistener-events) lists their data.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/listener-schedule
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
