---
'@tessere/core': minor
'@tessere/distro': minor
'@tessere/expression-javascript': patch
'@tessere/listener-schedule': patch
---

Expressions work with dates and times with Tessere's own helpers, in every distribution and every engine, so a distribution needs no date library of its own: `util.std.date` takes a date as ISO 8601 text, epoch milliseconds or a `Date`, such as a database's driver gives, and gives ISO text of the same kind, a plain date, a plain time, a plain date-time, an instant or a date-time in a time zone. It adds and subtracts durations, given as `P1D` or `{ days: 1 }`, across summer time, counts the whole units between two dates with `diff` and gives the duration with `between`, compares with `compare`, `isBefore`, `isAfter` and `isSame`, moves to the start or end of a unit, rounds and sets fields, converts between time zones and kinds, gives the parts of a date, such as its day of the week and ISO week, and epoch milliseconds, writes a date with the tokens of Day.js, as `util.std.date.format(time, "YYYY-MM-DD HH:mm", "Europe/Amsterdam")`, or for a locale with `formatLocale`. There is no current time. Text that isn't a date, such as `2026-02-30`, an unknown time zone, unit or token, and a value a function can't take fail the expression with a clear error; `isValid` asks first. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.
