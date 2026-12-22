---
description: >-
  Read it before you write a job that runs on a timetable: cron expressions in a time zone and the change of clocks,
  the time and the day in a workflow, a run that is due while the last one still goes or the service is down, several
  instances, stopping, failures, and how to test a schedule.
---

# Schedules

`tessere export components --type ScheduleListener` lists what the listener takes, and `--type ScheduleListener.Schedule` a schedule. These are a booking service's jobs:

```tess
ScheduleListener(jobs)
  // Turned off on all instances but one.
  enabled = {{ config.run_schedules === "true" }}
  Config
    // For the schedules that name none. Without it, UTC.
    timezone = "Europe/Amsterdam"
  Schedules
    // 08:00 in Amsterdam: 07:00 UTC in winter, 06:00 in summer.
    Schedule(reminders)
      cron = "0 8 * * *"
      Workflow(@remind-customers)
        params
          // The day in the schedule's time zone.
          day = {{ schedule.date }}

    Schedule(release-holds)
      cron = "*/10 * * * *"
      Workflow(@release-holds)
        params
          // When the run was due, in UTC: a workflow has no clock.
          now = {{ schedule.time }}
```

## Cron expressions

- **`validate` accepts any text and any time zone.** An expression that isn't valid, such as `0 25 * * *`, one that is never due, such as `0 0 30 2 *`, and a misspelt time zone stop the service when it starts. They fail each test that calls the listener, and none that calls the workflow.
- A day of the month and a day of the week combine with OR, as in cron: `0 9 1-7 * MON` runs on the first seven days and on every Monday. The first Monday is `0 9 * * MON#1`. `L` in the day of the month is its last day, and `7` is Sunday, as `0` and `SUN` are.
- **Times are those of the clock in the time zone:** the schedule's `timezone`, else the listener's, else UTC.
- On the days the clocks change, a fixed time, such as `30 2 * * *`, runs at 03:00 when the clocks skip 02:30, and once when they repeat it. A time with `*` or a step in its minutes or hours isn't due in the hour that the clocks skip, and is due twice in the hour that they repeat. So `*/10 * * * *` keeps its pace in real time, but `0 */2 * * *` runs three hours apart in spring and one in autumn, and `*/30 2 * * *` not at all on the day in spring. A schedule whose pace matters gets `timezone = "UTC"`.
- When the service starts, its system log gives the next time each schedule is due, in UTC, in `The schedule listener started`. Read it to check an expression.

## What a run has

`schedule` holds the `id`, `cron` and `timezone` of the schedule, and:

- **`time`:** when the run was due, ISO 8601 in UTC with milliseconds, as `2026-12-15T07:00:00.000Z`, also when it starts late. Nothing else gives the time, so pass it to the workflow.
- **`date`:** that day in the schedule's time zone, `2026-12-15`. `schedule.time.slice(0, 10)` is the day in UTC, which in Amsterdam is the day before until 01:00, or 02:00 in summer.

A value of the listener's `Session`, such as `day = {{ schedule.date }}`, is in each log record of the run, and, while telemetry is on, on every span of it, each as `tessere.session.<name>`: keep credentials, and personal data you don't want in traces, out of the `Session`. A `Telemetry` block puts values of your own on the run's span, as `tessere.telemetry.<name>`, such as `cron = {{ schedule.cron }}` below it, and a `Schedule` takes one for its own span, which also reads the run's result, such as `reminded = {{ workflow.reminded }}`. Both are evaluated once the run has ended. Neither reads `vars`.

`validate` doesn't check the keys of `schedule`: `schedule.tiem` is `undefined`, which the workflow's `Params` refuse when the run starts, or take as left out if the parameter is optional.

## Runs that don't happen

- **A run that is due while the last run of its schedule still goes is left out,** with the warning `run.skipped`, unless `overlap = "allow"`. Two schedules run side by side.
- **Nothing makes up for a time that passed while the service wasn't running:** a deploy over 08:00 loses that morning's reminders, and nothing reports it. A run that starts late, after the machine slept, runs once, with the `time` it was due.
- **A run that fails isn't tried again.** The next is when the schedule is due again. The app log has `run.failed` at `error`, with the reason `workflow`, and the workflow's own `workflow.failed`, with the error. Parameters that the workflow refuses give the reason `parameters` and the `problems`, and an expression of `params` that fails, such as `{{ schedule.x.y }}`, the reason `mapping` and its `error`. With `internal`, Tessere itself failed, and the system log has why.
- **The workflow's result goes nowhere:** `run.completed` doesn't hold it. Log what matters in the workflow.

## Several instances, and stopping

- **Each instance of the service runs every schedule,** such as each container of a deployment: nothing coordinates them. Turn the listener off on all but one, with `enabled` from the environment, as above. On several workers of one instance, `tessere run --workers`, it runs in the first only.
- **On Ctrl+C or SIGTERM** no run starts any more, and those that are running get `drainTimeout`, 10 seconds unless you set it. After that the system log warns `Runs were still going after the drain timeout`, and the connectors close: a run that still goes fails at its next call of one that holds a connection, such as a database's, with the reason `workflow`. The process ends when the runs do, or at once at a second signal. So give `drainTimeout` more than the longest run takes, and write a job that can stop anywhere and run again, as one statement in a database can.

## In tests

```tess
Test(reminds-at-eight-in-winter)
  Mocks
    Connector(@bookings)
      Call
        times = 1
        request
          query = @appointments-on
          params
            day = "2026-12-15"
        // ...
  // With Z: without it, the time is in the machine's time zone.
  Listener(@jobs)
    event
      schedule = "reminders"
      time = "2026-12-15T07:00:00Z"
  Expect
    reply
      outcome = "completed"
      result
        reminded = 2
```

- **The `time` must be one that the schedule is due at,** in its time zone, or the test fails with `is not due at`, and the next time it is. So a test at 07:00 UTC in winter and one at 06:00 in summer check the expression and the time zone together. Write it with `Z` or an offset, such as `+01:00`: `2026-12-15T08:00:00` passes on a machine in Amsterdam, and fails on one in UTC, as CI's may be.
- The `reply` has the `outcome`, `completed` or `failed`, and the workflow's `result`.
- A test runs a schedule also when it is turned off, and never leaves one out, so `enabled`, `overlap`, missed times and stopping are seen only with `tessere run`. A cron expression with seconds, such as `*/5 * * * * *`, shows them in a minute.
