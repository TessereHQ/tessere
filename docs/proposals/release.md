# Proposal: releasing Tessere's packages

Status: draft, 2026-11-28.

This proposal describes how Tessere's npm packages, and the Standard Distribution's image, are versioned and released. It covers four things: which registry the packages are published to; how version numbers move across the 53 packages of the monorepo; when a change bumps the major, minor or patch number; and how a pull request that changes several packages becomes a release. It resolves [OQ-15, versioning minor versions](../../SPEC.md#oq-15-versioning-minor-versions).

It is written for the people who review changes to the [specification](../../SPEC.md), and for the maintainers who will run releases. Nothing here is a requirement yet. Section 16 says what would change in the specification if the proposal is accepted.

## Contents

1. [Summary](#1-summary)
2. [Where things stand](#2-where-things-stand)
3. [The registry](#3-the-registry)
4. [One version for every package](#4-one-version-for-every-package)
5. [Which number to bump](#5-which-number-to-bump)
6. [From a pull request to a release](#6-from-a-pull-request-to-a-release)
7. [Released versions never change](#7-released-versions-never-change)
8. [Images](#8-images)
9. [A range to fix before the first release](#9-a-range-to-fix-before-the-first-release)
10. [Packages that aren't ready](#10-packages-that-arent-ready)
11. [Changes to the repository](#11-changes-to-the-repository)
12. [The first release](#12-the-first-release)
13. [Alternatives considered](#13-alternatives-considered)
14. [Phases](#14-phases)
15. [Open questions](#15-open-questions)
16. [Accepting the proposal](#16-accepting-the-proposal)

## 1. Summary

- **npm, not GitHub Packages.** The packages are published to the public npm registry, under the `@tessere` scope, which the `tessere` npm organization owns. CI publishes them, through npm's trusted publishing, so no npm token is stored anywhere, and every package carries a provenance attestation that ties it to the commit and the workflow run that built it.
- **One version for every package.** Every release publishes every package at the same version, whether or not that package changed. Users see one number, such as "Tessere 0.3.2", on npm, on the image and in the version ranges scripts declare. This resolves OQ-15.
- **Semantic versioning on a defined public surface.** The proposal says what the surface is, and so what counts as breaking. Before 1.0, a breaking change moves every package to the next `0.y.0`, and everything else is a patch.
- **Changesets.** A pull request that changes what a package publishes adds a changeset: a small file that names each package it changes, the level of the change, and the line for the changelog. A bot collects the pending changesets into one "Version Packages" pull request. Merging that pull request releases.
- **Fix forward.** A published version can never be changed or reused. A faulty release is followed by a fixed one and deprecated, never unpublished.
- **The image's `:latest` becomes the latest release.** Builds of `main` are tagged `:main` and `:sha-<commit>`, and releases are tagged with their version.
- **Two fixes before the first publish.** The packages' ranges on each other, `^0`, admit incompatible versions and must be corrected. The 6 placeholder components stay unpublished until they have an implementation.

## 2. Where things stand

- **Packages.** The repository has 47 workspaces that aren't private, every one at version `0.1.0`. `packages/qa` is private and is never published. `packages/vscode` is not a workspace. Nothing is on the npm registry yet. The `tessere` npm organization exists.
- **Publishing.** `npm run publish:packages` ([scripts/package.mjs](../../scripts/package.mjs)) cleans and builds the packages, then runs `npm publish` for each workspace with `--ignore-scripts`. It is run by hand, with a maintainer's credentials. If any version it publishes already exists on the registry, it stops there.
- **The image.** The `publish-image` job of [the CI workflow](../../.github/workflows/ci.yml) pushes `ghcr.io/tesserehq/tessere:latest` and `:sha-<commit>` from each push to `main`. No image of a released version exists yet ([RT-001](../../SPEC.md#52-docker-image) says it SHOULD).
- **The rules.** [Section 1.7 of the specification](../../SPEC.md#17-versioning), VER-001 to VER-008, says:
  - all packages share a major version, and a new major is released for all of them at once;
  - packages within a major are compatible with one another;
  - before 1.0, the minor number plays the role of the major;
  - within a major, packages release their minor and patch versions independently.

  OQ-15 asks whether minor versions should move together too. [CONTRIBUTING](../../CONTRIBUTING.md#planned-setup-work) plans to use Changesets for releases.

## 3. The registry

The packages are published to the public npm registry, `registry.npmjs.org`.

GitHub Packages also hosts npm packages, but it doesn't suit an open-source tool:

- **Installing needs a token.** Its npm registry needs an access token, a personal access token (classic), to install a package, including a public one. `npm install -g @tessere/tessere` would fail for anyone who hadn't created a token and set up an `.npmrc`. The same goes for `npm install` in a custom distribution's project, and for the image build.
- **The scope must be the owner.** A package's scope must be the name of the account or organization that owns the repository, so the packages would have to become `@tesserehq/*`.

npm has none of these limits, and adds:

- **Trusted publishing.** A GitHub Actions workflow publishes with a short-lived token that it gets through OIDC. No npm token is stored in the repository's secrets, or anywhere else. The package's settings name the repository, the workflow and the environment that may publish it.
- **Provenance.** Each version published this way carries an attestation that links its tarball to the commit and the workflow run that built it. npmjs.com shows it, and `npm audit signatures` checks it.
- **The scope is ours.** Only members of the `tessere` organization can publish under `@tessere`.

GitHub's container registry stays the home of the image. A private registry for commercial components, as the [licensing model](../../SPEC.md#oq-6-licensing-model) mentions, is a separate matter that this proposal doesn't affect.

## 4. One version for every package

OQ-15 offers two ways to version within a major:

- **Major only**, the rule today: a package releases when it changes, so numbers differ from package to package.
- **Fully in step**: every release bumps every package to one number.

The proposal is fully in step. Every release publishes all 53 packages, or 47 while the placeholders of section 10 stay private, at one version.

Here is why:

- **One number for users.** `@tessere/tessere@0.3.2`, its image `ghcr.io/tesserehq/tessere:0.3.2`, the docs, and the range of distribution versions a script declares (DSL-007) all say 0.3.2. Someone who reports a problem gives one number, and a custom distribution's `package.json` names the same version for every `@tessere` package it depends on.
- **VER-001 holds without checks.** No package can drift to another major, so VER-005's start-up check reduces to comparing one number.
- **`tessere-distro init` already assumes it.** `init` adds the bare minimum of packages to a new distribution, each with the range `^<the tool's own version>` ([Distro.ts](../../packages/distro/src/Distro.ts)). Under independent versions, that range would name a version that the other packages may never have released. For example, `init` from `@tessere/distro@0.1.7` would write `@tessere/project@^0.1.7` when `project` was at `0.1.2`, and the new distribution would fail to install.
- **Every release is a new image.** An image is a snapshot of the distribution and its components. Under independent versions, a fix in a component doesn't change the distribution's version, so no new image tag would carry it unless a rule also released the distribution. In step, every release is a new version of the distribution, and so a new image.

The cost is releases of packages that didn't change. Their changelog entry for such a release says only that their dependencies were updated. A release publishes every package from CI, which takes a few minutes, and a user who upgrades gets a new version of every `@tessere` package. Installing `@tessere/tessere` installs most of them anyway. Angular, Jest and Storybook publish their packages in step for the same reasons.

Contributors still give each package its own level in a changeset (section 6), so each package's changelog says what changed in it. A release takes the highest level among its pending changesets.

## 5. Which number to bump

Semantic versioning needs to know what the public surface is, because a change is breaking only when it changes something on that surface. For Tessere, the surface is everything a script, a distribution or a component written for an earlier release relies on:

- **The script language:** its syntax, the step types, the expression engines and their builtins, and the types and settings that components' manifests declare. A script that validates against a release SHOULD validate and behave the same on later releases of its major (NFR-010).
- **Each package's API:** what its `exports` give, and the types it publishes, the Core interfaces above all.
- **The file formats:** component manifests (`manifest.yaml`) and service wiring (`services.yaml`).
- **The commands:** the commands, options, exit codes and environment variables of `tessere` and `tessere-distro`, and output meant for programs.
- **What a running service emits:** the fields of log records and the data of events, which operators' dashboards and alerts read.
- **Where it runs:** the Node.js versions in `engines`, and the platforms of the image.

What isn't exported or documented is not on the surface: modules reached by a path into `dist/`, the wording of messages meant for people, the layout of the repository, and the tests.

| Change                                                                                                                                                                                                                                                                                                                           | From 1.0         | Before 1.0 (VER-008) |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------------------- |
| **Breaking.** Removes, renames or changes the meaning of anything on the surface. For example: a script that validated no longer validates, or behaves differently; a setting becomes required; a default changes; a Core interface that components implement gains a method; `engines.node` rises; an image platform is dropped | major, `x+1.0.0` | minor, `0.y+1.0`     |
| **Feature.** Adds to the surface without changing what is there. For example: a component, a step type, an optional setting, an export, a command or option, an expression builtin; or deprecating something that keeps working                                                                                                  | minor            | patch                |
| **Fix.** Makes behavior match the specification and the docs, without changing the surface. For example: a bug fix, faster code, an internal refactoring, or an update of a third-party dependency that changes nothing on the surface                                                                                           | patch            | patch                |
| **No release.** Tests, `examples/`, `docs/`, CI, `scripts/`, `packages/qa`                                                                                                                                                                                                                                                       | —                | —                    |

**Before 1.0.** A range such as `^0.1.0` matches only `0.1.x`, so a feature must be released as a patch to reach the users on `0.1`, and a breaking change moves everyone to `0.2.0`. In a changeset, a contributor therefore writes `minor` for a breaking change and `patch` for everything else. `major` is refused until the 1.0 release, because it would jump straight to `1.0.0`.

Some changes need a closer look:

- **Stricter validation.** When a fix makes validation reject scripts it used to accept, it breaks those scripts, even if the specification never allowed them. It is released as a warning, at `tessere validate` and at start-up, in a feature or a fix release. It becomes an error only in the next major.
- **Core interfaces.** A new method on an interface that components implement, such as `IListener` or `IConnector`, is breaking, because a component written for the earlier release no longer implements it. A new method on an interface that only Tessere implements and components call, such as `IServiceLocator`, is a feature. An optional method is a feature either way.
- **Third-party dependencies.** A new major of a dependency, such as the `mongodb` driver, is breaking if it changes what users see, such as the database servers it supports or settings that pass through to it. Otherwise it is a fix.
- **Deprecation.** Deprecating something is a feature: the thing keeps working until the next major, and `tessere validate` and start-up warn about it.

## 6. From a pull request to a release

```
pull request + changeset ──merge──▶ main ──▶ Version Packages PR, updated
                                                  │
                                                merge
                                                  ▼
                                    main ──▶ npm, tag v<version>, GitHub release, image
```

### Changesets

A changeset is a Markdown file in `.changeset/`. Its front matter names each package the change affects, with the level of the change in that package, and its text is the entry for their changelogs. `npm run changeset` asks for both and writes the file. It can also be written by hand:

```md
---
'@tessere/core': patch
'@tessere/workflow': patch
'@tessere/listener-http': patch
---

A `ConnectorStep` can retry a failed call with backoff, with `retry`.
```

**A pull request that touches many packages** names each of them, with the level of the change in each. If the pull request does several things that deserve their own changelog entries, it adds several changesets. Contributors write changesets as part of the change, so reviewers check the level and the text together with the code.

**What needs a changeset.** Any change to what a package publishes: its `src/` (apart from tests), `manifest.yaml`, `package.json`, `README.md` or `bin/`. Changes that publish nothing don't need one: tests, examples, docs, CI, the scripts and `packages/qa`. A change to published files that shouldn't release, such as a comment, adds an empty changeset (`npm run changeset -- --empty`). Dependabot's pull requests are exempt: in step, a dependency update ships with the next release anyway.

There are two checks:

- **A lint step, `changesets`,** run by `npm run lint`, and so by the pre-commit hook and CI. It refuses a changeset that names an unknown or private package, or a level other than `patch`, `minor` or `major`. Before 1.0, it also refuses `major`.
- **A CI check on pull requests.** It refuses a pull request that changes the published files of a package without a changeset that names it.

### The Version Packages pull request

On each push to `main` that leaves changesets pending, a bot ([changesets/action](https://github.com/changesets/action)) opens a pull request titled "chore(release): version packages", or updates the one already open. The pull request applies the pending changesets:

- every package's version becomes the next version;
- every range on another `@tessere` package becomes `^<next version>`;
- each package's `CHANGELOG.md` gains its entries;
- the changeset files are deleted;
- the lockfile is refreshed with the npm of `packageManager`, and the changed files are formatted.

Its diff is the whole release. When more pull requests are merged, the bot updates it.

### Releasing

Merging the Version Packages pull request releases. CI runs its checks on the merge, as on any push to `main`. When they pass, the release job finds no pending changesets and a version that has no `v<version>` tag yet, and then:

1. publishes every package at that version, skipping any already on the registry;
2. tags the commit `v<version>`, and creates a GitHub release whose notes gather the new section of each package's changelog;
3. lets the image job push the image with the release's tags (section 8).

Nothing else publishes. A maintainer chooses when to release by choosing when to merge the Version Packages pull request.

## 7. Released versions never change

Once a version of a package is on the npm registry, it is there for good:

- **It can't be overwritten.** Publishing the same `name@version` again is refused.
- **Unpublishing is restricted.** It is allowed within 72 hours of publishing, and after that only under strict conditions, such as having no dependents.
- **Its number is used up.** An unpublished version's number can never be published again.

Tessere never unpublishes. Users' lockfiles, caches, images and other packages may already depend on a release. A faulty release is handled like this instead:

- **Fix forward.** The fix goes out in the next release, usually a patch.
- **Deprecate.** `npm deprecate` marks every package of the faulty release with a message that names the release to use instead. npm then shows that message to anyone who installs the faulty version. The release script can do this for every package at once (`npm run release -- --deprecate <version> "<message>"`).
- **The `latest` dist-tag** moves to each new release, so `npm install` never picks a faulty version that a newer release has replaced.

**A release that fails partway**, after publishing some of its packages, can be run again. The release script skips the versions already published, and it creates the tag only after every package is published. So the next run of the release job, or a re-run of the same job, completes the release. For the same reason, CI no longer cancels a run on `main` when another push arrives.

Image tags follow the same rule. A version tag, such as `0.3.2`, never moves. The tags of a line, `0.3`, `1` and `latest`, move to each release.

## 8. Images

| Build               | Today                      | Proposed                                                  |
| ------------------- | -------------------------- | --------------------------------------------------------- |
| Each push to `main` | `:latest`, `:sha-<commit>` | `:main`, `:sha-<commit>`                                  |
| Each release        | —                          | `:<x.y.z>`, `:<x.y>`, from 1.0 also `:<x>`, and `:latest` |

- **`:latest` means the latest release.** It means the same as npm's `latest` dist-tag, and it is what users of [docker/tessere](../../packages/tessere/docker/tessere) get by default. The newest build of `main` is `:main`, and `TESSERE_IMAGE=ghcr.io/tesserehq/tessere:main` selects it.
- **The line tags.** Before 1.0, `:0.3` is the line whose images are compatible with one another (VER-008). From 1.0, it is `:1`, and `:1.4` pins a minor. The `FROM ghcr.io/tesserehq/tessere:1.0` of RT-002 keeps working.
- **One build.** The release's image is built in the same workflow run, from the same commit as the packages, after they are published. One push gives both the `main` tags and the release tags.

## 9. A range to fix before the first release

Today, 35 `package.json` files declare their dependencies on other `@tessere` packages as `^0`. A caret on a bare `0` means `>=0.0.0 <1.0.0`, so `^0` matches `0.2.0` and `0.9.0`, not only `0.1.x`. Under VER-008, 0.2 is incompatible with 0.1.

npm installs the highest version a range matches. Once 0.2.0 exists, installing `@tessere/tessere@0.1.0` would therefore install `@tessere/core@0.2.0` beside it. A published version can't be changed later, so the ranges must be right before the first publish.

The fix is `^0.1.0` throughout, as VER-004 and CONTRIBUTING already say. From then on, the Version Packages pull request keeps every range at `^<release>`. `tessere-distro init` already writes ranges in that form.

## 10. Packages that aren't ready

6 components contain only placeholder classes for the types in their manifests:

- `connector-graphql` and `connector-redis`;
- `listener-graphql`, `listener-mongodb` and `listener-postgres`;
- `sink-splunk`.

Publishing them would put packages on npm whose classes do nothing, and in step every release would publish them again.

The proposal is to mark them `"private": true` until each has an implementation:

- The organization's scope already reserves their names, so nothing is lost.
- `npm run pack`, `npm run publish:packages`, `npm run test:packages` and the release leave private packages out already.
- Neither the Standard Distribution nor `packages/qa` depends on them.

A component becomes public in the release that first implements it.

## 11. Changes to the repository

| Area                   | Change                                                                                                                                                                                                                   | Files                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Ranges                 | `^0` becomes `^0.1.0` (section 9)                                                                                                                                                                                        | 35 `package.json`, `package-lock.json`                                                                    |
| Placeholder components | `"private": true` (section 10)                                                                                                                                                                                           | 6 `package.json`, [packages/components/SPEC.md](../../packages/components/SPEC.md)                        |
| Changesets             | `@changesets/cli` and `@changesets/changelog-github` as root devDependencies; one fixed group of all `@tessere/*` packages; internal ranges updated on each release; private packages versioned but not tagged           | `.changeset/config.json`, `.changeset/README.md`, `package.json`                                          |
| Versioning             | `npm run version:packages`: `changeset version`, then the lockfile with the pinned npm, then Prettier on what changed                                                                                                    | `scripts/version.mjs`                                                                                     |
| Checks                 | The `changesets` lint step, and the CI check on pull requests (section 6)                                                                                                                                                | `scripts/check-changesets.mjs`, `scripts/lint.mjs`                                                        |
| Releasing              | `npm run release`: refuses packages on different versions; does nothing if the tag exists; cleans, builds and publishes what isn't on the registry; tags; creates the GitHub release; `--dry-run`; `--deprecate`         | `scripts/release.mjs`, `scripts/workspace.mjs` (a helper that asks the registry whether a version exists) |
| CI                     | No cancelling on `main`; the changeset check on pull requests; a `release` job (changesets/action, then `npm run release`); release tags for the image                                                                   | `.github/workflows/ci.yml`                                                                                |
| Docs                   | Publishing in CONTRIBUTING: the registry, the table of section 5, changesets, releasing, fixing a release, the setup; the new commands in AGENTS.md; the image's tags in the User Guide, the README and `docker/tessere` | `CONTRIBUTING.md`, `AGENTS.md`, `docs/user-guide.md`, `README.md`, `packages/tessere/docker/tessere`      |

The release reuses what [scripts/workspace.mjs](../../scripts/workspace.mjs) gives `npm run publish:packages`: `publishable`, `clean`, `build` and `runNpm`. So it publishes the same clean build, with lifecycle scripts off, in the same order, with dependencies first. It doesn't use `changeset publish`, which would create a git tag, and with the action a GitHub release, for every one of the 36 packages in each release.

Changelogs stay in the repository and in the GitHub release. They aren't added to the packages: npm doesn't include `CHANGELOG.md` unless `files` names it, so `npm run test:packages` needs no change.

The release job runs with these settings:

- **Its own environment, `npm`.** The packages' trusted publishers name this environment. Its protection rules can say who may run a release.
- **The permissions it needs:** `contents: write` for the tag and the GitHub release, `pull-requests: write` for the bot, and `id-token: write` for trusted publishing.
- **A GitHub App token for the bot.** A pull request opened with the workflow's own `GITHUB_TOKEN` doesn't trigger workflows, so the Version Packages pull request would get no checks, and couldn't pass required ones.

## 12. The first release

The first release is `0.1.0`, the version the packages have now. It needs a one-time setup:

1. **The release bot.** Create a GitHub App with write access to contents and pull requests, install it on the repository, and store its ID and private key as repository secrets.
2. **Merge, without publishing.** Merge the changes of section 11 with the repository variable `NPM_PUBLISH` unset. The release job then runs the Version Packages pull request, but never publishes.
3. **Publish 0.1.0 by hand.** A package's trusted publisher can only be set up once the package exists. A maintainer with two-factor authentication runs `npm run pack -- --dry-run`, then `npm run publish:packages`, from a clean checkout of `main`. npm has since added staged publishing, which can create new packages from a workflow. Check before the release whether it removes this step.
4. **Trusted publishers.** For each package, set its trusted publisher: the repository `TessereHQ/tessere`, the workflow `ci.yml`, the environment `npm`. Then set its publishing access to require two-factor authentication and disallow tokens. This can be done on npmjs.com, or with the npm CLI if the pinned version supports it.
5. **Turn publishing on.** Set `NPM_PUBLISH=true`. On the next push to `main`, the release job finds no `v0.1.0` tag and every package already published. It tags the commit and creates the GitHub release. The image job pushes `0.1.0`, `0.1` and `latest`.

From then on, every release goes through the Version Packages pull request. `0.1.0` has no provenance, since a maintainer published it, and every later release has it.

## 13. Alternatives considered

- **GitHub Packages.** See section 3.
- **Independent minor and patch versions**, VER-002 as it stands. Each package's number would say exactly how it changed, and unchanged packages would not be released. But it would need extra rules and checks:
  - a check that a breaking release covers every package, since Changesets would only patch the dependents whose ranges it broke;
  - a rule that releases the distribution, and so its image, whenever one of its components is released;
  - an `init` that reads each package's own version.

  And users would have to work out which numbers go together.

- **Changesets' linked groups.** Packages released together share a number, but unchanged packages are not released, so a package's number can jump from `0.1.0` to `0.1.7`. This loses the one number without saving much.
- **Versions from commit messages**, with release-please or semantic-release. The level of a change would come from the title of the squashed commit, so one level would apply to every package a pull request touches. The title's scope, such as `feat(test-suite)` or `chore(docs)`, doesn't name packages, and the changelog would be the commit titles. A changeset gives each package its own level and text, and both are reviewed with the code.
- **Publishing on each merge to `main`.** There would be no moment when someone decides to release, and a feature spread over several pull requests could ship half done.
- **Manual releases with `npm run publish:packages`.** They depend on a maintainer's machine and token, have no provenance, and need versions and ranges edited by hand across 36 packages.
- **Unpublishing a faulty release.** See section 7.

## 14. Phases

| Phase                      | Contents                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1. Ranges and placeholders | Sections 9 and 10. Independent of the rest, and needed before anything is published                             |
| 2. Changesets              | The configuration, `npm run changeset`, `npm run version:packages`, the `changesets` lint step and the CI check |
| 3. Releasing               | `npm run release`, the `release` job, the image's tags, and the docs                                            |
| 4. The first release       | Section 12                                                                                                      |
| Later                      | Section 15                                                                                                      |

## 15. Open questions

- **The placeholder components.** Keep them private until they work (section 10), or publish them so that their names show on npm?
- **Security fixes that must break something.** May they go out in a patch, with a note in the release, or must they wait for a major?
- **Fixes for earlier lines.** When 0.3.0 is out, does 0.2 still get fixes? The proposal assumes only the latest line does, at least until 1.0. Backporting would need release branches.
- **Pre-releases.** A `next` dist-tag for release candidates, with Changesets' pre mode, before 1.0. Snapshot versions of each push to `main`, such as `0.0.0-main-<commit>`, could be published under the same tag.
- **Who releases.** Required reviewers on the `npm` environment, or code owners for the Version Packages pull request.
- **The VS Code extension** isn't a workspace yet. When it has code, it is versioned with the packages (VER-001), but its Marketplace release needs a job of its own.
- **VER-005.** The runtime doesn't check yet that the packages it loads share its major. In step, it could compare the full major: `0.y` before 1.0, `x` after.
- **1.0.** Decided on 2026-12-03 ([#90](https://github.com/TessereHQ/tessere/issues/90)): the major moves to 1 when the issues of the [v1.0 milestone](https://github.com/TessereHQ/tessere/milestone/1) are done, which also sets the date for NFR-001.

## 16. Accepting the proposal

If the proposal is accepted, the specification changes as follows:

- **[Section 1.7](../../SPEC.md#17-versioning):**
  - its introduction and VER-001 say that every release publishes every package and image at one version;
  - VER-002 drops the minimum minor version a package may require, since every range names the release it was published in;
  - VER-008 adds that before 1.0, the patch number covers both features and fixes;
  - the paragraph that refers to OQ-15 changes.
- **New requirements in section 1.7,** given their ids when they are added, since ids are never reused:
  - the public surface, and what a breaking change is (section 5);
  - published versions never change, and a faulty release is followed by a fixed one and deprecated (section 7);
  - packages are published to the public npm registry under `@tessere`, only from CI, through trusted publishing, with provenance (section 3).
- **OQ-15** is marked resolved.
- **RT-001** says that builds of `main` are tagged `main` and `sha-<commit>`, and that each release MUST be tagged with its version, its line, and `latest`.
- **[packages/components/SPEC.md](../../packages/components/SPEC.md)** says that a component is published once it has an implementation.
- **The guides.** CONTRIBUTING, AGENTS.md, the User Guide and the README change as section 11 lists. The questions of section 15 become open questions of the specification.
