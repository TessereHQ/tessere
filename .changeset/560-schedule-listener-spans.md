---
'@tessere/listener-schedule': minor
---

**Breaking:** A schedule's run is traced as the script is written: in the listener's span, `ScheduleListener(jobs)`, rather than `schedule nightly`, with the schedule's span inside it, `Schedule(nightly)`, which holds the run of what it calls, each with `tessere.block.type`, `tessere.block.id`, and where its block is written, as `code.file.path` and `code.line.number`. `tessere.schedule.id` stays on the listener's span, for sampling rules, queries and alerts that used the old name.
