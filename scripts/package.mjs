/**
 * Cleans, builds, then packs or publishes npm workspaces from the repository root.
 *
 * Usage through the root package scripts:
 *   npm run pack [<package> ...] [-- <npm-pack-option> ...]
 *   npm run publish:packages [<package> ...] [-- <npm-publish-option> ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no
 * selectors, every workspace is processed. Remaining arguments are passed to `npm pack` or
 * `npm publish`.
 *
 * Examples:
 *   npm run pack
 *   npm run pack core -- --dry-run
 *   npm run publish:packages -- --tag next
 *
 * The first direct argument is the internal command (`pack` or `publish`) supplied by the root
 * package scripts. Before invoking npm, the script deletes output for the selected packages and
 * builds them with their dependencies. npm lifecycle scripts are disabled so workspace manifests
 * remain declarative and cannot change the prepared output. Publishing changes the npm registry;
 * use `--dry-run` when inspecting a release.
 */
import {
  build,
  clean,
  fail,
  packages,
  parseArgs,
  runNpm,
} from './workspace.mjs';

const command = process.argv[2];
if (command !== 'pack' && command !== 'publish') {
  fail(`Unknown packaging command "${command}".`);
}

const args = process.argv.slice(3);
const optionIndex = args.findIndex((arg) => arg.startsWith('-'));
const { selected, rest } = parseArgs(
  optionIndex === -1 ? args : args.slice(0, optionIndex),
);
if (optionIndex !== -1) rest.push(...args.slice(optionIndex));
const targets = selected.length ? selected : packages;

clean(targets);
build(selected);

const workspaces = selected.length
  ? selected.flatMap(({ name }) => ['--workspace', name])
  : ['--workspaces'];
runNpm([command, ...workspaces, '--ignore-scripts', ...rest]);
