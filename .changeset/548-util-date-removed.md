---
'@tessere/tessere': minor
'@tessere/tessere-cli': minor
---

**Breaking:** `util.date` and Day.js are gone: work with dates with `util.std.date`, Tessere's own, in every distribution and every engine, which gives ISO text rather than a date object. `util.date(day).add(30, "day").format("YYYY-MM-DD")` is `util.std.date.add(day, { days: 30 })`, `a.isBefore(b)` is `util.std.date.isBefore(a, b)`, and `format` takes the same tokens: `util.std.date.format(time, "D MMM YYYY")`. Text that isn't a date now fails the expression, rather than giving `Invalid Date`, and text without an offset is a plain date or date-time, rather than one in UTC. `@tessere/tessere/util` and `@tessere/tessere-cli/util` no longer export `date`.
