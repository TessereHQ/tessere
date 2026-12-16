---
'@tessere/schema': minor
---

`checkValue` now checks, and gives, a value that has a `toJSON` method, such as a `Date` or a Day.js date, as what that method gives, at any depth, so that a date is its ISO text, which `date-time` accepts. The new `toData` gives a value as data in the same way, as a copy, or, with `{ copy: false }`, without copying what is already data.
