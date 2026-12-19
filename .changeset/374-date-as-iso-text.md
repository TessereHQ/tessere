---
'@tessere/workflow': patch
'@tessere/tessere': patch
'@tessere/tessere-cli': patch
---

A `Date` in the value of a step, or in a workflow's result, such as the timestamp of a database's row, is now its ISO text, such as `2026-03-01T10:00:00.000Z`, as the Reference says, at any depth, with a `Result` or without, so that a `Result` that asks for `date-time` takes it. The steps after it read that text from `state`, which `util.std.date` takes as it is, as `util.std.date.add(state.<id>, { days: 1 })`. Any other value with a `toJSON` method, such as a date that a helper of the distribution's own gives, is stored as what that method gives, such as a `URL` as its text, except binary data, such as a `Buffer`, which stays as it is. Any other object that isn't a plain one is now stored as a plain object of its own enumerable properties, as JSON writes it, so an `Error`, a `Map`, a `Set` or a `RegExp` is `{}`: `state.<id>.message` of a step that gave an `Error` is gone.
