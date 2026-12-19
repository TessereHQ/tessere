# @tessere/model-anthropic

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
