# @tessere/service

The Tessere service: the root of a script, which instantiates and starts its components.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/service
```

Requires Node.js 24 or later.

## From TypeScript

Without a script, such as with [`@tessere/framework`](../../framework), create a `Service` with its attributes, as a `Service` block writes them, and its `Config`, then give it its components:

```ts
import { Config } from '@tessere/config';
import { Service } from '@tessere/service';

const service = new Service({ name: 'Hello Workflow', version: '1.0.0' }, new Config({ greeting: 'Hello' }));
service.setWorkflows([greet]);
service.setListeners([api]);
```

The attributes are `name`, which is required, and `description`, `version`, `authors` and `license`. Without a `Config`, the service's config is empty.

## License

[Apache-2.0](LICENSE)
