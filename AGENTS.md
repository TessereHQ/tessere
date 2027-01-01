# AGENT GUIDANCE - MUST FOLLOW

## RESPONSES

- Keep responses concise and to the point - unless the user asks otherwise.

## PLANNING MODE

- Always ask clarifying questions, never assume.
- Use deep-dive sub-agents to assist with research.
- Use deep-dive sub-agents to review the different aspects of your plan before presenting it.
- After a planning task, always get two sub-agents with a clean context to verify the plan.

## CHANGE / EDIT MODE

- Never implement changes yourself when possible but use sub-agents instead.
- Identify changes from the plan that can be implemented in parallel, and use sub-agents to implement those changes efficiently.
- When using sub-agents to implement changes, act as a coordinator only.
- Use the best model for the task, premium models for complex coding and planning tasks and mid-tier models for simpler coding tasks and documentation.
- After a commit for a coding task, always get one agent with a clean context to review the work before pushing the change for human code review.
- After completing changes (large or small), always run the project's dedicated QA commands like lint, type check, etc. to check code quality.
- Provide clear and concise instructions to the operator (human) when you need specific commands to be run, reiterate instructions rather than letting the operator read back through previous instructions.
- Provide safe `!` commands so you can monitor the output.

## GIT GUIDELINES

- Differentiate between feature (feat), chore (chore) and fix (fix) change types.
- Name the branch in the format of `<change type>/a-short-description-of-the-change`.
- In the PR title use the context, as in `<change type>(<context>): A short description of the change`.
- Don't add yourself as an author to the change history.

# Project guidance

## Access boundaries

- Keep all writes inside this project. Do not request unsandboxed execution or add writable directories outside the project.
- Never delete or overwrite the root `.env` file. Do not move, rename, truncate, or regenerate it, and do not use shell commands or tools to change it. If a task appears to require changing environment configuration, stop and ask for instructions without modifying `.env`.
- `.codex/config.toml` defines the sandbox permissions. Keep home-directory reads limited to this project and `~/.nvm`, as in `.claude/settings.json`.
- Treat `.git`, `.agents`, `.codex`, and `.aws` as read-only during normal work. Configuration changes require the client's protected-path approval.
- Do not install Node versions or global npm packages into `~/.nvm`. Report a missing runtime instead.

## Node and npm

Use the Node version selected by `.nvmrc` before running Node or npm commands. Shell state does not persist between tool calls, so initialize it in each shell that needs Node:

```bash
source "$HOME/.nvm/nvm.sh" --no-use
nvm use
mkdir -p .tmp .cache/npm
export TMPDIR="$PWD/.tmp"
export npm_config_cache="$PWD/.cache/npm"
```

Change `package-lock.json` only with the npm version in `package.json`'s `packageManager` field, which CI also uses; other npm versions can write a lockfile that `npm ci` rejects. If `npm -v` differs, run npm as `npx -y npm@<version> install ...`.

Use `nvm use`, not `nvm install`, and use the installed matching version without changing the user's default Node version or shell configuration.

Kafka's client, `@confluentinc/kafka-javascript`, is native code, whose install script downloads its binary from GitHub; the root `package.json` allows the script (`allowScripts`), and the root `prepare` script downloads the binary after any install that left it out (`scripts/install-kafka-client.mjs`). An install that doesn't run scripts, such as `npm install --ignore-scripts`, keeps a binary that is there, but doesn't add one, and neither does an install that can't reach GitHub. Without it, the tests of `@tessere/kafka` and `packages/qa` that run the client fail, saying how to run its script. Don't skip them (NFR-017): report that the binary is missing, and that `npm install` adds it where GitHub can be reached.

`.nvmrc` holds the Node version in use and deliberately pins `major.minor`, because each Node minor release bundles its own npm and the lockfile depends on it. When changing `.nvmrc`, keep it in that form; never reduce it to a bare major version. See "Getting started" in `CONTRIBUTING.md`.

## Project commands

Run from the repository root. Each of these acts on every package, or only on the packages named after it (by folder name such as `core`, npm name, or path), e.g. `npm run lint core`, `npm test workflow runtime`. Flags for the underlying tool go after `--`: `npm test core -- --watch`.

- `npm run build`: build and type-check package sources into their `dist/` with `tsc -b`, in dependency order. Naming a package also builds the packages it depends on. Tests are excluded from package builds.
- `npm run clean`: delete packages' `dist/` and `tsconfig.tsbuildinfo`.
- `npm test`: build packages, type-check the selected tests without emitting them, then run Jest on `src/**/*.test.ts`. Jest itself only strips types. Test functions such as `describe` and `expect` are globals, but ES module tests must import `jest` from `@jest/globals`.
- `npm run test:cov`: `npm test` with code coverage. Coverage is collected from every source file of the selected packages, so modules without tests show as uncovered. Writes a report for all selected packages to `reports/coverage/` (`index.html`, `lcov.info`, JSON) and one per package to `reports/coverage/packages/<folder>/`, and prints a summary per package. Fails if a package's tests cover less than 80% in any metric (NFR-016), or less than its floor if it is listed in `EXEMPTIONS` in `scripts/test.mjs`. `reports/` is ignored by Git.
- `npm run test:types`: `npm test` up to the type-check: build packages and type-check the selected tests, without running Jest. `-- --no-types` after `npm test` or `npm run test:cov` does the opposite and skips the type-check, as CI's `test` job does.
- `npm run lint`: build, then run ESLint with typescript-eslint's type-checked rules, `prettier --check`, madge's circular-import check, the `examples` check, which validates the scripts of `examples/` and `docs/`, and those of the agent skill's chapters, against their distributions, and type-checks the examples in TypeScript, those with a `tsconfig.json` and no script (`scripts/check-examples.mjs`), and the `distributions` check, which runs `tessere distro check` on each distribution in the repository, so that its `services.yaml` wires exactly its dependencies (`scripts/check-distributions.mjs`), and the `skills` check, which fails for a chapter of the agent skill, a package's `skill/chapter.markdown`, or its base, `packages/distro/skill/base.markdown`, whose frontmatter, links or code fences are wrong, whose code isn't in the `.tess` files beside it, or that names a block a distribution with it may not have, and for a skill that `tessere export skills` exports wrongly (`scripts/check-skills.mjs`), and the `specs` check, which fails for a component whose `SPEC.md` doesn't specify its debugging (DBG-011), and the `changesets` check, which refuses a pending changeset that names an unknown or private package other than the VS Code extension, `tessere`, gives a level other than `patch` or `minor`, or has no text, and a range on another package of the repository other than `^0` or `>=0.y.z <1.0.0` within major 0, such as the `^0.1.0` that `npm install` writes (`scripts/check-changesets.mjs`), and the `licenses` check, which fails for a package that isn't under Apache-2.0 with the root's `LICENSE` and `NOTICE`, a README of the root or a released package without the beta notice or its `License` section, and a third-party package that a released package installs under a license NFR-021 doesn't allow (`scripts/check-licenses.mjs`), and the `readme` check, which fails when `packages/tessere/README.md` isn't the same as the root's `README.md`, or when the root's has a relative link or image other than `LICENSE` and in-page anchors (`scripts/sync-readme.mjs --check`). Name steps to run only those: `npm run lint core eslint`, `npm run lint examples`; `-- --no-eslint` runs the others without ESLint, as CI's `lint` job does. Naming packages skips the `examples`, `distributions`, `skills`, `changesets`, `licenses` and `readme` steps unless they are named too. Lint type-checks the packages' sources and tests as one program, `tsconfig.lint.json`, whose imports of other packages resolve to their `dist/`, which is why it builds first; the examples use their own `tsconfig.json`.
- `npm run circular`: only the madge check (configured in `.madgerc`). Type-only imports are ignored, since they are erased at compile time. Cycles between packages are already rejected by `tsc -b` project references.
- `npm run format`: copy the root's `README.md` over `packages/tessere/README.md` (`scripts/sync-readme.mjs`), then format every file with Prettier. Run it after editing, before `npm run lint`. npm shows that copy for `@tessere/tessere`: edit only the root's `README.md`, never `packages/tessere/README.md`, and give it absolute links and images. A change to it needs a `patch` changeset for `@tessere/tessere`.
- `npm run image [<package>]`: pack a distribution, by default `@tessere/tessere`, with the workspace packages it depends on, and build its Docker image from its `Dockerfile`. Options for `docker build` go after `--`.
- `npm run vsix`: build the VS Code extension's `.vsix` (`scripts/vscode.mjs`): it bundles the extension's client and its language server with esbuild into `packages/vscode/out/`, writes the Standard Distribution's export and the licences of the third-party packages the bundles hold beside them, and packages them with `@vscode/vsce`. `-- --out <file>` names the `.vsix`.
- `npm run changeset`: write a changeset in `.changeset/`. It prompts, unless its answers are flags: `npm run changeset -- add --minor <package> --patch <package> -m '<line>'`, or `-- --empty` for one that releases nothing. A changeset can be written by hand too (see "Changesets" below).
- `npm run changeset:check`: fail if the branch, uncommitted changes included, changes a released package's published files and no changeset of the branch names it, unless the branch adds an empty changeset (`scripts/check-changesets.mjs --branch`). It compares with where the branch left `origin/main`, or `main`; `-- --base <ref>` names another base.
- `npm run version:packages`: version the packages from the pending changesets, adding those of the Standard Distribution and the VS Code extension, write their changelogs, delete the changesets, and update `package-lock.json` (`scripts/version.mjs`). Only a release runs it.
- `npm run release`: release what the Version Packages pull request versioned: publish to npm each version that isn't published yet, each distribution, the Standard Distribution and the CLI Distribution, with an `npm-shrinkwrap.json` of the versions it installs, then tag them and create the GitHub release (`scripts/release.mjs`). Only CI's `release` job runs it. `-- --dry-run` says what it would do and changes nothing; `-- --deprecate <package>@<version> ... "<message>"` deprecates a faulty release, and `-- --protect` and `-- --trust` set up npm for CI's releases, which a maintainer runs. See "Releasing" and "Fixing a release" in `CONTRIBUTING.md`.
- `npm run test:image`: build the Standard Distribution's image and check it, and the `docker/tessere` script that runs it (RT-001 to RT-004, RT-009, RT-013, RT-017), with a debug session through it (DBG-007). Needs a Docker daemon and network access, which sandboxes usually don't have.
- `npm run test:systems [<system> ...]`: start the real systems of `packages/qa/systems/compose.yaml`, such as `mysql`, all of them or only those named, with Docker Compose, run the end-to-end tests of that folder against them, and delete them again, however the run ends (`scripts/test-systems.mjs`, NFR-024). Options for Jest go after `--`. It fails, rather than skips, when Docker isn't there or a system doesn't start. `npm test` type-checks these tests, but never runs them. Needs Docker and network access too.
- `node --import tsx <file>`: run a TypeScript file directly. Prefer this to the `tsx` CLI, which opens an IPC socket that sandboxes may block.

Run the relevant checks for code changes using the selected Node version. Keep generated files and dependencies out of version control.

Unit tests never connect to a real external system, such as a database, a broker or a provider's API, and are never skipped because one is not available (no `describe.skip` that depends on an environment variable). They replace the system with a stand-in in the test, preferably a server of the test's own that speaks the system's protocol, so that the real client library runs too. Real systems belong only in the end-to-end tests of `packages/qa/systems`, which `npm run test:systems` runs. See NFR-017 and NFR-024 in `SPEC.md` and "Unit tests" in `packages/components/SPEC.md`.

Tests are self-contained: no test reads, imports, copies or runs anything in `examples/`, `docs/` or the `skill/` folder of a package, even when one of them already holds the script a test needs. Those are documentation and change for their readers, so a test that relied on one would silently change what it tests. Write a script of the test's own instead, with only what it checks, as a string in the test file (written to a temporary directory when the code reads files), as `packages/runtime/src/Runtime.test.ts` does. The scripts of the examples, the docs and the packages' `skill/` folders are kept valid by the `examples` step of `npm run lint`, not by tests. The tests of `tessere export skills` may read its base, which is part of the command. See NFR-018 in `SPEC.md`.

Tests that run scripts across components, end to end, live in `packages/qa`, on its own distribution, never in a distribution such as `packages/tessere`, whose tests cover only what it adds: its name and version, its bin and its wiring. When such a test needs a component that `packages/qa` doesn't wire yet, add it to its dependencies and run `./tessere distro update --dir packages/qa`. See NFR-019 in `SPEC.md`.

A pre-commit hook (`.githooks/pre-commit`) runs `npm run lint`, `npm run test:cov` and `npm run test:packages`. The packaging check exercises the root packaging command and verifies stale-output cleanup, tarball contents, runtime imports and consumer types. Fix failures rather than committing with `--no-verify`. CI (`.github/workflows/ci.yml`) runs the same checks in jobs side by side, `eslint`, `lint`, `test` and `packages`, and its `check` job passes only when all four do. Its `eslint` job runs `npm run lint eslint` and its `lint` job every other step, `npm run lint -- --no-eslint`. It also differs in the tests: its `test` job runs `npm run test:cov -- --no-types --maxWorkers=4`, and its `packages` job, which has time to spare, type-checks them with `npm run test:types`. Keep the two in sync when changing either. CI also runs six checks the hook leaves out: `npm run changeset:check` on a pull request, `./tessere test --path examples/tea-shop`, `npm run vsix`, whose `.vsix` it keeps with the run, and, each in a job of its own, since they need Docker, `npm run test:image`, `npm run test:systems` on the Version Packages pull request and on one that changes those tests, `scripts/test-systems.mjs` or the workflow, and, on a pull request, a scan of both distributions' images for known vulnerabilities, which fails for one of high or critical severity that has a fix, unless `.grype.yaml` accepts it, and which no other job needs. Another workflow, `.github/workflows/scan-images.yml`, scans the published images every day ("Scanning the images" in `CONTRIBUTING.md`). On a push to `main` whose checks pass, its `versions` job opens or updates the Version Packages pull request, its `release` job releases what that pull request versioned once it is merged, its `build-image` jobs, one for each distribution and architecture, build the images on native runners, and its `publish-image` jobs, one for each distribution, publish the images of the Standard Distribution and the CLI Distribution to `ghcr.io/tesserehq/tessere` and `ghcr.io/tesserehq/tessere-cli`, as `:main` and `:sha-<commit>`, and, for a release, with its version, its line and `:latest`.

GitHub gives a public repository's `ubuntu-latest` runner four cores, so CI runs the test files in four Jest workers, one more than Jest's default there, while a workstation spreads them over more. Each worker runs about a quarter of them, so a test run can fail on CI and pass locally. The memory of the test files piles up in the worker that runs them, so `jest.config.mjs` sets `workerIdleMemoryLimit`, which restarts a worker that a file leaves above 1 GB; raising the heap would only postpone the failure. To reproduce such a failure, run Jest as CI does, `npm test -- --maxWorkers=4 --logHeapUsage`, where `--logHeapUsage` gives the heap after each file. The harshest case is a machine with two cores, where Jest gets one worker, with a heap of about 2 GB: `NODE_OPTIONS=--max-old-space-size=2048 npm test -- --maxWorkers=1 --logHeapUsage`. Use `--maxWorkers`, not `--runInBand`, which bypasses the worker limit.

## Changesets

A pull request that changes what a released package publishes says so in a changeset: which packages, the level of the change in each, and the line for their changelogs. "Changesets" in `CONTRIBUTING.md` gives the levels, what needs a changeset, and the format. The released packages are the public ones and the VS Code extension, `tessere`.

- **Keep the branch's changesets current as you work,** not only at the end. When your work changes a released package's published files, add a changeset for the change, or update the one the branch already has for it: when the work grows, change its line or its level rather than leave one that no longer says what the branch does. One changeset for each change, so that each has its own line; one changeset may name several packages when the same line suits them all.
- **The level follows the rules of `CONTRIBUTING.md`:** `minor` for a feature, `patch` for a fix. Within major 0, a breaking change is a `minor` whose line starts with `**Breaking:**`. Never `major`.
- **The line is for the package's users:** what they can do now, or what works now, in their terms rather than the implementation's.
- **A change to published files that shouldn't release anything,** such as a comment, gets an empty changeset, `npm run changeset -- --empty`.
- **Change only the changesets the branch adds.** Ask before changing one the user wrote, or one already on `main`.
- **Before saying the work is done,** run `npm run changeset:check`, and say which changesets you added or changed, with each package's level and why.
- **The `changeset` skill** reviews a whole branch and brings its changesets up to date: `/changeset` in Claude Code, `$changeset` in Codex. It lives in `.agents/skills/changeset/`, which `.claude/skills/changeset` links to.
- **Don't run `npm run version:packages` or `npm run release`,** which only a release runs. `npm run release -- --dry-run` changes nothing.

## Skills

- **To write scripts in this repository,** export the skill first and read it: `./tessere export skills --target .tmp/skill/tessere`, or `./tessere-cli export skills --target .tmp/skill/tessere-cli` for an app. It is always the branch's own version, with the blocks and helpers of the distribution. Look blocks up with `./tessere export components --type <Block>`.
- **A pull request that changes a block, the language or the `tessere export skills` command updates the chapter of the block's package, or the base,** in `packages/distro/skill/base.markdown`. A chapter is published, so it needs a changeset.
- **The `tess` fences of a chapter are excerpts** of the scripts in the `skill/` folder beside it. Change the script first, then the fence. "Skills" in `CONTRIBUTING.md` says what the `skills` step refuses.

## Licensing

Tessere is under Apache-2.0. NFR-020 to NFR-023 in `SPEC.md` are the rules, and "Licensing" in `CONTRIBUTING.md` says how to follow them.

- **Before adding a dependency** to a published package, check the licenses of it and of every package it installs, in the `license` fields that `package-lock.json` gains: only permissive licenses, such as MIT, ISC, BSD, Apache-2.0 and BlueOak-1.0.0 (NFR-021). Stop and ask before adding one under any other license, or none.
- **Never copy code or content from another project** without keeping its copyright notice and adding its license's full text beside the copy, in the file and in what the package serves or writes from it, and naming its source and license in the package's `SPEC.md` (NFR-022). A credit line alone isn't enough.
- **A new package** gets copies of the root `LICENSE` and `NOTICE`, `"license": "Apache-2.0"`, `NOTICE` in its `files`, and a README with the beta notice and a `## License` section, as the existing packages have.
- **A new bundle of third-party code,** beyond the `.vsix`, carries the licenses of what it bundles (NFR-023), as `scripts/vscode.mjs` does for the extension.
- **The `licenses` step of `npm run lint` checks** the license fields, the copies, the READMEs and the dependencies' licenses. Never add a package to its `EXCEPTIONS` to make it pass: that is a decision for the maintainers.
- **Don't change `LICENSE`, `NOTICE` or a `license` field** unless asked: they are the project's legal terms.

## Monorepo structure

See `CONTRIBUTING.md` for the full layout. The rules that matter when changing code:

- Packages live in `packages/system/*`, `packages/components/*`, `packages/runtime`, `packages/framework`, `packages/distro`, `packages/tessere`, `packages/tessere-cli` and `packages/qa`. The system packages are what Tessere is built from, which every distribution has: `core` (shared interfaces), `dsl`, `manifest`, `schema`, `cli` and `console`. They depend only on each other (SYS-001; an ESLint rule refuses any other `@tessere` import in `packages/system/`). Components extend Tessere, and a distribution chooses them in its `services.yaml`; the library that a protocol's listener and connector share, such as `kafka`, lives with them. Each component stands on its own (COMP-001 to COMP-004 in `SPEC.md`): don't propose or make a library for code or concepts that merely look alike, such as the handlers of several listeners or the MySQL and Postgres connectors, and don't treat a difference between two components as a defect unless a requirement of their kind says they must be alike. A package that every distribution needs and none chooses is a system package; one that a distribution may leave out or replace is a component. Components and the runtime may depend on system packages; `runtime`, the service locator, builder and runtime engine, depends on system packages and components, among them `dsl` and `test`, which its runtime engine uses; `framework`, Tessere from TypeScript, depends on the runtime and on the components it chooses, the logger and the console sink, and nothing depends on it; `distro`, the base of every distribution, holds the `tessere` command, with its `distro` commands that set a distribution up, and depends on the runtime, on system packages and on components, among them `cli` and `console`, which the command uses; `tessere`, the Standard Distribution, depends on `@tessere/distro` and on exactly the components its `services.yaml` wires, as every distribution does, and imports only their public exports, as a custom distribution would (after changing its dependencies, run `./tessere distro update --dir packages/tessere`); nothing depends on `tessere`; `tessere-cli`, the CLI Distribution, is a distribution of command-line apps built the same way, whose root is `App` of `@tessere/app` and whose command is `tessere-cli`, and nothing depends on it either; `qa`, the end-to-end tests, is a private distribution of its own that depends on the runtime and the components its tests use, and nothing depends on it; it is never packed or published, so `npm run test:packages` leaves it out; `core` depends on no other package; components never depend on the runtime, `framework`, `distro` or a distribution. `cli` may depend on `console`, its output package; both are general-purpose and depend on no other Tessere package.
- `packages/vscode` is the VS Code extension, a `.vsix` rather than an npm package: a private workspace, as `packages/qa` is, which the build, the tests and lint cover, and which the packaging check and publishing leave out. `npm run vsix` bundles and packages it. It may depend on `core`, `dsl`, `manifest`, `schema` and the expression engines, and never on the runtime, `distro` or a distribution: it reads a distribution only through its export, `tessere export components --json`, so that one extension serves every distribution. Its entry points, `src/extension.ts` and `src/serve.ts`, run only in VS Code, so the logic they use lives in modules that Jest tests. See `packages/vscode/SPEC.md`.
- Components that provide types to scripts have a `manifest.yaml` (see `packages/system/manifest/SPEC.md`), named in `package.json` as `"tessere": { "manifest": "manifest.yaml" }` and listed in `files`.
- Packages are ES modules. Relative imports omit the extension (`'./x'`); the build adds `.js` to them in `dist/`. Type-only imports use `import type`, because `verbatimModuleSyntax` is on.
- A new package must be added to the `references` in the root `tsconfig.json`, then linked with `npm install`. The root scripts find packages through those `references`; don't add `build`, `lint` or `test` scripts to packages. Change behavior in `scripts/` instead. Give it a `README.md`, a `SPEC.md` (required for system packages and components; see `packages/components/SPEC.md`), a `manifest.yaml` if it provides types to scripts, copies of the root `LICENSE` and `NOTICE`, and the same `package.json` metadata fields (`description`, `repository.directory`, `engines`, `files`, ...) as existing packages.
- When one package imports another, add both an npm dependency (`npm install @tessere/<dep> -w @tessere/<pkg>`) and a `references` entry in the importing package's `tsconfig.json`. Use `dependencies`, not `devDependencies`, even for type-only imports. Only a package that nothing but tests use, such as a component that a test's own service definition loads, or `core` imported by a distribution's tests, is a `devDependency`; give it a `references` entry too, so that it is built before the tests run.
- Packages import each other through `dist/`, so rebuild before checking a change across packages. Never edit `dist/` by hand.
- `tsc -b` emits output even when there are type errors and doesn't remove output from deleted source files. After removing or renaming files, or after a failed build, run `npm run clean` before `npm run build`.
- `node_modules/@tessere/*` are symlinks to the workspace folders, not installed copies.

## Where things are recorded

- Tessere's design, its goals, principles, decisions and requirements, goes in the SPEC files: `SPEC.md` and each package's `SPEC.md`. A design goal that comes up and that no SPEC records is added to the right one.
- How the project works, its process and conventions, goes in this file.
- An agent's own memory holds only what is personal to its user or to its environment, never the project's design or process.

Before adding a requirement, look for one that already says it, and give it an ID that nothing cites yet. A proposal reserves IDs before `SPEC.md` lists them: CONN-008 was cited across the code and the manifests while `SPEC.md` listed only CONN-001 to CONN-007. So search the whole repository, not only `SPEC.md`, as `grep -rn "CONN-0" --include=*.md --include=*.ts --include=*.yaml --exclude-dir=node_modules .`, and take the first number nothing cites.

## Tickets

Work is tracked in the GitHub issues of TessereHQ/tessere.

- **One ticket, one pull request.** A ticket is one piece of work that can be closed on its own: a pull request does what it describes, and merging closes it. That is one phase of a proposal, and one concern. Ask of each box of a checklist whether it could ship in a pull request without the others: if so, it is usually a ticket of its own. What can't ship without the ticket's work stays with it, such as a step type's debugging (DBG-011), its docs and its tests. A proposal with phases gets a ticket for each phase, titled with its phase, each with its own scope, checklist and sources; the proposal itself may list them all. A box doesn't repeat a question that has an issue of its own.
- **No forward links.** A ticket never points to work after it: no checklist of later phases, no list of follow-up tickets. A later ticket may point back, as `Blocked by: #275` or `Related: #264`.
- **Checklists.** A ticket's tasks are a checklist (`- [ ]`). When work on a ticket completes one of its tasks, tick that task's box on the issue (`- [x]`) without waiting to be asked: once the task is done and its checks pass, not only once it is merged. Change only the boxes and keep the rest of the issue as it is. Leave a task that is only partly done unticked. Then say which boxes you ticked, and what a task you left unticked still needs. A client that can't edit issues, such as one without network access, says which boxes to tick instead.
- **Issues a change makes stale.** When work changes something an open issue refers to, such as a file or a `SPEC.md` section it links, a name it uses, or a question it asks that the work answers, update that issue as part of the work, without waiting to be asked. Look through the open issues' text for what the work moved, renamed or answered. Change only what is stale, and keep the rest of the issue, its title included unless it names what changed, and its labels as they are. Then say which issues you updated, and how. A client that can't edit issues says what to change in each instead.
- **Milestones and `defer`.** An issue is planned for a release by its milestone: `v1.0`, which is milestone number 1, or `v1.1`, number 2, the work right after the first release. The label `defer`, in lower case, marks an issue that still needs a milestone, and never one that has one: remove it when you set a milestone. A note in an issue's text, such as "Proposed milestone: after 1.0", is no substitute, since it can't be filtered. An update that replaces an issue's whole list of labels passes its existing labels along.
- **Open questions.** Each open question of `SPEC.md` gets an issue of type Task, titled `OQ-NN: <its title in lower case>`. Its body is the question, with a line on how things stand today when that helps; then `## Sources`, the question's anchor in `SPEC.md` and the open questions of the proposal it comes from; a `Related:` line; and an italic footer, as `_Proposed milestone: after 1.0. Created from the … proposal's open questions on <date>, when it was accepted._`. Its labels are `question`, its `area:` label and its components' labels, and `defer` when it is proposed for after 1.0, without a milestone; one proposed for 1.0 gets milestone `v1.0` instead. `SPEC.md`'s open questions don't link their issues: the issues link `SPEC.md`. #214 and #236 to #247 are models.

## Codex setup

Sandbox permissions are configured in `.codex/config.toml`. They limit home-directory reads to the project and `~/.nvm`; writes are limited to the active project workspace, with `.git`, `.agents`, `.codex`, and `.aws` kept read-only. System temporary directories and the nvm installation are not writable; use the project-local temporary and npm cache directories described above. Shell network access is disabled, and commands cannot request unsandboxed approval.

Use a current Codex client that supports named permission profiles. Open this repository as the workspace, trust the project when prompted, and start a new Codex session to load the settings. Project configuration is loaded only for trusted projects. Do not combine this profile with `--sandbox`, `sandbox_mode`, or `[sandbox_workspace_write]` in another configuration layer: those legacy settings override named profiles. Confirm the active permissions in the client before working. These settings constrain commands run by Codex; the Codex application's own state files and external connectors have separate access controls.
