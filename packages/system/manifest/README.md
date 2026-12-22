# @tessere/manifest

Reads Tessere component manifests, the `manifest.yaml` in which a component package declares the types it provides to scripts, and checks values against the types they declare.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You don't normally use it directly: the DSL and the runtime use it to validate scripts and to build components. Use it to write tools that read manifests, such as an editor extension.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/manifest
```

Requires Node.js 24 or later.

## Usage

Read a package's manifest, resolve its `$ref`s, then check the values of an instance against one of its types:

```ts
import { linkManifest, readManifest, ValuesChecker } from '@tessere/manifest';

// Finds the package as Node.js would from this file, without loading its code.
const manifest = await readManifest('@tessere/listener-http', import.meta.filename);
const { types } = linkManifest(manifest);
const checker = new ValuesChecker();

checker.check(types.HttpListener, {
  Config: { port: '8080' },
  Routes: [route],
});
// → { Config: { port: 8080 }, Routes: [route] }

checker.check(types.HttpListener, { Config: { port: 'abc' }, Routes: [route] });
// throws InvalidValuesError: Config.port must be an integer, not 'abc'
```

`readManifest` gives the manifest completed: each type marked `span` has `Telemetry`, the block whose values go on its span, which Tessere gives it. A tool that reads a `manifest.yaml` itself completes it with `completeManifest(manifest, packageName)`, which also refuses a manifest that declares `Telemetry` itself.

A string where the schema expects a number, an integer or a boolean is converted if it is written exactly as that value, such as `"8080"` or `"true"`, so values read from environment variables can be used where numbers are expected. Child blocks and run-time values accept anything, since they are instances and resolvers by then.

The manifest format is specified in [SPEC.md](SPEC.md).

## License

[Apache-2.0](LICENSE)
