---
'tessere': minor
---

Scripts write `Telemetry`, with its values below it, on a workflow, a step, an agent, a listener, a route or a command: completion offers it and hover describes it. A listener's or a command's `traced = [...]` list of the session's values is refused, with a quick fix that removes it, and so is a `traced` map, with one that renames it to `Telemetry`.
