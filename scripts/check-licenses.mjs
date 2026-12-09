/**
 * Checks the licensing of the repository's packages, and the licenses of what the released ones
 * install (NFR-020, NFR-021).
 *
 * Usage:
 *   npm run lint [licenses]
 *   node scripts/check-licenses.mjs
 *
 * `npm run lint` runs this as its `licenses` step. It needs no build, and accepts no arguments. It
 * fails:
 *
 * - for a package, the root's included, whose `license` isn't `Apache-2.0`, or whose `LICENSE` or
 *   `NOTICE` isn't the same as the root's, and for a published package without `NOTICE` in its
 *   `files` (NFR-020);
 * - for the README of the root or of a released package, a published one or the VS Code extension,
 *   without the beta notice, or without a `## License` section whose first paragraph is
 *   `[Apache-2.0](LICENSE)` (CONTRIBUTING.md, "Licensing"); at 1.0, the notice leaves the READMEs
 *   and this check;
 * - for a third-party package that a released package installs, itself or through others, as
 *   package-lock.json resolves them, whose license isn't one of `PERMISSIVE`, or that has none,
 *   unless `EXCEPTIONS` names it with that license and why it may (NFR-021). A license is an SPDX
 *   expression: `A OR B` passes when either does, `A AND B` when both do, and `A WITH <exception>`
 *   when `A` does.
 *
 * The VS Code extension counts as released, since its .vsix holds the packages it depends on.
 * Copies of other projects' code (NFR-022) can't be told apart from the packages' own, so they are
 * left to review.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packages, root } from './workspace.mjs';

if (process.argv.length > 2) {
  console.error(`Unknown arguments: ${process.argv.slice(2).join(' ')}. The check takes none.`);
  process.exit(1);
}

// The licenses that let Tessere be used, changed and distributed on the terms of Apache-2.0, in
// proprietary software too (NFR-021).
const PERMISSIVE = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'Python-2.0',
  'Unlicense',
  'Zlib',
]);

// Third-party packages under another license, which they may be under all the same: the license,
// and why. A weak copyleft license needs a decision recorded in the SPEC.md of the package that
// depends on it, which `why` names.
const EXCEPTIONS = {
  'caniuse-lite': { license: 'CC-BY-4.0', why: 'data, the browsers that support each web feature (NFR-021)' },
};

const BETA_NOTICE = '> **Tessere is currently in BETA release. Any release may include breaking changes.**';
const LICENSE_LINE = '[Apache-2.0](LICENSE)';

const read = (path) => readFileSync(join(root, path), 'utf8');
const failures = [];

// NFR-020: the license, the copies of LICENSE and NOTICE, and NOTICE among the published files.
const own = { LICENSE: read('LICENSE'), NOTICE: read('NOTICE') };
const extension = 'packages/vscode';
const released = packages.filter((pkg) => !pkg.private || pkg.path === extension);
for (const { path, private: unpublished } of [{ path: '', private: true }, ...packages]) {
  const where = path === '' ? 'The root' : path;
  const metadata = JSON.parse(read(join(path, 'package.json')));
  if (metadata.license !== 'Apache-2.0') {
    failures.push(`${where}'s package.json gives the license ${JSON.stringify(metadata.license)}, not "Apache-2.0".`);
  }
  if (path !== '') {
    for (const [file, text] of Object.entries(own)) {
      if (!existsSync(join(root, path, file))) {
        failures.push(`${path} has no ${file}: copy the root's.`);
      } else if (read(join(path, file)) !== text) {
        failures.push(`${path}/${file} isn't the same as the root's: copy the root's.`);
      }
    }
  }
  if (!unpublished && !(metadata.files ?? []).includes('NOTICE')) {
    failures.push(`${path}'s package.json doesn't list NOTICE in its files, which npm doesn't publish otherwise.`);
  }
}

// The READMEs: the beta notice, and the License section.
for (const path of ['', ...released.map((pkg) => pkg.path)]) {
  const file = join(path, 'README.md');
  if (!existsSync(join(root, file))) {
    failures.push(`${path} has no README.md.`);
    continue;
  }
  const lines = read(file).split('\n');
  if (!lines.includes(BETA_NOTICE)) {
    failures.push(`${file} doesn't have the beta notice, ${BETA_NOTICE}`);
  }
  const heading = lines.indexOf('## License');
  const first = lines.slice(heading + 1).find((line) => line.trim() !== '');
  if (heading === -1 || first !== LICENSE_LINE) {
    failures.push(`${file} needs a section "## License" whose first paragraph is ${LICENSE_LINE}.`);
  }
}

// NFR-021: what the released packages install, as the lockfile resolves each dependency, from the
// folder of the package that depends on it up to the root, as Node finds it.
const lock = JSON.parse(read('package-lock.json')).packages;
function resolve(from, name) {
  for (let dir = from; ; dir = dir.slice(0, Math.max(dir.lastIndexOf('/'), 0))) {
    const location = `${dir === '' ? '' : `${dir}/`}node_modules/${name}`;
    const entry = lock[location];
    if (entry !== undefined) {
      return entry.link === true ? entry.resolved : location;
    }
    if (dir === '') {
      return undefined;
    }
  }
}

const installed = new Map();
const pending = released.map((pkg) => pkg.path);
const seen = new Set(pending);
while (pending.length > 0) {
  const location = pending.pop();
  const entry = lock[location] ?? {};
  const optionalPeers = Object.keys(entry.peerDependenciesMeta ?? {}).filter(
    (name) => entry.peerDependenciesMeta[name].optional === true,
  );
  const names = [
    ...Object.keys(entry.dependencies ?? {}),
    ...Object.keys(entry.optionalDependencies ?? {}),
    ...Object.keys(entry.peerDependencies ?? {}).filter((name) => !optionalPeers.includes(name)),
  ];
  for (const name of names) {
    const found = resolve(location, name);
    if (found === undefined || seen.has(found)) {
      continue;
    }
    seen.add(found);
    pending.push(found);
    if (found.includes('node_modules/')) {
      installed.set(found, {
        name: found.slice(found.lastIndexOf('node_modules/') + 'node_modules/'.length),
        ...lock[found],
      });
    }
  }
}

// Whether an SPDX expression, such as `(MIT OR Apache-2.0)`, lets a package be used: undefined
// for one that doesn't parse.
function permits(expression) {
  const tokens = expression.replace(/[()]/g, ' $& ').trim().split(/\s+/);
  let index = 0;
  const atom = () => {
    const token = tokens[index++];
    if (token === '(') {
      const value = or();
      return tokens[index++] === ')' ? value : undefined;
    }
    if (token === undefined || ['AND', 'OR', 'WITH', ')'].includes(token)) {
      return undefined;
    }
    // An exception only adds permissions to the license it follows.
    if (tokens[index] === 'WITH') {
      index += 2;
    }
    return PERMISSIVE.has(token.replace(/\+$/, ''));
  };
  const combine = (operator, next, merge) => {
    let value = next();
    while (tokens[index] === operator) {
      index += 1;
      const right = next();
      value = value === undefined || right === undefined ? undefined : merge(value, right);
    }
    return value;
  };
  const and = () => combine('AND', atom, (a, b) => a && b);
  const or = () => combine('OR', and, (a, b) => a || b);
  const value = or();
  return index === tokens.length ? value : undefined;
}

// The license a package gives: the lockfile's, or else its package.json's, old forms included.
function licenseOf(location, entry) {
  if (typeof entry.license === 'string') {
    return entry.license;
  }
  const manifest = join(root, location, 'package.json');
  if (!existsSync(manifest)) {
    return undefined;
  }
  const { license, licenses } = JSON.parse(readFileSync(manifest, 'utf8'));
  if (typeof license === 'string') {
    return license;
  }
  const types = [license, ...(Array.isArray(licenses) ? licenses : [])].flatMap((item) => item?.type ?? []);
  return types.length === 0 ? undefined : types.join(' OR ');
}

let thirdParty = 0;
for (const [location, entry] of [...installed].sort(([a], [b]) => a.localeCompare(b))) {
  thirdParty += 1;
  const license = licenseOf(location, entry);
  const exception = EXCEPTIONS[entry.name];
  if (exception !== undefined && exception.license === license) {
    continue;
  }
  if (license === undefined) {
    failures.push(`${entry.name}@${entry.version} (${location}) gives no license.`);
  } else if (permits(license) !== true) {
    failures.push(`${entry.name}@${entry.version} (${location}) is under ${license}, which NFR-021 doesn't allow.`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure);
  }
  console.error(
    `${failures.length} licensing problems. See "Licensing" in CONTRIBUTING.md; a third-party package that may be used all the same goes in EXCEPTIONS in scripts/check-licenses.mjs.`,
  );
  process.exit(1);
}
process.stderr.write(
  `All ${packages.length} packages are under Apache-2.0, and the ${thirdParty} third-party packages that the ${released.length} released ones install are under licenses they may use.\n`,
);
