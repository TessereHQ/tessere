# Tessere

A runtime for microservices.

Tessere is a TypeScript monorepo of independently published npm packages under the `@tessere` scope. Applications depend on `@tessere/framework`, which pulls in the components it is built on.

> The packages are scaffolding for now: they contain placeholder exports only.

## Packages

| Package | Path | Purpose |
| --- | --- | --- |
| `@tessere/core` | [packages/components/core](packages/components/core) | Shared interfaces and types used across the project |
| `@tessere/http-connector` | [packages/components/http-connector](packages/components/http-connector) | HTTP connector component |
| `@tessere/workflow` | [packages/components/workflow](packages/components/workflow) | Workflow component |
| `@tessere/framework` | [packages/framework](packages/framework) | The framework applications use; depends on the components |

Dependencies flow one way: the framework depends on components, and components may depend on `core`. Components never depend on the framework. Code shared between components belongs in `core` or another component, not in the framework.

## Repository layout

```
tessere/
├── package.json            Root: npm workspaces and scripts (private, never published)
├── tsconfig.base.json      Compiler options shared by every package
├── tsconfig.json           Solution file: lists every package for `tsc -b`
├── scripts/clean.mjs       Removes all build output
└── packages/
    ├── components/
    │   ├── core/
    │   ├── http-connector/
    │   └── workflow/
    └── framework/
```

Each package has the same shape:

```
<package>/
├── package.json            Name, exports, dependencies
├── tsconfig.json           Extends tsconfig.base.json; compiles src/ to dist/
├── src/                    TypeScript source
└── dist/                   Build output (git-ignored, published)
```

## Getting started

Requires Node 24 (see [.nvmrc](.nvmrc)).

```bash
nvm use
npm install
npm run build
```

`npm install` links every workspace into `node_modules/@tessere/` as a symlink to its folder, so packages use each other's local code without publishing. Opening one of those folders shows the whole package, `src/` included, but imports resolve only to the compiled `dist/` through each package's `exports` field.

That means a package sees changes in another package only after it is rebuilt. While developing, keep a watch build running:

```bash
npx tsc -b --watch
```

## Scripts

Run these from the repository root:

| Command | What it does |
| --- | --- |
| `npm run build` | Builds every package in dependency order with `tsc -b`. Unchanged packages are skipped. |
| `npm run typecheck` | Type-checks every package without writing output. |
| `npm run clean` | Deletes every package's `dist/` and `tsconfig.tsbuildinfo`. |
| `npm test` | Runs each package's `test` script. No package has one yet. |

To run a script in a single package, use `-w`, for example `npm run build -w @tessere/core`.

## TypeScript setup

- **Shared options** live in [tsconfig.base.json](tsconfig.base.json): strict mode, `module: nodenext`, declaration files and source maps. Every package is a `composite` project, so `tsc -b` can build them separately and in order.
- **Build order** comes from `references`. The root [tsconfig.json](tsconfig.json) lists every package, and each package lists the packages it imports from.
- **Packages are ES modules** (`"type": "module"`). Relative imports need the `.js` extension, even in `.ts` files: `import { x } from './x.js'`.
- **Type-only imports need the `type` keyword**, because `verbatimModuleSyntax` is on: `import type { Component } from '@tessere/core'`.

## Adding a component

1. Create `packages/components/<name>/` with `src/index.ts`, plus a `package.json` and `tsconfig.json` copied from an existing component. Set `"name"` to `@tessere/<name>`.
2. Add `{ "path": "packages/components/<name>" }` to the `references` in the root [tsconfig.json](tsconfig.json).
3. Run `npm install` to link the new workspace.

To make one package depend on another, for example `workflow` on `core`:

1. Add the dependency: `npm install @tessere/core -w @tessere/workflow`.
2. Add `{ "path": "../core" }` to the `references` in `packages/components/workflow/tsconfig.json`.

Use `dependencies`, not `devDependencies`, for other `@tessere` packages, including ones imported only for types. The published `.d.ts` files import from them, so consumers need them installed.

## Publishing

Every package is published to npm separately. Installing `@tessere/framework` installs the components it depends on.

- **What's published:** only `dist/` and `package.json`, set by the `"files"` field. Check a package with `npm pack --dry-run -w @tessere/<name>`.
- **Build before publishing:** each package's `prepack` script runs `tsc -b`, so packing or publishing builds the package and the packages it depends on. Run `npm run clean` first, because `tsc -b` doesn't remove output left behind by deleted or renamed source files.
- **Publish dependencies first:** a package's dependencies must already be on the registry. `npm publish --workspaces` publishes in workspace order, which puts components before the framework.
- **Keep version ranges current:** when a package needs a newer version of another `@tessere` package, update the range in its `dependencies`. Under 1.0, `^0.1.0` matches only `0.1.x`.
- **Access:** scoped packages are private by default. Each package sets `"publishConfig": { "access": "public" }`, and publishing requires access to the `tessere` npm organization.

## License

See [LICENSE](LICENSE).
