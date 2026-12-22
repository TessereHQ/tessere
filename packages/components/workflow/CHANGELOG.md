# @tessere/workflow

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** A workflow's run is traced as the script is written. Its span is named as the script reaches the workflow, `Workflow(@order)`, rather than `workflow order`, and each step's as the script writes it, `ConnectorStep(ask)`, rather than `step ask`, each with `tessere.block.type`, `tessere.block.id` and where its block is written, as `code.file.path` and `code.line.number`. A run whose parameters are refused has a span too, which fails with `WORKFLOW_INVALID_PARAMS`, with `tessere.outcome` `failed`. A step whose condition is false has a span, with `tessere.condition = false`, which ends at once and doesn't fail; a step with a condition gives its result as `tessere.condition`. A switch's span holds the span of the case that runs, `Case(premium)`, `Case` or `Default`, which holds the span of the case's step, such as `DataStep`; a for-each's run is in the span of its step, such as `ConnectorStep`, with `tessere.step.index`, rather than `step users item`. A run that an agent started as its tool carries the tool call's attributes. `tessere.workflow.id` and `tessere.step.id` stay on the spans that had them, for sampling rules, queries and alerts that used the old names. In the debugger, a run's frame is `Workflow(@order)` and a connector step's call `HttpConnector(@shop)`. `sourceAttributes` is gone: Core's `blockSpan` gives a block's `code.file.path` and `code.line.number`. A step type that runs a block of its own, such as a switch's case, gives it a span with `IStepRunner.runBlock`.

- [#580](https://github.com/TessereHQ/tessere/pull/580) [`7200ddc`](https://github.com/TessereHQ/tessere/commit/7200ddca3b64cd24fec3e56bf41c35be0dbe9ece) Thanks [@northern](https://github.com/northern)! - A workflow and each of its steps take `Telemetry`, values such as `order = {{ params.id }}`, which go on their spans in a trace as `tessere.telemetry.<name>` while telemetry is on, so that a trace can be found by what it was about and explains what happened. A step reads its own value under its id, also when it failed. A value that reads what a schema marks `sensitive` is recorded as `‹sensitive›`, and one that fails records nothing, never fails the step, and is reported once as a `telemetry.failed` warning and counted in `tessere.telemetry.failures`. With `TESSERE_TELEMETRY_CAPTURE`, a run's span captures its parameters (`params`) and its result (`results`), and each step's span its output (`outputs`), masked by their schemas, also those that a schema refused.

- [#582](https://github.com/TessereHQ/tessere/pull/582) [`565a3a5`](https://github.com/TessereHQ/tessere/commit/565a3a50f3d9a413b826a4af0ae77fe58bd0af5c) Thanks [@northern](https://github.com/northern)! - A workflow's signature says whether any of its schemas, or a workflow or an agent that one of its steps calls, at any depth, marks a value `sensitive`, as `holdsSensitive`, and `@tessere/schema`'s `calledMask` and `callees` give a block's `Telemetry` values the mask of a value that reads the result of a workflow or an agent it calls, by that callee's `Result`.

- [#583](https://github.com/TessereHQ/tessere/pull/583) [`2cfc48b`](https://github.com/TessereHQ/tessere/commit/2cfc48befdcf227f6345759ad1b1777264e9dfb0) Thanks [@northern](https://github.com/northern)! - While the operator captures `prompts`, which is experimental, the run of a workflow that an agent calls as a tool carries the tool call's arguments and result, as `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result`, masked by its `Params` and `Result`.

- [#584](https://github.com/TessereHQ/tessere/pull/584) [`2a6f1da`](https://github.com/TessereHQ/tessere/commit/2a6f1dae0780e096f5dd0a7402d86bc342bcc9a8) Thanks [@northern](https://github.com/northern)! - With `conditions` captured, the span of a step with a condition, and of an `AssertStep`, holds what its condition read, as `tessere.condition.reads`, such as `{"state.order.status":"awaiting stock"}`, also when the condition fails, and a `SwitchStep`'s span the value it switched on, as `tessere.switch.value`, each masked as the step's `Telemetry` values are: `‹sensitive›` where a schema marks what it reads `sensitive`.

- [#591](https://github.com/TessereHQ/tessere/pull/591) [`59804f1`](https://github.com/TessereHQ/tessere/commit/59804f195342cfd4f3cd239f6022c766b849fd65) Thanks [@northern](https://github.com/northern)! - `Telemetry` is a block of Tessere's, written with its values below it, as `Session` is, on a workflow and on each of its steps.

### Patch Changes

- [#561](https://github.com/TessereHQ/tessere/pull/561) [`e2265d2`](https://github.com/TessereHQ/tessere/commit/e2265d24fbd87ef61cc04b077d62998da1dc0828) Thanks [@northern](https://github.com/northern)! - The spans of a workflow and of its steps now give `code.line.number` as the line of the script they are written on, counted from 1, as an editor shows it, where they gave one less.

- [#579](https://github.com/TessereHQ/tessere/pull/579) [`952c637`](https://github.com/TessereHQ/tessere/commit/952c63706a2cc16140d857f9c8d67df2ae4bc5a7) Thanks [@northern](https://github.com/northern)! - A condition that gives neither `true` nor `false`, and a `LogStep` message that isn't text, fail with a message that says what kind of value they gave, such as `text` or `a number`, rather than the value, which could be personal data or a secret, and reached the logs and the trace.

## 0.3.1

### Patch Changes

- [#519](https://github.com/TessereHQ/tessere/pull/519) [`d2d4406`](https://github.com/TessereHQ/tessere/commit/d2d4406331217405e3caeb818720a7a4ce5572e4) Thanks [@northern](https://github.com/northern)! - A `Date` in the value of a step, or in a workflow's result, such as the timestamp of a database's row, is now its ISO text, such as `2026-03-01T10:00:00.000Z`, as the Reference says, at any depth, with a `Result` or without, so that a `Result` that asks for `date-time` takes it. The steps after it read that text from `state`, which `util.std.date` takes as it is, as `util.std.date.add(state.<id>, { days: 1 })`. Any other value with a `toJSON` method, such as a date that a helper of the distribution's own gives, is stored as what that method gives, such as a `URL` as its text, except binary data, such as a `Buffer`, which stays as it is. Any other object that isn't a plain one is now stored as a plain object of its own enumerable properties, as JSON writes it, so an `Error`, a `Map`, a `Set` or a `RegExp` is `{}`: `state.<id>.message` of a step that gave an `Error` is gone.

## 0.3.0

### Minor Changes

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - **Breaking:** The exports `CollectionStep`, `CollectionStepOptions` and `CollectionStepError` are now `ForEachStep`, `ForEachStepOptions` and `ForEachStepError`.

- [#363](https://github.com/TessereHQ/tessere/pull/363) [`9f4ab28`](https://github.com/TessereHQ/tessere/commit/9f4ab283963408e20cf348bcb6d8b868e2a67559) Thanks [@northern](https://github.com/northern)! - **Breaking:** The step `CollectionStep` is now `ForEachStep`: write `ForEachStep(users)` where a script wrote `CollectionStep(users)`. Its settings, and what it does, are the same. Its events, spans and debug frames give its type as `ForEachStep`.

- [#379](https://github.com/TessereHQ/tessere/pull/379) [`7bca3b4`](https://github.com/TessereHQ/tessere/commit/7bca3b454c802921fc6c69f49e51328802d5d704) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes services, workflows, expressions and tests that work.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
