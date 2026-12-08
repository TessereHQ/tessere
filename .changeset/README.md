# Changesets

The changesets in this folder are the changes waiting to be released: each names the packages a pull request changes, the level of the change in each, `patch` or `minor`, and the line for their changelogs. `npm run changeset` writes one, and `npm run version:packages` turns them into versions and changelogs, and deletes them.

See "Changesets" in [CONTRIBUTING.md](../CONTRIBUTING.md#changesets) for which level a change takes, what needs a changeset, and the checks. `config.json` configures [Changesets](https://github.com/changesets/changesets); [scripts/changelog.mjs](../scripts/changelog.mjs) writes the changelogs' lines.
