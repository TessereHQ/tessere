# @tessere/model-bedrock

## 0.4.2

### Patch Changes

- [#616](https://github.com/TessereHQ/tessere/pull/616) [`9fa741e`](https://github.com/TessereHQ/tessere/commit/9fa741ea959a571290156e8e5824b4753d25a331) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@aws-sdk/client-bedrock-runtime` to `^3.1198.0`.

## 0.4.1

### Patch Changes

- [#594](https://github.com/TessereHQ/tessere/pull/594) [`ec91e78`](https://github.com/TessereHQ/tessere/commit/ec91e78e8560874652031c7bfcb2a94455d8b2ab) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@aws-sdk/client-bedrock-runtime` to `^3.1195.0`.

## 0.4.0

### Minor Changes

- [#563](https://github.com/TessereHQ/tessere/pull/563) [`c6c6d93`](https://github.com/TessereHQ/tessere/commit/c6c6d93dcf6aec5081d4bda6ed4f90038fb35d5f) Thanks [@northern](https://github.com/northern)! - **Breaking:** Each call's span is named after the model as the script reaches it, such as `BedrockModel(@claude)` for a step's `model = @claude`, where it was `chat <model>`, and says where the model is written, as `code.file.path` and `code.line.number`. It is the child of the agent's run or of the prompt step that calls the model. Sampling rules, saved queries and alerts on the old name move to `gen_ai.request.model`. In the debugger, a prompt step's calls of the model are in the frame `BedrockModel(@claude)`.

- [#583](https://github.com/TessereHQ/tessere/pull/583) [`2cfc48b`](https://github.com/TessereHQ/tessere/commit/2cfc48befdcf227f6345759ad1b1777264e9dfb0) Thanks [@northern](https://github.com/northern)! - With `TESSERE_TELEMETRY_CAPTURE=prompts`, experimental, the span of each call to the model carries its instructions, the messages it was sent and its reply, as OpenTelemetry's `gen_ai.system_instructions`, `gen_ai.input.messages` and `gen_ai.output.messages`.

## 0.3.1

### Patch Changes

- [#514](https://github.com/TessereHQ/tessere/pull/514) [`d2c8b6d`](https://github.com/TessereHQ/tessere/commit/d2c8b6dc5701b9bdf8b2ae8e895eccdedb232470) Thanks [@northern](https://github.com/northern)! - A `Result` with a `map(...)`, or an object with `additionalProperties = true`, is asked for in the model's instructions, since structured output takes only closed objects, so the model is no longer told that there are no keys to give.

- [#481](https://github.com/TessereHQ/tessere/pull/481) [`b64f439`](https://github.com/TessereHQ/tessere/commit/b64f439d9cba53b64133432e0b9ffd7c71d0c105) Thanks [@northern](https://github.com/northern)! - A `BedrockModel` signs its calls with the script's `accessKeyId` and `secretAccessKey` also when the machine has `AWS_BEARER_TOKEN_BEDROCK`, and a service that gives only one of the two is refused when it starts, rather than fail on every call.

- [#551](https://github.com/TessereHQ/tessere/pull/551) [`4bb93b3`](https://github.com/TessereHQ/tessere/commit/4bb93b3877d25fb580de1a45a18d394c05668d2c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@aws-sdk/client-bedrock-runtime` to `^3.1192.0`.

## 0.3.0

### Minor Changes

- [#409](https://github.com/TessereHQ/tessere/pull/409) [`7655075`](https://github.com/TessereHQ/tessere/commit/76550756a45a721100fa3bc8987351dfbc051b93) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes agents, prompt steps, their tools and their tests that work, with the settings that fit each provider's models.

## 0.2.2

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.1

### Patch Changes

- [#307](https://github.com/TessereHQ/tessere/pull/307) [`80005f6`](https://github.com/TessereHQ/tessere/commit/80005f6cc273d1efe125e167f1a8562558c74477) Thanks [@dependabot](https://github.com/apps/dependabot)! - Updates `@aws-sdk/client-bedrock-runtime` to `^3.1186.0`.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
