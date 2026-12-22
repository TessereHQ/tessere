---
'@tessere/agent': minor
---

An `Agent` takes `Telemetry`, whose values, read from its `params` and its answer, `result`, go on the span of each run as `tessere.telemetry.<name>`, as `AgentStep` and `PromptStep` take it, as every step does. An agent's run captures its parameters and its answer with `params` and `results`, and its model calls their instructions, messages and replies with `prompts`, which is experimental, with what the agent's and its tools' schemas mark `sensitive` masked. A value that reads an agent's answer, in its own `Telemetry`, a step's or a route's, is masked when a tool returns a `sensitive` value the model may repeat.
