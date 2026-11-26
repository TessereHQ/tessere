/**
 * Validates the scripts of the examples and the docs against the distributions they run on.
 *
 * Usage:
 *   npm run lint [examples]
 *   node scripts/check-examples.mjs
 *
 * `npm run lint` runs this as its `examples` step, after the build; run directly, it needs the
 * packages built. It accepts no arguments. Each directory in `examples/` must hold its script at
 * `index.tess` or `src/index.tess`; the docs' script is `docs/index.tess`. A script runs on the
 * distribution whose `services.yaml` is in its example's directory, if there is one, and on the
 * Standard Distribution, `packages/runtime/services.yaml`, otherwise. Any diagnostic, a warning
 * included, fails the check. An example with test files, `*.test.tess`, has them run too, as
 * `tessere test --path <example>` runs them, each against the script that holds the file it tests,
 * and any test that fails, or file that can't run, fails the check.
 *
 * This is what keeps the examples and the docs in step with the code. The tests never read them
 * (NFR-018): they are documentation, which changes for its readers, so a test that relied on one
 * would change what it tests whenever the documentation did.
 */
import { existsSync, globSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Runtime, TEST_FILES } from '@tessere/framework';
import { distribution as standard } from '@tessere/runtime';
import { passed, reportLines } from '@tessere/test';
import { root } from './workspace.mjs';

// Keeps the system log out of the output.
const env = { LOG_LEVEL: 'fatal' };

// Each script, with the distribution it runs on: the Standard Distribution,
// or one with the service definition of the example's own and the
// Standard Distribution's packages.
function scripts() {
  const found = [{ dir: join(root, 'docs'), script: join(root, 'docs/index.tess'), distribution: standard }];
  const examples = join(root, 'examples');
  for (const entry of readdirSync(examples, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = join(examples, entry.name);
    const script = ['index.tess', 'src/index.tess'].map((path) => join(dir, path)).find((path) => existsSync(path));
    if (script === undefined) {
      console.error(`examples/${entry.name} has no script: put it at index.tess or src/index.tess.`);
      process.exit(1);
    }
    const own = join(dir, 'services.yaml');
    found.push({
      dir,
      script,
      distribution: existsSync(own) ? { ...standard, name: relative(root, dir), services: own } : standard,
    });
  }
  return found;
}

// Whether a directory, outside node_modules, holds test files.
function hasTests(dir) {
  const exclude = (path) => path.split(/[\\/]/).includes('node_modules');
  return globSync(TEST_FILES, { cwd: dir, exclude }).length > 0;
}

let failed = 0;
let tested = 0;
const checked = scripts();
for (const { dir, script, distribution } of checked) {
  const runtime = await Runtime.create(distribution, { env });
  const on = distribution === standard ? 'the Standard Distribution' : relative(root, distribution.services);
  try {
    const { diagnostics } = await runtime.validate(script);
    if (diagnostics.length > 0) {
      failed += 1;
      console.error(`${relative(root, script)}, on ${on}:`);
      for (const diagnostic of diagnostics) {
        console.error(`  ${String(diagnostic).replaceAll('\n', '\n  ')}`);
      }
      continue;
    }
    if (!hasTests(dir)) {
      continue;
    }
    // The tests of the example's directory, as tessere test --path runs them.
    tested += 1;
    const result = await runtime.test(dir);
    if (result.diagnostics.length > 0) {
      failed += 1;
      console.error(`The scripts of the tests in ${relative(root, dir)}, on ${on}:`);
      for (const diagnostic of result.diagnostics) {
        console.error(`  ${String(diagnostic).replaceAll('\n', '\n  ')}`);
      }
      continue;
    }
    if (!passed(result.files)) {
      failed += 1;
      console.error(`The tests in ${relative(root, dir)}, on ${on}:`);
      for (const line of reportLines(result.files, { relativeTo: root })) {
        console.error(`  ${line}`);
      }
    }
  } finally {
    await runtime.close();
  }
}

if (failed > 0) {
  console.error(`${failed} of ${checked.length} example scripts are not valid, or their tests fail.`);
  process.exit(1);
}
process.stderr.write(`All ${checked.length} example scripts are valid, and the tests of ${tested} of them pass.\n`);
