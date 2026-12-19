# @tessere/connector-soap

## 0.3.1

### Patch Changes

- [#496](https://github.com/TessereHQ/tessere/pull/496) [`663e8c2`](https://github.com/TessereHQ/tessere/commit/663e8c28a966ae746d2e05d6a2f367a678a541ce) Thanks [@northern](https://github.com/northern)! - The README and the manifest now say that a SOAP call that times out is never tried again, whatever `retryCount` and `idempotent` say.

- [#515](https://github.com/TessereHQ/tessere/pull/515) [`21732e6`](https://github.com/TessereHQ/tessere/commit/21732e6d9940d878b281dfa201c3e841bd375d26) Thanks [@northern](https://github.com/northern)! - A SOAP connector's step, or a SOAP listener's responder, without a `body` now sends the empty message for an operation whose element has no content or only optional elements, as `body = {}` does, instead of failing with `body is required`. An element that needs content is still refused.

## 0.3.0

### Minor Changes

- [#400](https://github.com/TessereHQ/tessere/pull/400) [`d64823e`](https://github.com/TessereHQ/tessere/commit/d64823ed1484815aa0bbb287895d5febb6d1adc9) Thanks [@northern](https://github.com/northern)! - The package ships a chapter for coding agents, which `tessere export skills` adds to the agent skill of each distribution that has it, so that an agent writes SOAP services whose answers fit their WSDL, faults that callers can act on, calls of SOAP services that tell each answer apart, and their tests.

## 0.2.1

### Patch Changes

- [#320](https://github.com/TessereHQ/tessere/pull/320) [`5235820`](https://github.com/TessereHQ/tessere/commit/5235820f127dad10ade43e2030562ead70688fe7) Thanks [@northern](https://github.com/northern)! - Its documentation, and the descriptions the editor shows, name a script's root block `Service`, and its config the service's.

## 0.2.0

### Minor Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - Tessere is now under the Apache License 2.0 (`Apache-2.0`), in place of GPL-3.0-only, and each package includes its `NOTICE`.

### Patch Changes

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The README says that Tessere is in beta, and that any release may include breaking changes.

- [#303](https://github.com/TessereHQ/tessere/pull/303) [`623c1d8`](https://github.com/TessereHQ/tessere/commit/623c1d87f0c8efd8afd041d249ebc3af27a48a21) Thanks [@northern](https://github.com/northern)! - The package publishes only its JavaScript and type declarations, without its TypeScript sources and source maps, so it installs smaller.
