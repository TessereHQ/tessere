import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from '@jest/globals';
import { parse } from 'yaml';
import { check, init, majorRange, ownVersion, update, widenedRange } from './Distro';
import { binSource, dockerfile, SERVICES } from './Templates';

// Each test builds a distribution of its own, in a folder of this package,
// from which the workspace's @tessere packages are found as they are from a
// distribution's own folder: the packages it lists in services.yaml are
// resolved from there. Packages of the test's own, such as a custom
// component, are installed in the distribution's own node_modules.

const here = fileURLToPath(new URL('..', import.meta.url));
// The range of this package's major, such as ^0, which init gives the packages it adds.
const range = `^${ownVersion().split('.')[0]}`;
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

type PackageJson = {
  type?: string;
  bin?: unknown;
  files?: string[];
  engines?: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies?: Record<string, string>;
};

// A folder of the test's own, with a package.json, unless metadata is null.
async function folder(metadata: object | null = { name: '@acme/tessere', version: '1.0.0' }): Promise<string> {
  await mkdir(join(here, '.tmp'), { recursive: true });
  const dir = await mkdtemp(join(here, '.tmp', 'distro-'));
  dirs.push(dir);
  if (metadata !== null) {
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata, null, 2));
  }
  return dir;
}

// A distribution that init set up, as it is once its packages are installed.
async function distribution(): Promise<string> {
  const dir = await folder();
  await init(dir);
  return dir;
}

// Writes a file of a folder, with the folders above it.
async function write(dir: string, path: string, text = ''): Promise<void> {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), text);
}

// The line of a distribution's Dockerfile that starts its command.
async function entrypoint(dir: string): Promise<string | undefined> {
  return (await readFile(join(dir, 'Dockerfile'), 'utf8')).split('\n').find((line) => line.startsWith('ENTRYPOINT'));
}

async function packageJson(dir: string): Promise<PackageJson> {
  return JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as PackageJson;
}

// Changes the dependencies of a distribution's package.json.
async function dependencies(dir: string, change: (dependencies: Record<string, string>) => void): Promise<void> {
  const metadata = await packageJson(dir);
  change(metadata.dependencies);
  await writeFile(join(dir, 'package.json'), JSON.stringify(metadata, null, 2));
}

async function services(dir: string): Promise<string> {
  return readFile(join(dir, 'services.yaml'), 'utf8');
}

// Installs a package of the test's own in a distribution's node_modules,
// with its manifest and its module.
async function install(dir: string, name: string, manifest: string, module: string): Promise<void> {
  const root = join(dir, 'node_modules', name);
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
      tessere: { manifest: 'manifest.yaml' },
    }),
  );
  await writeFile(join(root, 'manifest.yaml'), manifest);
  await writeFile(join(root, 'index.js'), module);
}

// A custom component: a listener type of an organization's own.
const MAINFRAME = [
  'types:',
  '  MainframeListener:',
  '    kind: listener',
  '    export: MainframeListener',
  '    description: Receives the transactions of the mainframe.',
  '    id: required',
  '    schema: { type: object }',
].join('\n');

describe('majorRange', () => {
  it('is the range of the major, which admits every release within it', () => {
    expect(majorRange('0.3.1')).toBe('^0');
    expect(majorRange('1.4.0')).toBe('^1');
    expect(majorRange('12.0.0-rc.1')).toBe('^12');
  });
});

describe('widenedRange', () => {
  it('widens the range npm install writes within major 0 to every later release of the major', () => {
    expect(widenedRange('^0.4.2')).toBe('>=0.4.2 <1.0.0');
    expect(widenedRange('^0.0.3')).toBe('>=0.0.3 <1.0.0');
  });

  it('leaves every other range, such as those of the major and those from 1.0', () => {
    for (const range of ['^0', '>=0.4.2 <1.0.0', '^1.2.3', '~0.4.2', '0.4.2', 'latest']) {
      expect(widenedRange(range)).toBeUndefined();
    }
  });
});

describe('init', () => {
  it("adds the bare minimum to a package's dependencies, and writes its bin, services.yaml and Dockerfile", async () => {
    const dir = await folder();
    expect(await init(dir)).toEqual({
      written: ['package.json', 'bin/tessere.js', 'services.yaml', 'Dockerfile'],
      kept: [],
      command: 'tessere',
      bin: 'bin/tessere.js',
      typeChanged: false,
    });
    const metadata = await packageJson(dir);
    expect(metadata).toMatchObject({
      type: 'module',
      bin: { tessere: './bin/tessere.js' },
      files: ['bin', 'services.yaml'],
      engines: { node: '>=24' },
    });
    expect(metadata.devDependencies).toBeUndefined();
    // The range of the major, rather than of this tool's version, which another
    // package may never have released.
    expect(range).toMatch(/^\^\d+$/);
    expect(metadata.dependencies).toEqual({
      '@tessere/config': range,
      '@tessere/distro': range,
      '@tessere/expression-javascript': range,
      '@tessere/logger': range,
      '@tessere/service': range,
      '@tessere/sink-console': range,
      '@tessere/test': range,
      '@tessere/workflow': range,
    });
    expect(await services(dir)).toBe(SERVICES);
    expect(await readFile(join(dir, 'Dockerfile'), 'utf8')).toBe(dockerfile('tessere'));
    const bin = join(dir, 'bin/tessere.js');
    expect(await readFile(bin, 'utf8')).toContain('main(readDistribution(');
    expect((await stat(bin)).mode & 0o111).not.toBe(0);
  });

  it('keeps what is there: dependencies, fields and files', async () => {
    const dir = await folder({
      name: '@acme/tessere',
      version: '1.0.0',
      bin: { audit: './bin/audit.js' },
      files: ['lib'],
      engines: { node: '>=26' },
      dependencies: { '@tessere/service': '^0.1.5' },
      devDependencies: { typescript: '^5.0.0' },
    });
    await write(dir, 'bin/audit.js', "console.log('audit');\n");
    await write(dir, 'Dockerfile', 'FROM scratch\n');
    expect(await init(dir)).toMatchObject({
      written: ['package.json', 'bin/tessere.js', 'services.yaml'],
      kept: ['Dockerfile'],
      command: 'tessere',
    });
    const metadata = await packageJson(dir);
    expect(metadata.bin).toEqual({ tessere: './bin/tessere.js', audit: './bin/audit.js' });
    expect(metadata.files).toEqual(['lib', 'bin', 'services.yaml']);
    expect(metadata.engines).toEqual({ node: '>=26' });
    // Except the range npm install writes within major 0, which admits only one minor.
    expect(metadata.dependencies['@tessere/service']).toBe('>=0.1.5 <1.0.0');
    expect(metadata.devDependencies).toEqual({ typescript: '^5.0.0' });
    expect(await readFile(join(dir, 'Dockerfile'), 'utf8')).toBe('FROM scratch\n');

    // A second time, it has nothing left to do.
    expect(await init(dir)).toMatchObject({ written: [], kept: ['bin/tessere.js', 'services.yaml', 'Dockerfile'] });
  });

  it('moves @tessere/distro from the devDependencies to the dependencies, with its range widened', async () => {
    const alone = await folder({ name: 'a', version: '1.0.0', devDependencies: { '@tessere/distro': '^0.1.5' } });
    await init(alone);
    const metadata = await packageJson(alone);
    expect(metadata.dependencies['@tessere/distro']).toBe('>=0.1.5 <1.0.0');
    expect(metadata.devDependencies).toBeUndefined();

    const among = await folder({
      name: 'a',
      version: '1.0.0',
      devDependencies: { '@tessere/distro': '^0.1.5', typescript: '^5.0.0' },
    });
    await init(among);
    expect((await packageJson(among)).devDependencies).toEqual({ typescript: '^5.0.0' });
  });

  it('makes a package of type commonjs, as npm init writes it, one of ES modules', async () => {
    const dir = await folder({ name: 'a', version: '1.0.0', main: 'index.js', type: 'commonjs' });
    // None of these is a .js file of the package's own, whose meaning its type decides.
    await write(dir, 'node_modules/dependency/index.js');
    await write(dir, '.cache/build.js');
    await write(dir, 'lib/util.cjs');
    await write(dir, 'example/package.json', '{}');
    await write(dir, 'example/index.js');
    expect(await init(dir)).toMatchObject({ typeChanged: true, command: 'tessere' });
    expect((await packageJson(dir)).type).toBe('module');
    expect(await init(dir)).toMatchObject({ written: [], typeChanged: false });
  });

  it('refuses a package of type commonjs that has .js files of its own, naming the first, and changes nothing', async () => {
    const dir = await folder({ name: 'a', version: '1.0.0', type: 'commonjs' });
    await write(dir, 'src/z.js');
    await write(dir, 'lib/deep/a.js');
    await write(dir, 'lib/b.js');
    await expect(init(dir)).rejects.toThrow(
      /The package is of type commonjs.*such as lib\/b\.js: make them ES modules, or rename them to \.cjs, then set "type": "module"/,
    );
    expect(await readdir(dir)).toEqual(['lib', 'package.json', 'src']);
    expect((await packageJson(dir)).type).toBe('commonjs');
  });

  // What the bin of a distribution's runs, and that of another tool.
  const RUNS = "import { main } from '@tessere/distro';\n";
  const OTHER = "console.log('audit');\n";

  it.each<[string, { bin: unknown; files?: Record<string, string> }, { command: string; bin: string }]>([
    ['by name, whose file is missing', { bin: { acme: 'bin/acme.js' } }, { command: 'acme', bin: 'bin/acme.js' }],
    ['as a path alone, after the package', { bin: './cli/run.mjs' }, { command: 'acme-cli', bin: 'cli/run.mjs' }],
    ['without an extension', { bin: { acme: 'bin/acme' } }, { command: 'acme', bin: 'bin/acme' }],
    [
      'whose file runs the distribution',
      { bin: { acme: './dist/cli/acme.js' }, files: { 'dist/cli/acme.js': RUNS } },
      { command: 'acme', bin: 'dist/cli/acme.js' },
    ],
    [
      'beside a tool of another kind',
      { bin: { audit: 'bin/audit.js', acme: 'bin/acme.js' }, files: { 'bin/audit.js': OTHER } },
      { command: 'acme', bin: 'bin/acme.js' },
    ],
    [
      'that runs the distribution, before one that is missing',
      { bin: { audit: 'dist/audit.js', acme: 'bin/acme.js' }, files: { 'bin/acme.js': RUNS } },
      { command: 'acme', bin: 'bin/acme.js' },
    ],
    [
      'named tessere, before another',
      { bin: { acme: 'bin/acme.js', tessere: 'bin/run.js' }, files: { 'bin/acme.js': RUNS } },
      { command: 'tessere', bin: 'bin/run.js' },
    ],
    [
      'named tessere, which may run the distribution through another module',
      { bin: { tessere: './cli.js' }, files: { 'cli.js': "import './main.js';\n" } },
      { command: 'tessere', bin: 'cli.js' },
    ],
  ])('takes the bin a package has as its command, %s', async (_, { bin, files = {} }, expected) => {
    const dir = await folder({ name: '@acme/acme-cli', version: '1.0.0', type: 'module', bin });
    for (const [path, text] of Object.entries(files)) {
      await write(dir, path, text);
    }
    const result = await init(dir);
    expect(result).toMatchObject(expected);
    // The field is kept as it is, and no tessere is added beside it.
    expect((await packageJson(dir)).bin).toEqual(bin);
    const there = files[expected.bin];
    expect(result[there === undefined ? 'written' : 'kept']).toContain(expected.bin);
    expect(await readFile(join(dir, expected.bin), 'utf8')).toBe(there ?? binSource(expected.command, expected.bin));
    expect(await entrypoint(dir)).toBe(`ENTRYPOINT ["/usr/bin/tini", "--", "${expected.command}"]`);

    const before = await readFile(join(dir, 'package.json'), 'utf8');
    expect(await init(dir)).toMatchObject({ ...expected, written: [] });
    expect(await readFile(join(dir, 'package.json'), 'utf8')).toBe(before);
  });

  it('keeps a bin given as a path that does something else, by the name npm gives it, beside tessere', async () => {
    const dir = await folder({ name: '@acme/audit', version: '1.0.0', bin: 'audit.js' });
    await write(dir, 'audit.js', OTHER);
    expect(await init(dir)).toMatchObject({ command: 'tessere', bin: 'bin/tessere.js' });
    expect((await packageJson(dir)).bin).toEqual({ tessere: './bin/tessere.js', audit: 'audit.js' });
  });

  it("publishes the folder of the bin's file, or the file itself in the package's own folder", async () => {
    const filesFor = async (bin: string, files?: string[]) => {
      const dir = await folder({ name: 'a', version: '1.0.0', bin: { acme: bin }, files });
      await init(dir);
      return (await packageJson(dir)).files;
    };
    expect(await filesFor('./acme.js')).toEqual(['acme.js', 'services.yaml']);
    expect(await filesFor('cli/acme.js', ['lib'])).toEqual(['lib', 'cli', 'services.yaml']);
    // A folder that is published already, less what the entries after it leave out.
    const files = ['dist', '!dist/**/*.map'];
    expect(await filesFor('dist/cli/acme.js', files)).toEqual([...files, 'services.yaml']);
  });

  it.each([
    ['bin/tessere.js', '..'],
    ['dist/cli/acme.mjs', '../..'],
    ['acme.js', '.'],
  ])("has the bin at %s read the distribution from the package's folder", (path, root) => {
    expect(binSource('acme', path)).toContain(`new URL('${root}', import.meta.url)`);
  });

  it("refuses a bin to write whose name Node.js doesn't run as an ES module, and changes nothing", async () => {
    for (const path of ['bin/acme.cjs', 'bin/acme.ts', 'acme.sh']) {
      const dir = await folder({ name: 'a', version: '1.0.0', bin: { acme: path } });
      await expect(init(dir)).rejects.toThrow(`gives its bin acme the file ${path}, but a distribution's bin is an ES`);
      expect(await readdir(dir)).toEqual(['package.json']);
    }
  });

  it("refuses a folder without a package.json, or whose package.json can't be read", async () => {
    const empty = await folder(null);
    await expect(init(empty)).rejects.toThrow(`There is no package.json in ${empty}`);
    const broken = await folder(null);
    await writeFile(join(broken, 'package.json'), '{ "name": ');
    await expect(init(broken)).rejects.toThrow(`The package.json in ${broken} can't be read`);
  });

  it.each<[string, object, string, string]>([
    [
      'no name or version',
      { private: true },
      'name or version',
      'them first, such as with npm pkg set name=@acme/tessere version=1.0.0',
    ],
    ['no name', { version: '1.0.0' }, 'name', 'it first, such as with npm pkg set name=@acme/tessere'],
    ['no version', { name: '@acme/tessere' }, 'version', 'it first, such as with npm pkg set version=1.0.0'],
    ['an empty name', { name: '', version: '1.0.0' }, 'name', 'it first, such as with npm pkg set name=@acme/tessere'],
    [
      'a version that is no text',
      { name: 'a', version: 1 },
      'version',
      'it first, such as with npm pkg set version=1.0.0',
    ],
  ])(
    "refuses a package.json that gives %s, without which the distribution's command can't run, and changes nothing",
    async (_, metadata, missing, set) => {
      const dir = await folder(metadata);
      const file = join(dir, 'package.json');
      const before = await readFile(file, 'utf8');
      await expect(init(dir)).rejects.toThrow(
        `The package.json, ${file}, gives no ${missing}, which the distribution reports, and without which its command can't run: set ${set}`,
      );
      expect(await readdir(dir)).toEqual(['package.json']);
      expect(await readFile(file, 'utf8')).toBe(before);
    },
  );

  it('writes the Dockerfile of the Standard Distribution, with the name of the command alone particular to it', async () => {
    const standard = await readFile(join(here, '../tessere/Dockerfile'), 'utf8');
    expect(dockerfile('tessere')).toBe(standard);

    const lines = dockerfile('acme').split('\n');
    const different = standard.split('\n').flatMap((line, index) => (line === lines[index] ? [] : [lines[index]]));
    expect(lines).toHaveLength(standard.split('\n').length);
    expect(different).toEqual([
      '# npm package, with its `acme` command as the entrypoint. It is built from',
      '# package, as an image, or as both. But for the name of the command, here and',
      "# in the entrypoint below, it is the Standard Distribution's Dockerfile.",
      'ENTRYPOINT ["/usr/bin/tini", "--", "acme"]',
    ]);
  });
});

describe('update and check', () => {
  it('find nothing to change in what init wrote, which loads', async () => {
    const dir = await distribution();
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });
    expect(await update(dir)).toEqual({ changes: [], ranges: [], warnings: [] });
    expect(await services(dir)).toBe(SERVICES);
  });

  it('add the components and the shared services of new dependencies, and keep the rest as it is written', async () => {
    const dir = await distribution();
    await dependencies(dir, (all) => {
      all['@tessere/listener-http'] = range;
      all['@tessere/expression-mustache'] = range;
    });
    const changes = [
      '+ component @tessere/listener-http',
      '+ service MustacheExpressions (@tessere/expression-mustache#ExpressionEngine)',
      '+ expression engine mus',
    ];
    expect(await check(dir)).toEqual({ changes, ranges: [], warnings: [] });
    expect(await services(dir)).toBe(SERVICES);

    expect(await update(dir)).toEqual({ changes, ranges: [], warnings: [] });
    const written = await services(dir);
    expect(parse(written)).toMatchObject({
      components: expect.arrayContaining(['@tessere/service', '@tessere/listener-http']) as unknown,
      services: { MustacheExpressions: { class: '@tessere/expression-mustache#ExpressionEngine' } },
      expressions: { default: 'js', engines: { js: '@JavaScriptExpressions', mus: '@MustacheExpressions' } },
    });
    // The comments and the layout of what didn't change are as they were.
    expect(written).toContain('# The logger, which the runtime engine writes the system log through: its\n');
    expect(written).toContain("    args: ['%env(LOG_LEVEL)%', $context, ['@SystemConsole']]\n");
    // No temporary file is left behind.
    expect((await readdir(dir)).filter((name) => name.startsWith('.services-'))).toEqual([]);
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });
  });

  it("widen the ranges of Tessere packages that admit only one minor of major 0, and no other package's", async () => {
    const dir = await distribution();
    await dependencies(dir, (all) => {
      all['@tessere/listener-http'] = '^0.3.1';
      all['@tessere/logger'] = '>=0.2.0 <1.0.0';
      all.yaml = '^0.9.0';
    });
    const ranges = ['@tessere/listener-http: ^0.3.1 → >=0.3.1 <1.0.0'];
    expect(await check(dir)).toEqual({ changes: ['+ component @tessere/listener-http'], ranges, warnings: [] });
    expect((await packageJson(dir)).dependencies['@tessere/listener-http']).toBe('^0.3.1');

    expect(await update(dir)).toEqual({ changes: ['+ component @tessere/listener-http'], ranges, warnings: [] });
    expect((await packageJson(dir)).dependencies).toMatchObject({
      '@tessere/listener-http': '>=0.3.1 <1.0.0',
      '@tessere/logger': '>=0.2.0 <1.0.0',
      yaml: '^0.9.0',
    });
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });
  });

  it('remove what depends on a package that is no longer a dependency', async () => {
    const dir = await distribution();
    await dependencies(dir, (all) => {
      all['@tessere/expression-mustache'] = range;
    });
    await update(dir);
    await dependencies(dir, (all) => {
      delete all['@tessere/expression-mustache'];
      delete all['@tessere/test'];
    });
    expect((await update(dir)).changes).toEqual([
      '- component @tessere/test',
      '- testRoot TestSuite',
      '- service MustacheExpressions',
      '- expression engine mus',
    ]);
    const data = parse(await services(dir)) as Record<string, unknown>;
    expect(data.testRoot).toBeUndefined();
    expect(data.components).not.toContain('@tessere/test');
    expect(data.expressions).toEqual({ default: 'js', engines: { js: '@JavaScriptExpressions' } });
  });

  it('keep an entry that excludes types, and the order of the components', async () => {
    const dir = await distribution();
    const source = (await services(dir)).replace(
      "  - '@tessere/workflow'\n",
      "  - package: '@tessere/workflow'\n    exclude: [DelayStep]\n",
    );
    await writeFile(join(dir, 'services.yaml'), source);
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });
    await dependencies(dir, (all) => {
      all['@tessere/listener-http'] = range;
    });
    await update(dir);
    expect((parse(await services(dir)) as { components: unknown[] }).components).toEqual([
      '@tessere/service',
      '@tessere/config',
      { package: '@tessere/workflow', exclude: ['DelayStep'] },
      '@tessere/logger',
      '@tessere/sink-console',
      '@tessere/test',
      '@tessere/listener-http',
    ]);
  });

  it("add the components of the distribution's own packages, and the subscribers they declare", async () => {
    const dir = await distribution();
    await install(dir, '@acme/listener-mainframe', MAINFRAME, 'export class MainframeListener {}\n');
    await install(
      dir,
      '@acme/audit',
      'types: {}\nservices:\n  Audit:\n    export: Audit\n    args: [$context]\n    subscriber: true\n',
      'export class Audit {\n  constructor(context) {\n    this.context = context;\n  }\n  receive() {}\n}\n',
    );
    await dependencies(dir, (all) => {
      all['@acme/listener-mainframe'] = '^1.0.0';
      all['@acme/audit'] = '^1.0.0';
    });
    expect((await update(dir)).changes).toEqual([
      '+ component @acme/listener-mainframe',
      '+ service Audit (@acme/audit#Audit)',
      '+ event subscriber @Audit',
    ]);
    expect(parse(await services(dir))).toMatchObject({
      services: { Audit: { class: '@acme/audit#Audit', args: ['$context'] } },
      events: { subscribers: ['@Logger', '@Audit'] },
    });
  });

  it('warn about a component that leaves types or entries without a description, which editors show', async () => {
    const dir = await distribution();
    const undescribedListener = [
      'types:',
      '  MainframeListener:',
      '    kind: listener',
      '    export: MainframeListener',
      '    id: required',
      '    schema:',
      '      type: object',
      '      properties:',
      '        port: { type: integer, description: The port it listens on. }',
      '        region: { type: string }',
      '        Config:',
      '          type: object',
      '          description: How it connects.',
      '          properties: { host: { type: string }, user: { type: string }, key: { type: string } }',
    ].join('\n');
    await install(dir, '@acme/listener-mainframe', undescribedListener, 'export class MainframeListener {}\n');
    await dependencies(dir, (all) => {
      all['@acme/listener-mainframe'] = '^1.0.0';
    });
    expect((await update(dir)).warnings).toEqual([
      '@acme/listener-mainframe: 5 types and entries have no description, which editors and tessere export components --type show: MainframeListener, MainframeListener.region, MainframeListener.Config.host, and 2 more',
    ]);
    expect((await check(dir)).warnings).toHaveLength(1);

    // It names the distribution's own command.
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ ...(await packageJson(dir)), bin: { acme: 'bin/tessere.js' } }),
    );
    expect((await check(dir)).warnings).toEqual([
      expect.stringContaining('which editors and acme export components --type show'),
    ]);
  });

  it('name what gives process, unless another service does, and remove it with its package', async () => {
    const dir = await distribution();
    expect(parse(await services(dir))).toMatchObject({
      services: { Process: { class: '@tessere/config#ProcessValues' } },
      process: '@Process',
    });
    await install(
      dir,
      '@acme/process',
      'types: {}\nservices:\n  AcmeProcess:\n    export: AcmeProcess\n    process: true\n',
      "export class AcmeProcess {\n  schema = { type: 'object', properties: [] };\n  getValues() {\n    return {};\n  }\n}\n",
    );
    await dependencies(dir, (all) => {
      all['@acme/process'] = '^1.0.0';
    });
    expect(await update(dir)).toEqual({
      changes: ['+ service AcmeProcess (@acme/process#AcmeProcess)'],
      ranges: [],
      warnings: [
        "process is @Process already, so the shared service AcmeProcess doesn't give it: name one of them in process",
      ],
    });

    // The maintainer chooses it, and later drops its package.
    await writeFile(join(dir, 'services.yaml'), (await services(dir)).replace("'@Process'", "'@AcmeProcess'"));
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });
    await dependencies(dir, (all) => {
      delete all['@acme/process'];
    });
    expect((await update(dir)).changes).toEqual(['- service AcmeProcess', '- process @AcmeProcess']);
    expect((parse(await services(dir)) as Record<string, unknown>).process).toBeUndefined();
  });

  it('name the telemetry provider a package declares, unless another is named, and remove it with its package', async () => {
    const dir = await distribution();
    const provider = [
      'export class Telemetry {',
      '  forComponent() {}',
      '  current() {}',
      '  async start() {}',
      '  async flush() {}',
      '}',
      '',
    ].join('\n');
    await install(
      dir,
      '@acme/telemetry',
      "types: {}\nservices:\n  AcmeTelemetry:\n    export: Telemetry\n    args: ['%env(ACME_TELEMETRY)%']\n    telemetry: true\n",
      provider,
    );
    await dependencies(dir, (all) => {
      all['@acme/telemetry'] = '^1.0.0';
    });
    expect(await update(dir)).toEqual({
      changes: ['+ service AcmeTelemetry (@acme/telemetry#Telemetry)', '+ telemetry @AcmeTelemetry'],
      ranges: [],
      warnings: [],
    });
    expect(parse(await services(dir))).toMatchObject({
      services: { AcmeTelemetry: { class: '@acme/telemetry#Telemetry', args: ['%env(ACME_TELEMETRY)%'] } },
      telemetry: '@AcmeTelemetry',
    });
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });

    // A second provider leaves the first one named.
    await install(
      dir,
      '@acme/telemetry-other',
      'types: {}\nservices:\n  OtherTelemetry:\n    export: Telemetry\n    telemetry: true\n',
      provider,
    );
    await dependencies(dir, (all) => {
      all['@acme/telemetry-other'] = '^1.0.0';
    });
    expect((await update(dir)).warnings).toEqual([
      "telemetry is @AcmeTelemetry already, so the shared service OtherTelemetry isn't it: name one of them in telemetry",
    ]);

    await dependencies(dir, (all) => {
      delete all['@acme/telemetry'];
    });
    expect((await update(dir)).changes).toEqual(['- service AcmeTelemetry', '- telemetry @AcmeTelemetry']);
    expect((parse(await services(dir)) as Record<string, unknown>).telemetry).toBeUndefined();
  });

  it('name the debugger a package declares, unless another is named, and remove it with its package', async () => {
    const dir = await distribution();
    const session = [
      'export class DebugAdapter {',
      '  forComponent() {}',
      '  async start() {}',
      '  async stop() {}',
      '}',
      '',
    ];
    await install(
      dir,
      '@acme/debugger',
      'types: {}\nservices:\n  AcmeDebugger:\n    export: DebugAdapter\n    args: [$context]\n    debugger: true\n',
      session.join('\n'),
    );
    await dependencies(dir, (all) => {
      all['@acme/debugger'] = '^1.0.0';
    });
    expect(await update(dir)).toEqual({
      changes: ['+ service AcmeDebugger (@acme/debugger#DebugAdapter)', '+ debugger @AcmeDebugger'],
      ranges: [],
      warnings: [],
    });
    expect(parse(await services(dir))).toMatchObject({
      services: { AcmeDebugger: { class: '@acme/debugger#DebugAdapter', args: ['$context'] } },
      debugger: '@AcmeDebugger',
    });
    expect(await check(dir)).toEqual({ changes: [], ranges: [], warnings: [] });

    // A second session leaves the first one named.
    await install(
      dir,
      '@acme/debugger-other',
      'types: {}\nservices:\n  OtherDebugger:\n    export: DebugAdapter\n    debugger: true\n',
      session.join('\n'),
    );
    await dependencies(dir, (all) => {
      all['@acme/debugger-other'] = '^1.0.0';
    });
    expect((await update(dir)).warnings).toEqual([
      "debugger is @AcmeDebugger already, so the shared service OtherDebugger isn't it: name one of them in debugger",
    ]);

    await dependencies(dir, (all) => {
      delete all['@acme/debugger'];
    });
    expect((await update(dir)).changes).toEqual(['- service AcmeDebugger', '- debugger @AcmeDebugger']);
    expect((parse(await services(dir)) as Record<string, unknown>).debugger).toBeUndefined();
  });

  it('refuse a service that a package declares, which needs a service the distribution lacks', async () => {
    const dir = await distribution();
    const manifest = (args: string) =>
      `types: {}\nservices:\n  AcmeCoffee:\n    export: Engine\n    args: ${args}\n    expressions: coffee\n`;
    const module =
      'export class Engine {\n  check() {}\n  compile() {\n    return { resolve: () => undefined };\n  }\n}\n';
    await install(dir, '@acme/expression-coffee', manifest("['@AcmeJavaScript']"), module);
    await dependencies(dir, (all) => {
      all['@acme/expression-coffee'] = '^1.0.0';
    });
    await expect(update(dir)).rejects.toThrow(
      "The shared service AcmeCoffee, which @acme/expression-coffee declares, needs @AcmeJavaScript, which the distribution doesn't have: add the package that declares it, or define it under services",
    );
    expect(await services(dir)).toBe(SERVICES);

    await install(dir, '@acme/expression-coffee', manifest("['@JavaScriptExpressions']"), module);
    expect((await update(dir)).changes).toEqual([
      '+ service AcmeCoffee (@acme/expression-coffee#Engine)',
      '+ expression engine coffee',
    ]);
    expect(parse(await services(dir))).toMatchObject({
      services: { AcmeCoffee: { args: ['@JavaScriptExpressions'] } },
    });
  });

  it('warn about an engine whose indicator is taken, and a component that is a devDependency', async () => {
    const dir = await distribution();
    await install(
      dir,
      '@acme/expression-js',
      'types: {}\nservices:\n  AcmeExpressions:\n    export: Engine\n    scope: [vars]\n    expressions: js\n',
      'export class Engine {\n  check() {}\n  compile() {\n    return { resolve: () => undefined };\n  }\n}\n',
    );
    await install(dir, '@acme/listener-mainframe', MAINFRAME, 'export class MainframeListener {}\n');
    const metadata = await packageJson(dir);
    metadata.dependencies['@acme/expression-js'] = '^1.0.0';
    metadata.devDependencies = { ...metadata.devDependencies, '@acme/listener-mainframe': '^1.0.0' };
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata, null, 2));
    const { changes, warnings } = await update(dir);
    expect(changes).toEqual(['+ service AcmeExpressions (@acme/expression-js#Engine)']);
    expect(warnings).toEqual([
      "@acme/listener-mainframe is a devDependency, so it isn't wired: a distribution's image installs no devDependencies. Make it a dependency to offer its types.",
      'The expression engine js is @JavaScriptExpressions already, so the shared service AcmeExpressions is no engine: give it an indicator of its own in expressions.engines',
    ]);
    expect(parse(await services(dir))).toMatchObject({
      services: { AcmeExpressions: { class: '@acme/expression-js#Engine', scope: ['vars'] } },
    });
  });

  it('warn when @tessere/distro, whose command the bin runs, is a devDependency', async () => {
    const dir = await distribution();
    const metadata = await packageJson(dir);
    const { '@tessere/distro': distro, ...rest } = metadata.dependencies;
    metadata.dependencies = rest;
    metadata.devDependencies = { '@tessere/distro': distro ?? range };
    await writeFile(join(dir, 'package.json'), JSON.stringify(metadata, null, 2));
    expect(await check(dir)).toEqual({
      changes: [],
      ranges: [],
      warnings: [
        "@tessere/distro is a devDependency, but the distribution's command comes from it, and a distribution's image installs no devDependencies. Make it a dependency.",
      ],
    });
  });

  it('make a new engine the default when there is none', async () => {
    const dir = await distribution();
    const source = (await services(dir))
      .replace(/ {2}JavaScriptExpressions:\n(?: {4}.*\n)+/, '')
      .replace(/expressions:\n {2}default: js\n {2}engines:\n {4}js: '@JavaScriptExpressions'\n/, '');
    await writeFile(join(dir, 'services.yaml'), source);
    expect((await update(dir)).changes).toEqual([
      '+ service JavaScriptExpressions (@tessere/expression-javascript#ExpressionEngine)',
      '+ expression engine js',
      '+ default expression engine js',
    ]);
    expect(parse(await services(dir))).toMatchObject({
      expressions: { default: 'js', engines: { js: '@JavaScriptExpressions' } },
    });
  });

  it('set the root and the test root a definition leaves out, if its components provide them', async () => {
    const dir = await distribution();
    const source = (await services(dir)).replace('root: Service\n', '').replace('testRoot: TestSuite\n', '');
    await writeFile(join(dir, 'services.yaml'), source);
    expect((await update(dir)).changes).toEqual(['+ root Service', '+ testRoot TestSuite']);
  });

  it('set the root App for a distribution of command-line apps, which depends on @tessere/app and not @tessere/service', async () => {
    const dir = await distribution();
    await dependencies(dir, (all) => {
      Reflect.deleteProperty(all, '@tessere/service');
      all['@tessere/app'] = range;
    });
    await writeFile(join(dir, 'services.yaml'), (await services(dir)).replace('root: Service\n', ''));
    expect((await update(dir)).changes).toEqual([
      '- component @tessere/service',
      '+ component @tessere/app',
      '+ root App',
    ]);
    expect(parse(await services(dir))).toMatchObject({ root: 'App' });
  });

  it('refuse to leave a definition without what it refers to', async () => {
    const dir = await distribution();
    const refusals: [string, string][] = [
      [
        '@tessere/expression-javascript',
        'The default expression engine, js, is the shared service JavaScriptExpressions',
      ],
      ['@tessere/sink-console', 'The shared service Logger refers to @SystemConsole'],
      ['@tessere/logger', 'A distribution needs a shared service named Logger'],
      ['@tessere/service', "The root type, Service, isn't provided by any package the distribution depends on"],
    ];
    for (const [name, message] of refusals) {
      await dependencies(dir, (all) => {
        Reflect.deleteProperty(all, name);
      });
      await expect(update(dir)).rejects.toThrow(message);
      expect(await services(dir)).toBe(SERVICES);
      await dependencies(dir, (all) => {
        all[name] = range;
      });
    }
  });

  it("refuse dependencies that aren't installed, and a definition that is missing or can't be read", async () => {
    const dir = await distribution();
    await dependencies(dir, (all) => {
      all['@acme/nope'] = '^1.0.0';
    });
    await expect(check(dir)).rejects.toThrow("These dependencies aren't installed: @acme/nope. Run npm install first");

    const missing = await folder();
    await expect(update(missing)).rejects.toThrow(
      `There is no services.yaml in ${missing}: run tessere distro init first`,
    );
    await expect(check(missing, 'acme')).rejects.toThrow(
      `There is no services.yaml in ${missing}: run acme distro init first`,
    );
    const broken = await distribution();
    await writeFile(join(broken, 'services.yaml'), 'components: [');
    await expect(check(broken)).rejects.toThrow("services.yaml can't be read");
  });

  it("refuse, and leave the definition as it was, when what they would make doesn't load", async () => {
    const dir = await distribution();
    await install(dir, '@acme/audit', 'types: {}\nservices:\n  Audit:\n    export: Nope\n', 'export class Audit {}\n');
    await dependencies(dir, (all) => {
      all['@acme/audit'] = '^1.0.0';
    });
    await expect(update(dir)).rejects.toThrow("The service definition doesn't load");
    expect(await services(dir)).toBe(SERVICES);
    expect((await readdir(dir)).filter((name) => name.startsWith('.services-'))).toEqual([]);
  });

  it("fail for a definition that is in step with package.json but doesn't load", async () => {
    const dir = await distribution();
    const source = (await services(dir)).replace('@tessere/logger#Logger', '@tessere/logger#Nope');
    await writeFile(join(dir, 'services.yaml'), source);
    await expect(check(dir)).rejects.toThrow("The service definition doesn't load");
    await expect(update(dir)).rejects.toThrow("The service definition doesn't load");
  });

  it("fail for a definition that mounts a helper named std, which is Tessere's own (CORE-053)", async () => {
    const dir = await distribution();
    const source = await services(dir);
    expect(source).toContain('    util:\n      uuid:\n');
    await writeFile(join(dir, 'services.yaml'), source.replace('    util:\n      uuid:\n', '    util:\n      std:\n'));
    await expect(check(dir)).rejects.toThrow(
      "The service definition doesn't load: Cannot create the shared service 'JavaScriptExpressions': util.std is Tessere's own",
    );
  });

  it('work on the folder they are given, the working folder by default', async () => {
    const dir = await distribution();
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await check()).toEqual({ changes: [], ranges: [], warnings: [] });
      expect(await update()).toEqual({ changes: [], ranges: [], warnings: [] });
    } finally {
      process.chdir(cwd);
    }
    expect(existsSync(join(dirname(dir), 'services.yaml'))).toBe(false);
  });
});
