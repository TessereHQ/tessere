/**
 * Checks that every distribution in the repository has its services.yaml in step with its
 * package.json, as `tessere distro check` does, and that the definition loads.
 *
 * Usage:
 *   npm run lint [distributions]
 *   node scripts/check-distributions.mjs
 *
 * `npm run lint` runs this as its `distributions` step, after the build; run directly, it needs
 * the packages built. It accepts no arguments. A distribution is a workspace package with a
 * `services.yaml` that depends on `@tessere/distro`, whose `tessere` command its bin runs, or on
 * `@tessere/runtime` alone: the Standard Distribution in `packages/tessere`, the CLI Distribution in
 * `packages/tessere-cli`, and the distribution of the end-to-end tests in `packages/qa`, which has no bin. A component it wires that isn't one of its dependencies, a dependency it
 * doesn't wire, or a definition that doesn't load fails the check, and so does a warning, such as
 * a component that is a devDependency.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '@tessere/distro';
import { packages, root } from './workspace.mjs';

const distributions = packages.filter(({ path }) => {
  const metadata = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
  const dependsOn = (name) => metadata.dependencies?.[name] !== undefined;
  return (
    existsSync(join(root, path, 'services.yaml')) && (dependsOn('@tessere/distro') || dependsOn('@tessere/runtime'))
  );
});

let failed = 0;
for (const { name, path } of distributions) {
  try {
    const { changes, ranges, warnings } = await check(join(root, path));
    if (changes.length > 0 || ranges.length > 0 || warnings.length > 0) {
      failed += 1;
      console.error(`${path}/services.yaml is not in step with its package.json:`);
      for (const line of [...changes, ...ranges, ...warnings]) {
        console.error(`  ${line}`);
      }
      console.error(`  Run ./tessere distro update --dir ${path} to bring it in step.`);
    }
  } catch (error) {
    failed += 1;
    console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failed > 0) {
  console.error(`${failed} of ${distributions.length} distributions are not in step with their package.json.`);
  process.exit(1);
}
process.stderr.write(
  `The services.yaml of ${new Intl.ListFormat('en').format(distributions.map(({ path }) => path))} ${distributions.length === 1 ? 'is' : 'are'} in step with ${distributions.length === 1 ? 'its' : 'their'} package.json.\n`,
);
