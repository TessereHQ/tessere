import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, posix, resolve } from 'node:path';
import { ServiceLocator } from '@tessere/runtime';
import { readManifest, readPackage, undescribed } from '@tessere/manifest';
import type { Manifest } from '@tessere/manifest';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { Document, Pair, YAMLMap, YAMLSeq } from 'yaml';
import { BARE_MINIMUM, binSource, dockerfile, SERVICES } from './Templates';

/** What `init` did in a distribution's folder. */
export type InitResult = {
  /** The files it wrote, relative to the folder, `package.json` among them if it changed it. */
  written: string[];
  /** The files that were there already, which it left as they were. */
  kept: string[];
  /** The name of the distribution's command, its bin's, such as `tessere`. */
  command: string;
  /** The file of the distribution's bin, relative to the folder, such as `bin/tessere.js`. */
  bin: string;
  /** Whether it changed the package's type from `commonjs`, which `npm init` writes, to `module`. */
  typeChanged: boolean;
};

/** What `update` changed in a distribution's service definition and package.json, or `check` found it would change. */
export type UpdateResult = {
  /**
   * Each change, such as `+ component @tessere/connector-postgres` or
   * `- service MustacheExpressions`. Empty if the definition was up to date.
   */
  changes: string[];
  /**
   * Each range of the package.json widened to admit every later release of
   * its major, such as `@tessere/listener-http: ^0.1.0 → >=0.1.0 <1.0.0`.
   * Empty if there was none to widen.
   */
  ranges: string[];
  /** What the distribution's package.json gets wrong without it being an error, such as a component that is a devDependency. */
  warnings: string[];
};

// The parts of a package.json that a distribution's tools read and write.
type PackageJson = {
  name?: string;
  type?: string;
  bin?: string | Record<string, string>;
  files?: string[];
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
};

// This package, whose tessere command every distribution's bin runs, and
// whose distro commands set a distribution up.
const DISTRO = '@tessere/distro';

// A dependency that is a Tessere package: one whose package.json names a
// manifest (CORE-016).
type TesserePackage = { name: string; manifest: Manifest };

// A bin of a package: its name, its file, relative to the package's folder,
// and whether that file runs the distribution, does something else, or isn't
// there.
type Bin = { name: string; path: string; file: 'distribution' | 'other' | 'missing' };

// The bin of a distribution that names none of its own.
const DEFAULT_BIN = { name: 'tessere', path: 'bin/tessere.js' };

// The fields of a distribution's package.json that it reports (DIST-004), with
// the values init's refusal gives as examples.
const IDENTITY = { name: '@acme/tessere', version: '1.0.0' } as const;

// What a file that runs the distribution has: an import of @tessere/distro.
const IMPORTS_DISTRO = /\b(?:from|import|require)\s*\(?\s*(['"])@tessere\/distro\1/;

// What a service definition is read as, for the checks that need its data
// rather than its document.
type ServiceDefinitionData = { services?: Record<string, { class?: unknown; args?: unknown }> };

const SERVICES_FILE = 'services.yaml';

// How a service definition is written: as the Standard Distribution's is, so
// that the parts update doesn't change come out as they were read.
const RENDER = { singleQuote: true, lineWidth: 0, flowCollectionPadding: false } as const;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The version of this package, whose major is the range of the packages `init` adds. */
export function ownVersion(): string {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  return version;
}

/**
 * The range of a version's major, such as `^0` for `0.3.1`, which admits every
 * release within that major (VER-004). It is the range `init` gives the
 * packages it adds. Each package has a version of its own, so a range of this
 * package's version, such as `^0.3.1`, could name a version that another package
 * never released.
 */
export function majorRange(version: string): string {
  return `^${version.split('.')[0]}`;
}

/**
 * The range that admits every release of major 0 from the minimum of the
 * range `npm install` writes within it, `^0.y.z`, which npm reads as `0.y.x`
 * only: `>=0.y.z <1.0.0` (VER-004). Undefined for any other range: from 1.0,
 * `^x.y.z` admits the major already.
 */
export function widenedRange(range: string): string | undefined {
  const match = /^\^0\.(\d+)\.(\d+)$/.exec(range.trim());
  return match === null ? undefined : `>=0.${match[1]}.${match[2]} <1.0.0`;
}

// Widens, in the package.json, the ranges of the Tessere packages that admit
// only one minor of major 0, as `npm install @tessere/<package>` writes them,
// and says which.
function widenRanges(metadata: PackageJson): string[] {
  const widened: string[] = [];
  for (const field of ['dependencies', 'devDependencies'] as const) {
    const ranges = metadata[field];
    for (const [name, range] of Object.entries(ranges ?? {})) {
      const wider = name.startsWith('@tessere/') ? widenedRange(range) : undefined;
      if (ranges !== undefined && wider !== undefined) {
        ranges[name] = wider;
        widened.push(`${name}: ${range} → ${wider}`);
      }
    }
  }
  return widened;
}

async function readPackageJson(directory: string): Promise<PackageJson> {
  const file = join(directory, 'package.json');
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch {
    throw new Error(
      `There is no package.json in ${directory}: a distribution is an npm package, so create one first, with npm init`,
    );
  }
  try {
    return JSON.parse(source) as PackageJson;
  } catch (error) {
    throw new Error(`The package.json in ${directory} can't be read: ${messageOf(error)}`, { cause: error });
  }
}

function sorted(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

// The bins of a package by name, one given as a path alone under the name npm
// gives it, the package's without its scope.
function namedBins({ name, bin }: PackageJson): Record<string, string> {
  return typeof bin === 'string' ? { [(name ?? DEFAULT_BIN.name).replace(/^@[^/]+\//, '')]: bin } : { ...bin };
}

async function binsOf(folder: string, metadata: PackageJson): Promise<Bin[]> {
  return Promise.all(
    Object.entries(namedBins(metadata)).map(async ([name, target]) => {
      // As npm reads it: from the package's folder, and never outside it.
      const path = posix.join('/', target).slice(1);
      if (!existsSync(join(folder, path))) {
        return { name, path, file: 'missing' as const };
      }
      const source = await readFile(join(folder, path), 'utf8');
      return { name, path, file: IMPORTS_DISTRO.test(source) ? ('distribution' as const) : ('other' as const) };
    }),
  );
}

// The bin that is the distribution's command: one whose file runs the
// distribution, or isn't there yet, `tessere` before another. Without one, a
// bin named `tessere` is the command all the same: its name is taken, and its
// file may run the distribution through another module. Undefined if every bin
// does something else.
function distributionBin(bins: readonly Bin[]): Bin | undefined {
  const own = bins.filter(({ file }) => file !== 'other');
  return (
    own.find(({ name }) => name === DEFAULT_BIN.name) ??
    own.find(({ file }) => file === 'distribution') ??
    own[0] ??
    bins.find(({ name }) => name === DEFAULT_BIN.name)
  );
}

// The first `.js` file of a package, whose meaning the package's `type`
// decides, relative to its folder. Those of its dependencies, of folders whose
// name starts with a dot and of a package within it aren't its own.
async function firstJavaScriptFile(folder: string, within = ''): Promise<string | undefined> {
  const entries = (await readdir(join(folder, within), { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  if (within !== '' && entries.some(({ name }) => name === 'package.json')) {
    return undefined;
  }
  const file = entries.find((entry) => !entry.isDirectory() && entry.name.endsWith('.js'));
  if (file !== undefined) {
    return posix.join(within, file.name);
  }
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
      const found = await firstJavaScriptFile(folder, posix.join(within, entry.name));
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

/**
 * Sets up a distribution in a folder that holds a package.json (DIST-008): it
 * adds the bare minimum of Tessere packages to its dependencies, at the range
 * of this package's major, a bin, and writes the bin's file, a `services.yaml`
 * that wires the bare minimum, and a `Dockerfile` that builds the
 * distribution's image from its package, with its command as the entrypoint.
 * The distribution's command is named after its bin (DIST-014): `tessere`, at
 * `bin/tessere.js`, unless the package names one already, whose file isn't
 * there yet or runs the distribution.
 *
 * It never changes what is there: a dependency, a field or a file that exists
 * is kept. There are three exceptions: the type `commonjs`, which `npm init`
 * writes, and which it changes to `module`, since the bin is an ES module,
 * unless the package has `.js` files of its own, whose meaning that would
 * change; `@tessere/distro` as a devDependency, which it moves to the
 * dependencies, since the bin runs the command from it; and the range
 * `npm install` gives a Tessere package within major 0, `^0.y.z`, which admits
 * only one minor, and which it widens to `>=0.y.z <1.0.0`.
 *
 * @throws Error if the folder has no package.json, its package.json gives no
 *   name or version, its package is of type commonjs and has a `.js` file, or
 *   its bin names a file to write that Node.js wouldn't run as an ES module.
 */
export async function init(directory = '.'): Promise<InitResult> {
  const folder = resolve(directory);
  const metadata = await readPackageJson(folder);
  // The distribution reports its name and version (DIST-004), so its command
  // can't run without them: the readDistribution its bin calls refuses a
  // package.json that doesn't give both as text that isn't empty, as this does.
  const missing = Object.entries(IDENTITY).filter(([field]) => {
    const value = metadata[field];
    return typeof value !== 'string' || value === '';
  });
  if (missing.length > 0) {
    throw new Error(
      `The package.json, ${join(folder, 'package.json')}, gives no ${missing.map(([field]) => field).join(' or ')}, which the distribution reports, and without which its command can't run: set ${missing.length === 1 ? 'it' : 'them'} first, such as with npm pkg set ${missing.map(([field, example]) => `${field}=${example}`).join(' ')}`,
    );
  }
  const typeChanged = metadata.type === 'commonjs';
  if (typeChanged) {
    const file = await firstJavaScriptFile(folder);
    if (file !== undefined) {
      throw new Error(
        `The package is of type commonjs, but a distribution's bin is an ES module, and the type decides how Node.js runs the package's .js files, such as ${file}: make them ES modules, or rename them to .cjs, then set "type": "module" in its package.json`,
      );
    }
  }
  const found = distributionBin(await binsOf(folder, metadata));
  const bin = found ?? { ...DEFAULT_BIN, file: 'missing' };
  if (bin.file === 'missing' && !['.js', '.mjs', ''].includes(extname(bin.path))) {
    throw new Error(
      `The package.json gives its bin ${bin.name} the file ${bin.path}, but a distribution's bin is an ES module, which Node.js runs from a .js or .mjs file: rename it in the package.json`,
    );
  }

  const before = JSON.stringify(metadata);
  const range = majorRange(ownVersion());
  if (typeChanged) {
    metadata.type = 'module';
  }
  metadata.type ??= 'module';
  if (found === undefined) {
    metadata.bin = { [bin.name]: `./${bin.path}`, ...namedBins(metadata) };
  }
  const files = metadata.files ?? [];
  const published = dirname(bin.path) === '.' ? bin.path : dirname(bin.path);
  // A folder that is published already keeps what its other entries leave out.
  const included = files.some((entry) => published.startsWith(`${entry}/`));
  metadata.files = [...new Set([...files, ...(included ? [] : [published]), SERVICES_FILE])];
  metadata.engines = { node: '>=24', ...metadata.engines };
  const dependencies = { ...metadata.dependencies };
  // The bin runs the tessere command of @tessere/distro, so the distribution
  // needs it in its image, which installs no devDependencies.
  const { [DISTRO]: installed, ...devDependencies } = metadata.devDependencies ?? {};
  if (installed !== undefined) {
    dependencies[DISTRO] ??= installed;
    if (Object.keys(devDependencies).length > 0) {
      metadata.devDependencies = devDependencies;
    } else {
      delete metadata.devDependencies;
    }
  }
  for (const name of BARE_MINIMUM) {
    dependencies[name] ??= range;
  }
  metadata.dependencies = sorted(dependencies);
  widenRanges(metadata);

  const written: string[] = [];
  const kept: string[] = [];
  if (JSON.stringify(metadata) !== before) {
    await writeFile(join(folder, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`);
    written.push('package.json');
  }
  for (const [path, content] of [
    [bin.path, binSource(bin.name, bin.path)],
    [SERVICES_FILE, SERVICES],
    ['Dockerfile', dockerfile(bin.name)],
  ] as const) {
    const file = join(folder, path);
    if (existsSync(file)) {
      kept.push(path);
      continue;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    written.push(path);
  }
  if (written.includes(bin.path)) {
    await chmod(join(folder, bin.path), 0o755);
  }
  return { written, kept, command: bin.name, bin: bin.path, typeChanged };
}

// The dependencies that are Tessere packages, with their manifests, and those
// that aren't installed.
async function tesserePackages(
  from: string,
  names: readonly string[],
): Promise<{ found: TesserePackage[]; missing: string[] }> {
  const found: TesserePackage[] = [];
  const missing: string[] = [];
  for (const name of names) {
    let metadata;
    try {
      ({ metadata } = await readPackage(name, from));
    } catch {
      missing.push(name);
      continue;
    }
    if (metadata.tessere?.manifest !== undefined) {
      found.push({ name, manifest: await readManifest(name, from) });
    }
  }
  return { found, missing };
}

// The most undescribed types and entries a warning names.
const UNDESCRIBED_NAMED = 3;

// The components that leave types or entries of their manifests without a
// description (CORE-031), which editors and `tessere export components
// --type` show to the authors of scripts: one warning each, naming the first
// few.
function descriptionWarnings(found: readonly TesserePackage[], command: string): string[] {
  return found.flatMap(({ name, manifest }) => {
    const missing = undescribed(manifest);
    if (missing.length === 0) {
      return [];
    }
    const named = missing.slice(0, UNDESCRIBED_NAMED).join(', ');
    const more = missing.length > UNDESCRIBED_NAMED ? `, and ${missing.length - UNDESCRIBED_NAMED} more` : '';
    const what = missing.length === 1 ? 'type or entry has' : 'types and entries have';
    return [
      `${name}: ${missing.length} ${what} no description, which editors and ${command} export components --type show: ${named}${more}`,
    ];
  });
}

// The Tessere components among the devDependencies, which aren't wired: the
// image installs no devDependencies.
async function devDependencyWarnings(from: string, metadata: PackageJson): Promise<string[]> {
  const names = Object.keys(metadata.devDependencies ?? {}).filter(
    (name) => name !== DISTRO && metadata.dependencies?.[name] === undefined,
  );
  const { found } = await tesserePackages(from, names);
  const warnings = found
    .filter(({ manifest }) => Object.keys(manifest.types).length > 0)
    .map(
      ({ name }) =>
        `${name} is a devDependency, so it isn't wired: a distribution's image installs no devDependencies. Make it a dependency to offer its types.`,
    );
  if (metadata.devDependencies?.[DISTRO] !== undefined && metadata.dependencies?.[DISTRO] === undefined) {
    warnings.unshift(
      `${DISTRO} is a devDependency, but the distribution's command comes from it, and a distribution's image installs no devDependencies. Make it a dependency.`,
    );
  }
  return warnings;
}

// A value of a service definition, as a message names it.
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function valueOf(node: unknown): unknown {
  return isScalar(node) ? node.value : node;
}

// The package of an entry of `components`: a name, or `{ package, exclude }`.
function packageOfEntry(item: unknown): string | undefined {
  if (isScalar(item)) {
    return String(item.value);
  }
  if (isMap(item)) {
    const name = item.get('package');
    return typeof name === 'string' ? name : undefined;
  }
  return undefined;
}

function keyOf(pair: Pair): string {
  return String(valueOf(pair.key));
}

// The map at `key` of a map, created if it isn't there.
function mapAt(document: Document, parent: YAMLMap | Document, key: string): YAMLMap {
  const found = parent.get(key, true);
  if (isMap(found)) {
    return found;
  }
  const created = document.createNode({}) as YAMLMap;
  parent.set(key, created);
  return created;
}

// The list at `key` of a map, created if it isn't there.
function seqAt(document: Document, parent: YAMLMap | Document, key: string): YAMLSeq {
  const found = parent.get(key, true);
  if (isSeq(found)) {
    return found;
  }
  const created = document.createNode([]) as YAMLSeq;
  parent.set(key, created);
  return created;
}

// Every string at any depth of a value.
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsIn);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
}

// `components`: the dependencies whose manifests declare types, in the
// order they are listed, those that are new after them.
function updateComponents(document: Document, found: readonly TesserePackage[], changes: string[]): void {
  const components = found.filter(({ manifest }) => Object.keys(manifest.types).length > 0).map(({ name }) => name);
  const list = seqAt(document, document, 'components');
  const listed = new Set<string>();
  list.items = list.items.filter((item) => {
    const name = packageOfEntry(item);
    if (name === undefined) {
      return true;
    }
    if (!components.includes(name)) {
      changes.push(`- component ${name}`);
      return false;
    }
    listed.add(name);
    return true;
  });
  for (const name of components) {
    if (!listed.has(name)) {
      list.items.push(document.createNode(name));
      changes.push(`+ component ${name}`);
    }
  }
}

// `root` and `testRoot`, from the types the components provide: `Service`
// when a component provides it, or else `App`, for a distribution of
// command-line apps (DIST-009).
function updateRoots(document: Document, found: readonly TesserePackage[], changes: string[]): void {
  const types = new Set(found.flatMap(({ manifest }) => Object.keys(manifest.types)));
  const root = document.get('root');
  if (root === undefined) {
    const given = ['Service', 'App'].find((type) => types.has(type));
    if (given !== undefined) {
      document.set('root', given);
      changes.push(`+ root ${given}`);
    }
  } else if (!types.has(textOf(root))) {
    throw new Error(`The root type, ${textOf(root)}, isn't provided by any package the distribution depends on`);
  }
  const testRoot = document.get('testRoot');
  if (testRoot === undefined) {
    if (types.has('TestSuite')) {
      document.set('testRoot', 'TestSuite');
      changes.push('+ testRoot TestSuite');
    }
  } else if (!types.has(textOf(testRoot))) {
    document.delete('testRoot');
    changes.push(`- testRoot ${textOf(testRoot)}`);
  }
}

// The shared services: those whose package is no longer a dependency go, with
// their entries among the expression engines and the event subscribers, and
// as what gives `process`, the telemetry or the debugger, and those the
// packages declare that aren't there yet come (CORE-044).
function updateServices(
  document: Document,
  found: readonly TesserePackage[],
  dependencies: ReadonlySet<string>,
  changes: string[],
  warnings: string[],
): void {
  const services = mapAt(document, document, 'services');
  const removed = new Set<string>();
  for (const pair of [...services.items]) {
    const name = keyOf(pair);
    const definition = isMap(pair.value) ? pair.value.get('class') : undefined;
    const owner = typeof definition === 'string' ? definition.split('#')[0] : undefined;
    if (owner !== undefined && !dependencies.has(owner)) {
      services.delete(pair.key);
      removed.add(name);
      changes.push(`- service ${name}`);
    }
  }
  const removedRef = (value: unknown) => {
    const ref = String(valueOf(value));
    return ref.startsWith('@') && removed.has(ref.slice(1)) ? ref.slice(1) : undefined;
  };

  const expressions = document.get('expressions', true);
  const engines = isMap(expressions) ? expressions.get('engines', true) : undefined;
  if (isMap(expressions) && isMap(engines)) {
    for (const pair of [...engines.items]) {
      const service = removedRef(pair.value);
      if (service === undefined) {
        continue;
      }
      const indicator = keyOf(pair);
      if (String(expressions.get('default')) === indicator) {
        throw new Error(
          `The default expression engine, ${indicator}, is the shared service ${service}, whose package is no longer a dependency: set expressions.default to another engine, or keep the package`,
        );
      }
      engines.delete(pair.key);
      changes.push(`- expression engine ${indicator}`);
    }
  }
  const events = document.get('events', true);
  const subscribers = isMap(events) ? events.get('subscribers', true) : undefined;
  if (isSeq(subscribers)) {
    subscribers.items = subscribers.items.filter((item) => {
      if (removedRef(item) === undefined) {
        return true;
      }
      changes.push(`- event subscriber ${String(valueOf(item))}`);
      return false;
    });
  }
  for (const key of ['process', 'telemetry', 'debugger'] as const) {
    const named = document.get(key, true);
    if (named !== undefined && removedRef(named) !== undefined) {
      document.delete(key);
      changes.push(`- ${key} ${String(valueOf(named))}`);
    }
  }
  const data = document.toJS() as ServiceDefinitionData;
  for (const [name, service] of Object.entries(data.services ?? {})) {
    for (const value of stringsIn(service.args)) {
      const gone = removedRef(value);
      if (gone !== undefined) {
        throw new Error(
          `The shared service ${name} refers to @${gone}, whose package is no longer a dependency: change its args, or keep the package`,
        );
      }
    }
  }

  const added: { name: string; owner: string; args: unknown }[] = [];
  for (const { name: owner, manifest } of found) {
    for (const [name, declared] of Object.entries(manifest.services ?? {})) {
      if (services.has(name)) {
        continue;
      }
      added.push({ name, owner, args: declared.args });
      const definition = `${owner}#${declared.export}`;
      services.set(
        name,
        document.createNode({
          class: definition,
          ...(declared.args === undefined ? {} : { args: declared.args }),
          ...(declared.scope === undefined ? {} : { scope: declared.scope }),
        }),
      );
      changes.push(`+ service ${name} (${definition})`);
      if (declared.expressions !== undefined) {
        addEngine(document, declared.expressions, name, changes, warnings);
      }
      if (declared.subscriber === true) {
        const list = seqAt(document, mapAt(document, document, 'events'), 'subscribers');
        if (!list.items.some((item) => valueOf(item) === `@${name}`)) {
          list.items.push(document.createNode(`@${name}`));
          changes.push(`+ event subscriber @${name}`);
        }
      }
      if (declared.process === true) {
        addNamed(document, 'process', name, changes, warnings);
      }
      if (declared.telemetry === true) {
        addNamed(document, 'telemetry', name, changes, warnings);
      }
      if (declared.debugger === true) {
        addNamed(document, 'debugger', name, changes, warnings);
      }
    }
  }

  // A service that a package declares may run on another, as the CoffeeScript
  // engine runs on the JavaScript engine: that one must be there too.
  for (const { name, owner, args } of added) {
    for (const value of stringsIn(args)) {
      if (value.startsWith('@') && !services.has(value.slice(1))) {
        throw new Error(
          `The shared service ${name}, which ${owner} declares, needs @${value.slice(1)}, which the distribution doesn't have: add the package that declares it, or define it under services`,
        );
      }
    }
  }

  if (!services.has('Logger')) {
    throw new Error(
      "A distribution needs a shared service named Logger, such as @tessere/logger's, which the runtime engine writes the system log through",
    );
  }
}

// Registers a new shared service as the expression engine of an indicator,
// and as the default engine if there is none.
function addEngine(
  document: Document,
  indicator: string,
  service: string,
  changes: string[],
  warnings: string[],
): void {
  const expressions = mapAt(document, document, 'expressions');
  const engines = mapAt(document, expressions, 'engines');
  const taken = engines.get(indicator);
  if (taken !== undefined) {
    warnings.push(
      `The expression engine ${indicator} is ${textOf(taken)} already, so the shared service ${service} is no engine: give it an indicator of its own in expressions.engines`,
    );
    return;
  }
  engines.set(indicator, `@${service}`);
  changes.push(`+ expression engine ${indicator}`);
  if (expressions.get('default') === undefined) {
    expressions.set('default', indicator);
    changes.push(`+ default expression engine ${indicator}`);
  }
}

// Names a new shared service as what gives the values a script's Config
// reads as `process` (CORE-045), as the telemetry provider (CORE-047), or as
// the debug session (CORE-050), unless another service is named there.
function addNamed(
  document: Document,
  key: 'process' | 'telemetry' | 'debugger',
  service: string,
  changes: string[],
  warnings: string[],
): void {
  const taken = document.get(key);
  if (taken !== undefined) {
    const what = key === 'process' ? "doesn't give it" : "isn't it";
    warnings.push(
      `${key} is ${textOf(taken)} already, so the shared service ${service} ${what}: name one of them in ${key}`,
    );
    return;
  }
  document.set(key, `@${service}`);
  changes.push(`+ ${key} @${service}`);
}

// What update would make of a distribution's service definition, and the
// changes it would make.
async function plan(
  directory: string,
  command: string,
): Promise<{ document: Document; file: string; folder: string; metadata: PackageJson } & UpdateResult> {
  const folder = resolve(directory);
  const metadata = await readPackageJson(folder);
  const from = join(folder, 'package.json');
  const file = join(folder, SERVICES_FILE);
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch {
    throw new Error(`There is no ${SERVICES_FILE} in ${folder}: run ${command} distro init first`);
  }
  const document = parseDocument(source);
  const [problem] = document.errors;
  if (problem !== undefined) {
    throw new Error(`${file} can't be read: ${problem.message}`);
  }

  const dependencies = Object.keys(metadata.dependencies ?? {});
  const { found, missing } = await tesserePackages(from, dependencies);
  if (missing.length > 0) {
    throw new Error(`These dependencies aren't installed: ${missing.join(', ')}. Run npm install first`);
  }
  const changes: string[] = [];
  const own = (distributionBin(await binsOf(folder, metadata)) ?? DEFAULT_BIN).name;
  const warnings = [...(await devDependencyWarnings(from, metadata)), ...descriptionWarnings(found, own)];
  updateComponents(document, found, changes);
  updateRoots(document, found, changes);
  updateServices(document, found, new Set(dependencies), changes, warnings);
  const ranges = widenRanges(metadata);
  return { document, file, folder, metadata, changes, ranges, warnings };
}

// Loads a service definition as a distribution's command does, and closes it
// again, so that a definition that doesn't load is found here.
async function load(file: string): Promise<void> {
  let locator: ServiceLocator;
  try {
    locator = await ServiceLocator.create(file, process.env);
  } catch (error) {
    throw new Error(`The service definition doesn't load: ${messageOf(error)}`, { cause: error });
  }
  await locator.close();
}

/**
 * Brings a distribution's `services.yaml` in step with its package.json
 * (DIST-009): its `components` become the Tessere packages among its
 * dependencies whose manifests declare types, `root` and `testRoot` follow
 * the types they provide, and the shared services the packages declare are
 * added, while those whose package is no longer a dependency are removed.
 * Everything else is kept as it is written, comments included. The new
 * definition is loaded before it replaces the old one, which is not
 * rewritten if nothing changed. It also widens the ranges of Tessere packages
 * in package.json that admit only one minor of major 0, as `npm install`
 * writes them, `^0.y.z`, to `>=0.y.z <1.0.0`.
 *
 * @param command The name of the command that runs it, such as `tessere`,
 *   whose `distro init` the error for a folder without a `services.yaml`
 *   names.
 * @throws Error if there is no `services.yaml`, a dependency isn't installed,
 *   a removal would leave a reference or the default expression engine
 *   without its service, there would be no `Logger`, or the definition
 *   doesn't load.
 */
export async function update(directory = '.', command = 'tessere'): Promise<UpdateResult> {
  const { document, file, folder, metadata, changes, ranges, warnings } = await plan(directory, command);
  if (changes.length === 0) {
    await load(file);
  } else {
    // In the definition's own folder, so that its packages are found from
    // there too.
    const temporary = join(dirname(file), `.services-${randomUUID()}.yaml`);
    await writeFile(temporary, document.toString(RENDER));
    try {
      await load(temporary);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    await rename(temporary, file);
  }
  if (ranges.length > 0) {
    await writeFile(join(folder, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  }
  return { changes, ranges, warnings };
}

/**
 * Finds what `update` would change in a distribution's `services.yaml`, and
 * the ranges it would widen in its package.json, without changing either
 * (DIST-010), and, if nothing in the definition, that it loads. It is meant
 * for CI: the distribution is in step if the changes and the ranges are empty.
 *
 * @param command As for `update`.
 * @throws Error as `update` does.
 */
export async function check(directory = '.', command = 'tessere'): Promise<UpdateResult> {
  const { file, changes, ranges, warnings } = await plan(directory, command);
  if (changes.length === 0) {
    await load(file);
  }
  return { changes, ranges, warnings };
}
