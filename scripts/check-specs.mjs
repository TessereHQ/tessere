/**
 * Checks that the SPEC.md of each component specifies its debugging (DBG-011): the debug points
 * the component reports, or why it has none.
 *
 * Usage:
 *   npm run lint [<package> ...] [specs]
 *   node scripts/check-specs.mjs [<package> ...]
 *
 * `npm run lint` runs this as its `specs` step, on the packages it names, or else on every package.
 * It needs no build. It checks the components, the packages in `packages/components/` with a
 * `manifest.yaml`, whose types and services make up a running service, and skips the others, such
 * as the DSL, the CLI and the protocol libraries. A component fails the check when its SPEC.md has
 * no section headed `Debugging`, numbered or not, or one whose text starts with "To be specified",
 * unless it is one of the exemptions below. See "Debugging" in packages/components/SPEC.md.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { packages, parseArgs, root } from './workspace.mjs';

// The components whose debugging was still to be specified when this check was added, which #149
// specifies, and placeholders, whose components aren't built yet. A component that is built is
// never added: its debugging is specified before it is built (DBG-011).
const EXEMPTIONS = new Set([
  // #149
  'agent',
  'config',
  'connector-amqp',
  'connector-filesystem',
  'connector-graphql',
  'connector-grpc',
  'connector-http',
  'connector-kafka',
  'connector-mcp',
  'connector-mongodb',
  'connector-mysql',
  'connector-neo4j',
  'connector-openapi',
  'connector-postgres',
  'connector-redis',
  'expression-coffeescript',
  'expression-javascript',
  'expression-mustache',
  'listener-amqp',
  'listener-filesystem',
  'listener-graphql',
  'listener-grpc',
  'listener-kafka',
  'listener-mcp',
  'listener-openapi',
  'listener-schedule',
  'model-anthropic',
  'model-bedrock',
  'model-openai',
  'project',
  'sink-console',
  'sink-otel',
  'telemetry-otel',
  // Placeholders
  'listener-mongodb', // #173
  'listener-postgres', // #174
  'sink-splunk', // #175
]);

const { selected, rest } = parseArgs();
if (rest.length > 0) {
  console.error(`Unknown arguments: ${rest.join(' ')}. Name packages, or nothing to check every component.`);
  process.exit(1);
}

const components = (selected.length > 0 ? selected : packages).filter(
  ({ path }) => path.startsWith('packages/components/') && existsSync(join(root, path, 'manifest.yaml')),
);

// The text of a SPEC's section headed `Debugging`, up to the next section, or undefined without one.
function debuggingSection(spec) {
  const lines = spec.split('\n');
  const start = lines.findIndex((line) => /^## (?:\d+\. )?Debugging\s*$/.test(line));
  if (start === -1) {
    return undefined;
  }
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim();
}

const failures = [];
const exempt = [];
const exemptionsMet = [];
for (const { path } of components) {
  const name = basename(path);
  const file = join(path, 'SPEC.md');
  const spec = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined;
  const section = spec === undefined ? undefined : debuggingSection(spec);
  const specified = section !== undefined && section !== '' && !/^to be specified/i.test(section);
  if (EXEMPTIONS.has(name)) {
    exempt.push(name);
    if (specified) {
      exemptionsMet.push(name);
    }
  } else if (!specified) {
    failures.push(
      spec === undefined
        ? `${path} has no SPEC.md (NFR-011)`
        : section === undefined
          ? `${file} has no Debugging section`
          : `${file} leaves its debugging to be specified`,
    );
  }
}

for (const name of exemptionsMet) {
  console.info(`${name} now specifies its debugging: remove its exemption in scripts/check-specs.mjs.`);
}
if (selected.length === 0) {
  for (const name of EXEMPTIONS) {
    if (!components.some(({ path }) => basename(path) === name)) {
      console.info(`${name} is no component with a manifest: remove its exemption in scripts/check-specs.mjs.`);
    }
  }
}
if (failures.length > 0) {
  console.error(
    'A component\'s SPEC.md specifies its debugging: the debug points it reports, or why it has none (DBG-011, see "Debugging" in packages/components/SPEC.md).',
  );
  for (const failure of failures) {
    console.error(`  ${failure}`);
  }
  process.exit(1);
}
if (components.length === 0) {
  process.stderr.write('No package named is a component with a manifest, whose SPEC.md this checks.\n');
} else {
  const waiting = exempt.length - exemptionsMet.length;
  const exemptions = waiting === 1 ? ', and 1 is exempt until it does' : `, and ${waiting} are exempt until they do`;
  process.stderr.write(
    `${components.length - waiting} of ${components.length} components specify their debugging in their SPEC.md${waiting > 0 ? exemptions : ''}.\n`,
  );
}
