# @tessere/model-bedrock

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
