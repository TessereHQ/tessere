# @tessere/agent

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** An agent's spans mirror the script. A run's span is named as the script reaches the agent, such as `Agent(@support)`, where it was `invoke_agent support`, and starts before its parameters are checked, so that a run whose parameters are refused has a span that fails with `WORKFLOW_INVALID_PARAMS`. A tool has no `execute_tool` span any more: its span is that of the workflow, agent or connector it runs, such as `Workflow(@find-order)`, `Agent(@billing)` or `McpConnector(@github)`, which carries the tool call's `gen_ai.tool.name` and `gen_ai.tool.call.id`, its `gen_ai.operation.name`, `execute_tool`, but on an agent's span, which keeps `invoke_agent`, and for a connector's tool with a `prefix`, the name the model used as `tessere.tool.name`. A call that fails before its workflow, agent or connector starts, such as one whose bound parameters have no value, now has its call block's failed span, of that name, which the agent records in its place. A tool the model names that the agent doesn't have now fails no span: alerts on the old `execute_tool` span's `unknown_tool` failure move to the `tool.failed` event, which names the tool, in the span of `Agent(@id)`. A model call's span is named after the model, such as `AnthropicModel(@claude)`, where it was `chat <model>`. Each span carries `tessere.block.type`, `tessere.block.id` and where its block is written, as `code.file.path` and `code.line.number`. Saved queries, sampling rules and alerts on the old names move to attributes such as `gen_ai.agent.name`, `gen_ai.tool.name` and `gen_ai.request.model`. In the debugger, the frames gain the `@` too: `Agent(@support)`, `Workflow(@find-order)`, `Connector(@github)`, `McpConnector(@github)` and a prompt step's `AnthropicModel(@claude)`. A model type built on `AbstractModel` gives it its `$source` after its `$telemetry`, and its `getType()`, which is `Model` unless it gives its own.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A workflow's signature says whether any of its schemas, or a workflow or an agent that one of its steps calls, at any depth, marks a value `sensitive`, as `holdsSensitive`, and `@tessere/schema`'s `calledMask` and `callees` give a block's `Telemetry` values the mask of a value that reads the result of a workflow or an agent it calls, by that callee's `Result`.

- [#583](https://github.com/TessereHQ/tessere/pull/583) [`2cfc48b`](https://github.com/TessereHQ/tessere/commit/2cfc48befdcf227f6345759ad1b1777264e9dfb0) Thanks [@northern](https://github.com/northern)! - An `Agent` takes `Telemetry`, whose values, read from its `params` and its answer, `result`, go on the span of each run as `tessere.telemetry.<name>`, as `AgentStep` and `PromptStep` take it, as every step does. An agent's run captures its parameters and its answer with `params` and `results`, and its model calls their instructions, messages and replies with `prompts`, which is experimental, with what the agent's and its tools' schemas mark `sensitive` masked. A value that reads an agent's answer, in its own `Telemetry`, a step's or a route's, is masked when a tool returns a `sensitive` value the model may repeat.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - `Telemetry` is a block of Tessere's, written with its values below it, as `Session` is, on an `Agent`, an `AgentStep` and a `PromptStep`. A value of an agent's `Telemetry` that fails is reported as its `telemetry.failed` warning, and counted in `tessere.telemetry.failures`.

## 0.4.0

### Minor Changes

- [#514](https://github.com/TessereHQ/tessere/pull/514) [`d2c8b6d`](https://github.com/TessereHQ/tessere/commit/d2c8b6dc5701b9bdf8b2ae8e895eccdedb232470) Thanks [@northern](https://github.com/northern)! - **Breaking:** A `map(...)` in an agent's or a prompt step's `Result`, or an object with `additionalProperties = true`, now reaches the model open, so that it may give the keys, rather than closed to every key. A model type you wrote for a provider whose structured output takes only closed objects has its requests refused for such a `Result`: check `isOpen` on the schema, and put a `Result` that is open in the instructions instead.

### Patch Changes

- [#510](https://github.com/TessereHQ/tessere/pull/510) [`49aa2e1`](https://github.com/TessereHQ/tessere/commit/49aa2e129f7eaa60649c941c5b969701501c5ae8) Thanks [@northern](https://github.com/northern)! - The agent skill's chapter now says that a `PromptStep`'s only limit, its model's `timeout`, is the longest silence of the reply, not the whole call.

## 0.3.0

### Minor Changes

- [#409](https://github.com/TessereHQ/tessere/pull/409) [`7655075`](https://github.com/TessereHQ/tessere/commit/76550756a45a721100fa3bc8987351dfbc051b93) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes agents, prompt steps, their tools and their tests that work, with the settings that fit each provider's models.

## 0.2.2

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.1

### Patch Changes

- [#317](https://github.com/TessereHQ/tessere/pull/317) [`f9b3c40`](https://github.com/TessereHQ/tessere/commit/f9b3c40f96100f1492988105ab6dbb772b75d4df) Thanks [@northern](https://github.com/northern)! - An agent reads a model's reply that opens a code fence and never closes it at once. A long such reply could take seconds.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
