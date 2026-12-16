---
'@tessere/workflow': patch
'@tessere/tessere': patch
'@tessere/tessere-cli': patch
---

A `util.date` in the value of a step, or in a workflow's result, is now its ISO text, such as `2026-03-01T10:00:00.000Z`, as the Reference says, at any depth, with a `Result` or without: a `Result` that asks for `date-time` takes it, and a result with `any` no longer gives the date's insides. The steps after it read that text from `state`; `util.date(state.<id>)` makes it a date again. Any other value with a `toJSON` method is stored as what that method gives, such as a `URL` as its text, except binary data, such as a `Buffer`, which stays as it is. Any other object that isn't a plain one is now stored as a plain object of its own enumerable properties, as JSON writes it, so an `Error`, a `Map`, a `Set` or a `RegExp` is `{}`: `state.<id>.message` of a step that gave an `Error` is gone.
