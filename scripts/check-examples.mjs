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
 * included, fails the check.
 *
 * This is what keeps the examples and the docs in step with the code. The tests never read them
 * (NFR-018): they are documentation, which changes for its readers, so a test that relied on one
 * would change what it tests whenever the documentation did.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Runtime } from '@tessere/runtime';
import { root } from './workspace.mjs';

const standard = join(root, 'packages/runtime/services.yaml');
// Keeps the system log out of the output.
const env = { LOG_LEVEL: 'fatal' };

// Each script, with the service definition of the distribution it runs on.
function scripts() {
  const found = [{ script: join(root, 'docs/index.tess'), services: standard }];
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
    found.push({ script, services: existsSync(own) ? own : standard });
  }
  return found;
}

let failed = 0;
const checked = scripts();
for (const { script, services } of checked) {
  const runtime = await Runtime.create(services, { env });
  try {
    const { diagnostics } = await runtime.validate(script);
    if (diagnostics.length > 0) {
      failed += 1;
      const on = services === standard ? 'the Standard Distribution' : relative(root, services);
      console.error(`${relative(root, script)}, on ${on}:`);
      for (const diagnostic of diagnostics) {
        console.error(`  ${String(diagnostic).replaceAll('\n', '\n  ')}`);
      }
    }
  } finally {
    await runtime.close();
  }
}

if (failed > 0) {
  console.error(`${failed} of ${checked.length} example scripts are not valid.`);
  process.exit(1);
}
process.stderr.write(`All ${checked.length} example scripts are valid.\n`);
