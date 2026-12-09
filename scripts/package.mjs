/**
 * Cleans, builds, then packs npm workspaces from the repository root.
 *
 * Usage through the root package scripts:
 *   npm run pack [<package> ...] [-- <npm-pack-option> ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no
 * selectors, every workspace that isn't private is packed; a private one, such as packages/qa, is
 * never packed or published. Remaining arguments are passed to `npm pack`.
 *
 * Examples:
 *   npm run pack
 *   npm run pack core -- --dry-run
 *
 * The first direct argument is the internal command, `pack`, supplied by the root package script.
 * Before invoking npm, the script deletes output for the selected packages and builds them with
 * their dependencies. npm lifecycle scripts are disabled so workspace manifests remain declarative
 * and cannot change the prepared output. Publishing is `npm run release`'s (scripts/release.mjs),
 * which prepares packages the same way.
 */
import { build, clean, fail, parseArgs, publishable, runNpm } from './workspace.mjs';

const command = process.argv[2];
if (command !== 'pack') {
  fail(`Unknown packaging command "${command}".`);
}

const args = process.argv.slice(3);
const optionIndex = args.findIndex((arg) => arg.startsWith('-'));
const { selected, rest } = parseArgs(optionIndex === -1 ? args : args.slice(0, optionIndex));
if (optionIndex !== -1) {
  rest.push(...args.slice(optionIndex));
}
const unpublishable = selected.filter((pkg) => pkg.private);
if (unpublishable.length) {
  const names = unpublishable.map(({ name }) => name).join(', ');
  fail(`${names} ${unpublishable.length === 1 ? 'is' : 'are'} private, and never packed or published.`);
}
const targets = selected.length ? selected : publishable;

clean(targets);
build(selected);

// By name, even without selectors, since `--workspaces` would pack the private packages too.
runNpm([command, ...targets.flatMap(({ name }) => ['--workspace', name]), '--ignore-scripts', ...rest]);
