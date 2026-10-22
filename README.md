# Tessere

A runtime for microservices.

Tessere is a TypeScript monorepo of independently published npm packages under the `@tessere` scope. Applications depend on `@tessere/framework`, which pulls in the components it is built on.

> The packages are scaffolding for now: they contain placeholder exports only.

## Packages

| Package                   | Path                                                                     | Purpose                                                   |
| ------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------- |
| `@tessere/core`           | [packages/components/core](packages/components/core)                     | Shared interfaces and types used across the project       |
| `@tessere/http-connector` | [packages/components/http-connector](packages/components/http-connector) | HTTP connector component                                  |
| `@tessere/workflow`       | [packages/components/workflow](packages/components/workflow)             | Workflow component                                        |
| `@tessere/framework`      | [packages/framework](packages/framework)                                 | The framework applications use; depends on the components |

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

Run these from the repository root. Each one acts on every package, or only on the packages you name after it:

| Command             | What it does                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `npm run build`     | Builds packages in dependency order with `tsc -b`. Unchanged packages are skipped.                               |
| `npm run typecheck` | Type-checks packages without writing output.                                                                     |
| `npm run clean`     | Deletes packages' `dist/` and `tsconfig.tsbuildinfo`.                                                            |
| `npm test`          | Builds, then runs the `*.test.ts` files under each package's `src/` with Jest.                                   |
| `npm run lint`      | Builds, then runs ESLint (type-aware), checks formatting with Prettier, and checks for circular imports (madge). |
| `npm run circular`  | Only the circular-import check. Type-only imports are ignored.                                                   |
| `npm run format`    | Rewrites every file in Prettier's format.                                                                        |

Name a package by its folder (`core`), npm name (`@tessere/core`), or path:

```bash
npm run lint core
npm test workflow framework
npm run build framework        # also builds the packages framework depends on
npm test core -- --watch       # flags for Jest go after --
npm run lint core eslint       # only the named lint steps: eslint, prettier, circular
```

The scripts live in [scripts/](scripts) and find the packages through the `references` in the root `tsconfig.json`, so packages need no scripts of their own.

A pre-commit hook in [.githooks/pre-commit](.githooks/pre-commit) runs `npm run lint` and `npm test` before every commit. `npm install` enables it by setting `core.hooksPath`. To skip it once, use `git commit --no-verify`. The [CI workflow](.github/workflows/ci.yml) runs the same checks on every push to `main` and every pull request.

## TypeScript setup

- **Shared options** live in [tsconfig.base.json](tsconfig.base.json): strict mode, `module: nodenext`, declaration files and source maps. Every package is a `composite` project, so `tsc -b` can build them separately and in order.
- **Build order** comes from `references`. The root [tsconfig.json](tsconfig.json) lists every package, and each package lists the packages it imports from.
- **Packages are ES modules** (`"type": "module"`). Relative imports need the `.js` extension, even in `.ts` files: `import { x } from './x.js'`.
- **Type-only imports need the `type` keyword**, because `verbatimModuleSyntax` is on: `import type { Component } from '@tessere/core'`.

## Adding a component

1. Create `packages/components/<name>/` with `src/index.ts`, plus a `package.json`, `tsconfig.json`, `README.md` and `LICENSE` copied from an existing component. In `package.json`, update `name` (`@tessere/<name>`), `description`, `keywords`, `homepage` and `repository.directory`.
2. Add `{ "path": "packages/components/<name>" }` to the `references` in the root [tsconfig.json](tsconfig.json).
3. Run `npm install` to link the new workspace.

To make one package depend on another, for example `workflow` on `core`:

1. Add the dependency: `npm install @tessere/core -w @tessere/workflow`.
2. Add `{ "path": "../core" }` to the `references` in `packages/components/workflow/tsconfig.json`.

Use `dependencies`, not `devDependencies`, for other `@tessere` packages, including ones imported only for types. The published `.d.ts` files import from them, so consumers need them installed.

## Publishing

Every package is published to npm separately. Installing `@tessere/framework` installs the components it depends on.

- **What's published:** `dist/`, `src/` (so source and declaration maps resolve for users), `README.md`, `LICENSE` and `package.json`, set by the `"files"` field. Test files are left out. Check a package with `npm pack --dry-run -w @tessere/<name>`.
- **License text:** each package has its own copy of the root `LICENSE`, because npm doesn't include the root file in workspace packages. Keep the copies identical.
- **Build before publishing:** each package's `prepack` script runs `tsc -b`, so packing or publishing builds the package and the packages it depends on. Run `npm run clean` first, because `tsc -b` doesn't remove output left behind by deleted or renamed source files.
- **Publish dependencies first:** a package's dependencies must already be on the registry. `npm publish --workspaces` publishes in workspace order, which puts components before the framework.
- **Keep version ranges current:** when a package needs a newer version of another `@tessere` package, update the range in its `dependencies`. Under 1.0, `^0.1.0` matches only `0.1.x`.
- **Access:** scoped packages are private by default. Each package sets `"publishConfig": { "access": "public" }`, and publishing requires access to the `tessere` npm organization.

## Planned setup work

Not needed yet, but worth doing as the project grows:

- **Release workflow:** use [Changesets](https://github.com/changesets/changesets) to version the packages independently, write changelogs, and publish from CI.
- **A `check` script:** one command that runs lint and tests, used by both the pre-commit hook and CI so they can't drift apart. A single command script (`scripts/tessere.mjs <command>`) could replace the per-command scripts at the same time.
- **Editor setup:** commit `.vscode/extensions.json` recommending the ESLint and Prettier extensions, and `.vscode/settings.json` turning on format-on-save.
- **Dependency advisories:** `npm audit` reports moderate advisories in Jest's coverage tooling (dev-only). Recheck occasionally for an upstream fix.
- **Newer TypeScript:** the project stays on TypeScript 5 because typescript-eslint and madge don't support 6 or later yet, and ts-jest doesn't support 7. Dependabot is set to skip major TypeScript updates; upgrade by hand once they do.

## License

See [LICENSE](LICENSE).
