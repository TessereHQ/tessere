/**
 * The changelog lines that `changeset version` writes, which `.changeset/config.json` names.
 *
 * This is an imported module, not a command-line entry point. A changeset's line comes from
 * @changesets/changelog-github, which links the pull request, its commit and its author. It asks
 * GitHub for them, so it needs a GITHUB_TOKEN, which the release job has. Without one, as when
 * `npm run version:packages` runs on a workstation to preview a release, the line is the
 * changeset's text alone.
 *
 * It writes no line for the packages a release updates among a package's dependencies, as
 * Changesets otherwise would: their ranges don't change (`bumpVersionsWithWorkspaceProtocolOnly`),
 * so a package released together with a dependency doesn't depend on its new version. The Standard
 * Distribution and the VS Code extension list the packages they are released with in the changesets
 * that `scripts/version.mjs` adds for them.
 */
import github from '@changesets/changelog-github';

// The changeset's text, as @changesets/changelog-github writes it without its links.
function plainLine({ summary }) {
  const [first, ...rest] = summary.split('\n').map((line) => line.trimEnd());
  return `\n\n- ${first}\n${rest.map((line) => `  ${line}`).join('\n')}`;
}

export default {
  getReleaseLine: (changeset, type, options) =>
    process.env.GITHUB_TOKEN ? github.getReleaseLine(changeset, type, options) : Promise.resolve(plainLine(changeset)),
  getDependencyReleaseLine: () => Promise.resolve(''),
};
