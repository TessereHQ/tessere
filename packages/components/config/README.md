# @tessere/config

The service's global configuration for Tessere scripts.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

It provides `Config`, the service's global configuration, whose expressions read `process`, and `ProcessValues`, the shared service that gives a distribution's `process`: `pid`, `arch`, `platform`, `cpus`, `memory` and `hostname`, or the subset a service definition names. See [SPEC.md](SPEC.md).

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/config
```

Requires Node.js 24 or later.

## License

[Apache-2.0](LICENSE)
