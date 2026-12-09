# @tessere/project

The Tessere project: the root of a script, which instantiates and starts its components.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices. You normally use it through `@tessere/tessere` or a distribution that includes it, by writing its types in a Tessere script.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/project
```

Requires Node.js 24 or later.

## From TypeScript

Without a script, such as with [`@tessere/framework`](../../framework), create a `Project` with its attributes, as a `Project` block writes them, and its `Config`, then give it its components:

```ts
import { Config } from '@tessere/config';
import { Project } from '@tessere/project';

const project = new Project({ title: 'Hello Workflow', version: '1.0.0' }, new Config({ greeting: 'Hello' }));
project.setWorkflows([greet]);
project.setListeners([api]);
```

The attributes are `title`, which is required, and `description`, `version`, `authors` and `license`. Without a `Config`, the project's config is empty.

## License

[Apache-2.0](LICENSE)
