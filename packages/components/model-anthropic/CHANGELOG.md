# @tessere/model-anthropic

## 0.5.2

### Patch Changes

- [#616](https://github.com/TessereHQ/tessere/pull/616) [`9fa741e`](https://github.com/TessereHQ/tessere/commit/9fa741ea959a571290156e8e5824b4753d25a331) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@anthropic-ai/sdk` to `^1.25.0`.

## 0.5.1

### Patch Changes

- [#594](https://github.com/TessereHQ/tessere/pull/594) [`ec91e78`](https://github.com/TessereHQ/tessere/commit/ec91e78e8560874652031c7bfcb2a94455d8b2ab) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@anthropic-ai/sdk` to `^1.24.0`. A reply that Claude ends because its output didn't match the schema asked for now fails the call with `MODEL_CALL_FAILED`, rather than being taken as an answer or having its tool calls run.

## 0.5.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** Each call's span is named after the model as the script reaches it, such as `AnthropicModel(@claude)` for a step's `model = @claude`, where it was `chat <model>`, and says where the model is written, as `code.file.path` and `code.line.number`. It is the child of the agent's run or of the prompt step that calls the model. Sampling rules, saved queries and alerts on the old name move to `gen_ai.request.model`. In the debugger, a prompt step's calls of the model are in the frame `AnthropicModel(@claude)`.

- [#583](https://github.com/TessereHQ/tessere/pull/583) [`2cfc48b`](https://github.com/TessereHQ/tessere/commit/2cfc48befdcf227f6345759ad1b1777264e9dfb0) Thanks [@northern](https://github.com/northern)! - With `TESSERE_TELEMETRY_CAPTURE=prompts`, experimental, the span of each call to the model carries its instructions, the messages it was sent and its reply, as OpenTelemetry's `gen_ai.system_instructions`, `gen_ai.input.messages` and `gen_ai.output.messages`.

## 0.4.0

### Minor Changes

- [#510](https://github.com/TessereHQ/tessere/pull/510) [`49aa2e1`](https://github.com/TessereHQ/tessere/commit/49aa2e129f7eaa60649c941c5b969701501c5ae8) Thanks [@northern](https://github.com/northern)! - **Breaking:** The `timeout` of an `AnthropicModel` and an `OpenAIModel` is now the longest silence, before the reply begins and within it, rather than the time one call may take, as a `BedrockModel`'s already is. A reply that stops halfway now fails the call after `timeout` milliseconds, with `MODEL_CALL_FAILED`, instead of holding it for as long as the connection lasts, while a long reply that keeps coming is never cut off. A reply that stalls before a client following the run was shown any of its text is tried again, up to `retryCount` times.

### Patch Changes

- [#514](https://github.com/TessereHQ/tessere/pull/514) [`d2c8b6d`](https://github.com/TessereHQ/tessere/commit/d2c8b6dc5701b9bdf8b2ae8e895eccdedb232470) Thanks [@northern](https://github.com/northern)! - A `Result` with a `map(...)`, or an object with `additionalProperties = true`, is asked for in the model's instructions, since structured output takes only closed objects, so the model is no longer told that there are no keys to give.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@anthropic-ai/sdk` to `^1.22.0`.

## 0.3.0

### Minor Changes

- [#409](https://github.com/TessereHQ/tessere/pull/409) [`7655075`](https://github.com/TessereHQ/tessere/commit/76550756a45a721100fa3bc8987351dfbc051b93) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes agents, prompt steps, their tools and their tests that work, with the settings that fit each provider's models.

## 0.2.2

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.1

### Patch Changes

- [#307](https://github.com/TessereHQ/tessere/pull/307) [`80005f6`](https://github.com/TessereHQ/tessere/commit/80005f6cc273d1efe125e167f1a8562558c74477) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@anthropic-ai/sdk` to `^1.18.0`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
