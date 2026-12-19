import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DistributionExport } from '@tessere/dsl';
import type { Chapter, Manifest } from '@tessere/manifest';
import { readDistribution } from '@tessere/runtime';
import type { Distribution } from '@tessere/runtime';
import { parse } from 'yaml';
import { init } from './Distro';
import { composeSkill } from './Skill';
import type { SkillParts } from './Skill';
import { main } from './TessereCli';

// `tessere export skills`, on distributions that each test composes or writes, of
// packages of its own: what Tessere's own packages say to an agent can change
// without changing what is tested.

const COMMANDS = ['validate', 'run', 'test', 'export'];

// A manifest of types without settings, by name, each of a kind.
function manifestOf(types: Record<string, string>): Manifest {
  return {
    types: Object.fromEntries(
      Object.entries(types).map(([name, kind]) => [name, { kind, id: 'optional', schema: { type: 'object' } }]),
    ),
  };
}

const chapter = (title: string, text = `What to know of ${title}.`): Chapter => ({
  title,
  description: `Open it for ${title}.`,
  text: `# ${title}\n\n${text}\n`,
});

// The frontmatter of a SKILL.md, as data.
function frontmatterOf(text: string): { name: unknown; description: string; metadata: unknown } {
  return parse(text.split('---\n')[1] ?? '') as ReturnType<typeof frontmatterOf>;
}

// The text of SKILL.md from a heading of level 2 to the next one.
function sectionOf(text: string, heading: string): string {
  const [, section] = text.split(`\n## ${heading}\n`);
  if (section === undefined) {
    throw new Error(`There is no section '${heading}'`);
  }
  return (section.split('\n## ')[0] ?? '').trim();
}

describe('composeSkill', () => {
  const exported: DistributionExport = {
    format: 1,
    distribution: { name: '@acme/tessere', version: '1.2.3' },
    dsl: '0.1.0',
    root: 'Service',
    components: [
      { package: '@acme/service', manifest: manifestOf({ Service: 'service', Handler: 'handler' }) },
      { package: '@acme/listener-sms', manifest: manifestOf({ SmsListener: 'listener' }) },
      { package: 'acme-tools', manifest: manifestOf({ ToolConnector: 'connector', ToolStep: 'step' }) },
      { package: '@acme/connector-fax', manifest: manifestOf({ FaxConnector: 'connector', Fax: 'connector' }) },
    ],
    expressions: { default: 'js', engines: { js: { package: '@acme/engine', scan: 'code' } } },
  };
  const parts: SkillParts = {
    distribution: { name: '@acme/tessere', title: 'Acme Tessere', version: '1.2.3', services: '/acme/services.yaml' },
    exported,
    base: '## The language\n\nCheck it with `tessere validate --script src/index.tess`.\n',
    chapters: new Map([
      ['@acme/tessere', chapter("Acme's rules")],
      ['@acme/service', chapter('Services')],
      ['acme-tools', chapter('Tools')],
      ['@acme/engine', chapter('Expressions [js]')],
    ]),
    commands: COMMANDS,
  };
  const skillOf = (changed: Partial<SkillParts> = {}): string =>
    composeSkill({ ...parts, ...changed }, 'acme').get('SKILL.md') ?? '';
  // A distribution of command-line apps, without chapters.
  const apps: Partial<SkillParts> = {
    distribution: { ...parts.distribution, command: 'acme' },
    exported: {
      ...exported,
      root: 'Tool',
      components: [{ package: '@acme/app', manifest: manifestOf({ Tool: 'app', Workflow: 'workflow' }) }],
    },
    chapters: new Map(),
  };

  it('gives SKILL.md and a file for each chapter, each marked with what it was exported from', () => {
    const files = composeSkill(parts, 'acme');
    expect([...files.keys()]).toEqual([
      'SKILL.md',
      'references/acme/tessere.md',
      'references/acme/service.md',
      'references/acme-tools.md',
      'references/acme/engine.md',
    ]);
    const comment =
      "<!-- Exported by tessere export skills from @acme/tessere 1.2.3. Don't edit it: export it again. -->";
    expect(files.get('references/acme-tools.md')).toBe(`${comment}\n\n# Tools\n\nWhat to know of Tools.\n`);
    expect(files.get('SKILL.md')).toContain(`\n---\n\n${comment}\n\n# Acme Tessere\n\n`);
  });

  it("gives the skill the folder's name, and the distribution and its version, as text", () => {
    const distribution = { ...parts.distribution, version: '1.0' };
    const { name, metadata } = frontmatterOf(composeSkill({ ...parts, distribution }, '42').get('SKILL.md') ?? '');
    expect(name).toBe('42');
    expect(metadata).toEqual({ distribution: '@acme/tessere', version: '1.0' });
  });

  it('says in the description which scripts it is for, and only what the distribution has', () => {
    const services = frontmatterOf(skillOf()).description;
    expect(services).toContain('Tessere services');
    expect(services).toContain('whose root block is Service, for the tessere command of Acme Tessere (@acme/tessere)');
    expect(services).toContain(', its listeners (Sms) and connectors (Tool, Fax), or its tests');
    expect(services).not.toMatch(/workflow|agent|model|app/);

    const tools = frontmatterOf(skillOf(apps)).description;
    expect(tools).toContain('command-line apps');
    expect(tools).toContain('whose root block is Tool, for the acme command of');
    expect(tools).toContain('mentions Tessere or acme,');
    expect(tools).toContain('create or edit one, its workflows, or its tests');
    expect(tools).not.toMatch(/service|listener|connector|agent|model/);
  });

  it.each([
    ['Lists [a]', '[Lists \\[a\\]](references/acme-tools.md)'],
    // A heading is Markdown, so what it escapes already stays as it is.
    ['Lists \\[a\\]', '[Lists \\[a\\]](references/acme-tools.md)'],
    // Each would end the link's text early, or keep it from ending.
    ['Lists \\\\[a]', '[Lists \\\\\\[a\\]](references/acme-tools.md)'],
    ['Lists \\', '[Lists \\\\](references/acme-tools.md)'],
  ])('links to the chapter %j by its title', (title, link) => {
    expect(skillOf({ chapters: new Map([['acme-tools', chapter(title)]]) })).toContain(`\n- ${link}: `);
  });

  it('names the package once in the description of a distribution without a title', () => {
    const { title: _, ...untitled } = parts.distribution;
    const { description } = frontmatterOf(skillOf({ distribution: untitled }));
    expect(description).toContain('command of @acme/tessere. Use it');
  });

  it('keeps the description to what the format allows, with fewer names of what there is', () => {
    const types = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [`System${String(index)}Connector`, 'connector']),
    );
    const many = {
      ...exported,
      components: [...exported.components, { package: '@acme/many', manifest: manifestOf(types) }],
    };
    const { description } = frontmatterOf(skillOf({ exported: many }));
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).toMatch(/connectors \(Tool, Fax, System0, .*, others\)/);
    expect(description).toContain('belongs to another distribution.');

    const named = { ...parts.distribution, title: 'Acme '.repeat(300) };
    expect(frontmatterOf(skillOf({ distribution: named })).description).toHaveLength(1024);
  });

  it('says how to run a script, by the kind of its root block', () => {
    expect(skillOf()).toContain('```bash\ntessere run --script src/index.tess --watch\n```');
    expect(skillOf(apps)).toContain('```bash\nacme run --script src/index.tess -- <what the user would type>\n```');
  });

  it('says which chapters to read first, if there are any', () => {
    expect(skillOf()).toContain(
      "read [Acme's rules](references/acme/tessere.md) and [Services](references/acme/service.md).",
    );
    expect(skillOf({ chapters: new Map([['@acme/service', chapter('Services')]]) })).toContain(
      'read [Services](references/acme/service.md).',
    );
    expect(skillOf({ chapters: new Map([['acme-tools', chapter('Tools')]]) })).not.toContain('Before you write');
  });

  it("says where to find the command, and how to export again, by the command's name", () => {
    const skill = skillOf(apps);
    expect(skill).toContain('`./acme`, `node_modules/.bin/acme`, `acme` on the `PATH`');
    expect(skill).toContain('or `acme export components` lists a block');
    expect(skill).toContain("`acme export skills --target <this file's folder>`");
    expect(skill).not.toMatch(/`tessere/);
  });

  it("lists the distribution's own chapter first, then the components' in order, then the engines'", () => {
    expect(sectionOf(skillOf(), 'Chapters').split('\n')).toEqual([
      "- [Acme's rules](references/acme/tessere.md): Open it for Acme's rules.",
      '- [Services](references/acme/service.md): Open it for Services. Blocks: `Service`, `Handler`.',
      '- [Tools](references/acme-tools.md): Open it for Tools. Blocks: `ToolConnector`, `ToolStep`.',
      '- [Expressions \\[js\\]](references/acme/engine.md): Open it for Expressions [js].',
    ]);
  });

  it('lists the blocks that no chapter is about, by kind', () => {
    const section = sectionOf(skillOf(), 'Blocks without a chapter');
    expect(section).toContain('`tessere export components --type <Block>`');
    expect(section.split('\n').slice(2)).toEqual(['- connector: `Fax`, `FaxConnector`', '- listener: `SmsListener`']);
  });

  it('names every block, whether all packages have a chapter, some or none', () => {
    const all = new Map(exported.components.map((each) => [each.package, chapter(each.package)]));
    for (const chapters of [new Map<string, Chapter>(), parts.chapters, all]) {
      const skill = skillOf({ chapters });
      for (const { manifest } of exported.components) {
        for (const name of Object.keys(manifest.types)) {
          expect(skill).toContain(`\`${name}\``);
        }
      }
    }
    expect(skillOf({ chapters: new Map() })).not.toContain('hapter');
    expect(skillOf({ chapters: all })).not.toContain('without a chapter');
  });

  it('lists the blocks of a distribution that is a component package too with its own chapter', () => {
    const own = { package: '@acme/tessere', manifest: manifestOf({ AcmeStep: 'step' }) };
    const skill = skillOf({ exported: { ...exported, components: [...exported.components, own] } });
    const lines = sectionOf(skill, 'Chapters').split('\n');
    expect(lines.filter((line) => line.includes('references/acme/tessere.md'))).toEqual([
      "- [Acme's rules](references/acme/tessere.md): Open it for Acme's rules. Blocks: `AcmeStep`.",
    ]);
  });

  it('lists the expression engines, the default first, and once the helpers that several share', () => {
    const util = {
      slug: { kind: 'function' },
      text: { kind: 'object', members: { trim: { kind: 'function' } } },
      uuid: { kind: 'function', description: 'A random UUID', varies: true },
    } as const;
    const engines = {
      mus: { package: '@acme/mustache', scan: 'text', util: {} },
      js: { package: '@acme/engine', scan: 'code', util },
      own: { package: '', scan: 'code' },
      pour: { package: '@acme/coffee', scan: 'text', util },
    } as const;
    const skill = skillOf({ exported: { ...exported, expressions: { default: 'js', engines } } });
    expect(sectionOf(skill, 'Expressions')).toBe(
      [
        '- `{{ }}`, or `(js){{ }}`: `@acme/engine`, the default',
        '- `(mus){{ }}`: `@acme/mustache`',
        "- `(own){{ }}`: an engine of the distribution's own",
        '- `(pour){{ }}`: `@acme/coffee`',
        '',
        '`js` and `pour` have these helpers:',
        '',
        '- `util.slug()`, `util.text`',
        "- `util.uuid()`: A random UUID. It varies, so a workflow's steps and result can't use it.",
      ].join('\n'),
    );
  });

  it("says Tessere's own helpers, util.std, apart from the distribution's, with what it describes of their members", () => {
    const std = {
      kind: 'object',
      description: "Tessere's own helpers",
      members: {
        url: {
          kind: 'object',
          members: {
            encode: { kind: 'function', description: 'Percent-encodes text' },
            raw: { kind: 'function' },
          },
        },
      },
    } as const;
    const uuid = { kind: 'function', description: 'A random UUID', varies: true } as const;
    const engines = {
      js: { package: '@acme/engine', scan: 'code', util: { std, uuid } },
      mus: { package: '@acme/mustache', scan: 'text', util: { std } },
      pour: { package: '@acme/coffee', scan: 'text', util: { std, uuid } },
    } as const;
    const skill = skillOf({ exported: { ...exported, expressions: { default: 'js', engines } } });
    expect(sectionOf(skill, 'Expressions').split('\n').slice(3)).toEqual([
      '',
      '`js`, `mus` and `pour` have these helpers:',
      '',
      "- `util.std`: Tessere's own helpers.",
      '- `util.std.url.encode()`: Percent-encodes text.',
      '',
      '`js` and `pour` also have these helpers:',
      '',
      "- `util.uuid()`: A random UUID. It varies, so a workflow's steps and result can't use it.",
    ]);
  });

  it("puts the distribution's command for tessere only where it is the command", () => {
    const text = [
      'Run `tessere validate --script a.tess`, then npx tessere test --path .',
      'Or `tessere --version`, `tessere -v` and `tessere export skills`.',
      'The tessere command of @tessere/tessere, ./tessere run, node_modules/.bin/tessere run, tessere-cli run,',
      'my-tessere run, tessere runs, tessere validate-all, tessere - and tessere/run stay.',
    ].join('\n');
    const changed = [
      'Run `acme validate --script a.tess`, then npx acme test --path .',
      'Or `acme --version`, `acme -v` and `acme export skills`.',
      ...text.split('\n').slice(2),
    ].join('\n');
    const acme = {
      ...parts,
      distribution: { ...parts.distribution, command: 'acme' },
      base: `## The language\n\n${text}\n`,
      chapters: new Map([['acme-tools', { ...chapter('Tools', text), description: 'Open it for `tessere run`.' }]]),
    };
    const files = composeSkill(acme, 'acme');
    expect(files.get('SKILL.md')).toContain(`## The language\n\n${changed}\n`);
    expect(files.get('SKILL.md')).toContain('Open it for `acme run`.');
    expect(files.get('references/acme-tools.md')).toContain(`# Tools\n\n${changed}\n`);
    expect(composeSkill({ ...acme, distribution: parts.distribution }, 'acme').get('SKILL.md')).toContain(text);
  });
});

// Distributions on disk, in a folder of this package, as in Distro.test.ts.

const here = fileURLToPath(new URL('..', import.meta.url));
const dirs: string[] = [];
const output = { results: [] as string[], errors: [] as string[] };

beforeEach(() => {
  output.results = [];
  output.errors = [];
  jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    output.results.push(args.map(String).join(' '));
  });
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    output.errors.push(args.map(String).join(' '));
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// Writes files, by their paths relative to a folder.
async function write(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

const chapterFile = (title: string): string =>
  `---\ndescription: Open it for ${title}.\n---\n\n# ${title}\n\nRun \`tessere run\`.\n`;

// Installs a package in a distribution's node_modules: its types, its
// module, for one that is loaded, and its chapter, if it has one.
async function install(
  dir: string,
  name: string,
  { types = {}, module, title }: { types?: Record<string, string>; module?: string; title?: string },
): Promise<void> {
  await write(join(dir, 'node_modules', name), {
    'package.json': JSON.stringify({
      name,
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
      tessere: { manifest: 'manifest.yaml', ...(title === undefined ? {} : { skill: 'skill/chapter.markdown' }) },
    }),
    'manifest.yaml': JSON.stringify(manifestOf(types)),
    'index.js': module ?? "throw new Error('No code of a component is loaded');\n",
    ...(title === undefined ? {} : { 'skill/chapter.markdown': chapterFile(title) }),
  });
}

const ENGINE = `export class Engine {
  scan = 'code';
  check() { return { problems: [], deterministic: true }; }
  compile() { return { resolve: () => undefined }; }
}
`;

// The service definition of a distribution of the components given, with
// the engine of a package.
const servicesOf = (components: readonly (string | object)[], root = 'Service', engine = '@acme/engine'): string =>
  JSON.stringify({
    root,
    components,
    services: { Engine: { class: `${engine}#Engine` } },
    expressions: { default: 'js', engines: { js: '@Engine' } },
  });

// A distribution as tessere distro init sets it up, without an entry point,
// whose services.yaml then names packages of this test: one that gives the
// root block, two of an organization's, one without a chapter, and an engine.
async function distributionIn(metadata: object = {}): Promise<string> {
  await mkdir(join(here, '.tmp'), { recursive: true });
  const dir = await mkdtemp(join(here, '.tmp', 'skill-'));
  dirs.push(dir);
  await write(dir, { 'package.json': JSON.stringify({ name: '@acme/tessere', version: '1.2.3', ...metadata }) });
  await init(dir);
  await install(dir, '@acme/service', { types: { Service: 'service', Handler: 'handler' }, title: 'Services' });
  await install(dir, '@acme/sms', { types: { SmsConnector: 'connector', SmsListener: 'listener' }, title: 'SMS' });
  await install(dir, 'acme-tools', { types: { ToolStep: 'step' }, title: 'Tools' });
  await install(dir, '@acme/plain', { types: { PlainStep: 'step' } });
  await install(dir, '@acme/engine', { module: ENGINE, title: 'Expressions' });
  await install(dir, 'plain-engine', { module: ENGINE });
  await write(dir, { 'services.yaml': servicesOf(['@acme/service', '@acme/sms', 'acme-tools', '@acme/plain']) });
  return dir;
}

// Runs the command of the distribution in a folder.
const skill = (dir: string, target: string, changed: Partial<Distribution> = {}): Promise<number> =>
  main({ ...readDistribution(dir), ...changed }, ['export', 'skills', '--target', target, '--nocolor']);

// Runs something in another working folder.
async function within<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const cwd = process.cwd();
  process.chdir(folder);
  try {
    return await run();
  } finally {
    process.chdir(cwd);
  }
}

// What is below a folder: the text of each file, and null for a folder,
// whose path ends with /, and for a link, which isn't followed.
async function contentsOf(dir: string, folder = ''): Promise<Record<string, string | null>> {
  const contents: Record<string, string | null> = {};
  for (const entry of await readdir(join(dir, folder), { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      contents[`${path}/`] = null;
      Object.assign(contents, await contentsOf(dir, path));
    } else {
      contents[path] = entry.isFile() ? await readFile(join(dir, path), 'utf8') : null;
    }
  }
  return contents;
}

const filesOf = async (dir: string): Promise<string[]> =>
  Object.keys(await contentsOf(dir))
    .filter((path) => !path.endsWith('/'))
    .sort();

describe('tessere export skills', () => {
  it("writes the chapters of a distribution's packages, an organization's and an engine's among them", async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/skills/acme');
    expect(await skill(dir, target)).toBe(0);
    expect(output.errors).toEqual([]);
    expect(await filesOf(target)).toEqual([
      'SKILL.md',
      'references/acme-tools.md',
      'references/acme/engine.md',
      'references/acme/service.md',
      'references/acme/sms.md',
    ]);
    const text = await readFile(join(target, 'SKILL.md'), 'utf8');
    expect(frontmatterOf(text).name).toBe('acme');
    expect(text).toContain('# @acme/tessere\n');
    expect(sectionOf(text, 'Blocks without a chapter')).toContain('- step: `PlainStep`');
    expect(output.results).toEqual([
      [
        `Wrote the skill of @acme/tessere 1.2.3 to ${target}`,
        '  SKILL.md',
        '  references/acme/service.md',
        '  references/acme/sms.md',
        '  references/acme-tools.md',
        '  references/acme/engine.md',
      ].join('\n'),
    ]);
  });

  it("holds the distribution's own chapter, and writes the distribution's command", async () => {
    const dir = await distributionIn({ tessere: { skill: 'agents.markdown' } });
    await write(dir, { 'agents.markdown': chapterFile('Our rules') });
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target, { command: 'acme' })).toBe(0);
    const text = await readFile(join(target, 'references/acme/tessere.md'), 'utf8');
    expect(text).toContain('# Our rules\n\nRun `acme run`.');
    expect(text).toContain('<!-- Exported by acme export skills from @acme/tessere 1.2.3.');
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain(
      'read [Our rules](references/acme/tessere.md) and [Services](references/acme/service.md).',
    );
  });

  it('writes SKILL.md alone for a distribution without chapters, here one of apps', async () => {
    const dir = await distributionIn();
    await install(dir, '@acme/tool', { types: { Tool: 'app' } });
    await write(dir, { 'services.yaml': servicesOf(['@acme/tool'], 'Tool', 'plain-engine') });
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    expect(await filesOf(target)).toEqual(['SKILL.md']);
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('-- <what the user would type>');
  });

  it('writes the skill of a distribution with no package.json beside its services.yaml', async () => {
    const dir = await distributionIn();
    const distribution = readDistribution(dir);
    await rm(join(dir, 'package.json'));
    const target = join(dir, 'out/acme');
    expect(await main(distribution, ['export', 'skills', '--target', target])).toBe(0);
    expect(await filesOf(target)).toContain('references/acme/service.md');
  });

  it('leaves out a block that the distribution excludes, and the chapter of a package without any other', async () => {
    const dir = await distributionIn();
    const components = [
      '@acme/service',
      { package: '@acme/sms', exclude: ['SmsListener'] },
      { package: 'acme-tools', exclude: ['ToolStep'] },
    ];
    await write(dir, { 'services.yaml': servicesOf(components) });
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    expect(await filesOf(target)).not.toContain('references/acme-tools.md');
    const text = await readFile(join(target, 'SKILL.md'), 'utf8');
    expect(text).toContain('Open it for SMS. Blocks: `SmsConnector`.');
    expect(text).not.toMatch(/SmsListener|ToolStep|acme-tools/);
  });

  it('takes the folder it runs in as the target', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'my-skill');
    await mkdir(target);
    expect(await within(target, () => skill(dir, '.'))).toBe(0);
    expect(frontmatterOf(await readFile(join(target, 'SKILL.md'), 'utf8')).name).toBe('my-skill');
  });

  it('loads no .env file, whose folder says nothing of the distribution', async () => {
    const dir = await distributionIn();
    await write(dir, { 'project/.env': 'TESSERE_SKILL_FROM_FILE=from the file\n' });
    expect(await within(join(dir, 'project'), () => skill(dir, 'skills/acme'))).toBe(0);
    expect(process.env.TESSERE_SKILL_FROM_FILE).toBeUndefined();
    expect(await filesOf(join(dir, 'project'))).toContain('skills/acme/SKILL.md');
  });

  it('writes into a target that is a link to a folder', async () => {
    const dir = await distributionIn();
    await mkdir(join(dir, 'kept'));
    await symlink(join(dir, 'kept'), join(dir, 'linked'));
    expect(await skill(dir, join(dir, 'linked'))).toBe(0);
    expect(await filesOf(join(dir, 'kept'))).toContain('references/acme/sms.md');
    expect((await lstat(join(dir, 'linked'))).isSymbolicLink()).toBe(true);
  });

  it('replaces what it exported before, and keeps what the user added', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    const added = {
      'notes.md': 'Mine.\n',
      'references/team.md': '# Mine too\n\n<!-- Exported by tessere export skills from @acme/tessere 1.2.3. -->\n',
      'references/other.md': '<!-- Exported by acme export skills from @acme/other 1.0.0. -->\n',
      'references/acme/notes.txt': '<!-- Exported by tessere export skills from @acme/tessere 1.2.3. -->\n',
    };
    await write(target, added);
    output.results = [];

    // A newer version of the distribution, whose command has another name,
    // and which no longer has two of the components.
    await write(dir, { 'services.yaml': servicesOf(['@acme/service', '@acme/plain']) });
    expect(await skill(dir, target, { version: '2.0.0', command: 'acme' })).toBe(0);
    const contents = await contentsOf(target);
    expect(contents).toMatchObject(added);
    expect(await filesOf(target)).toEqual(
      [...Object.keys(added), 'SKILL.md', 'references/acme/engine.md', 'references/acme/service.md'].sort(),
    );
    expect(contents['references/acme/service.md']).toContain('from @acme/tessere 2.0.0.');
    expect(contents['SKILL.md']).not.toContain('SmsConnector');
    expect(output.results.join('\n')).toContain('\n  removed references/acme/sms.md');
    expect(output.results.join('\n')).toContain('\n  removed references/acme-tools.md');
  });

  it('replaces a skill that the skill command wrote before it was export skills, and keeps what the user added', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    const old = (text: string): string =>
      `<!-- Exported by tessere skill from @acme/tessere 1.2.0. Don't edit it: export it again. -->\n\n${text}`;
    await write(target, {
      'SKILL.md': `---\nname: acme\n---\n\n${old('# Acme\n')}`,
      'references/acme/sms.md': old('# SMS\n'),
      'references/acme/fax.md': old('# Fax\n'),
      'notes.md': 'Mine.\n',
    });
    expect(await skill(dir, target)).toBe(0);
    const contents = await contentsOf(target);
    expect(contents['notes.md']).toBe('Mine.\n');
    expect(contents['references/acme/fax.md']).toBeUndefined();
    for (const file of ['SKILL.md', 'references/acme/sms.md']) {
      expect(contents[file]).toContain('<!-- Exported by tessere export skills from @acme/tessere 1.2.3.');
      expect(contents[file]).not.toContain('tessere skill from');
    }
    expect(output.results.join('\n')).toContain('\n  removed references/acme/fax.md');
  });

  it('removes the folders that this empties, and no others', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    await write(dir, { 'services.yaml': servicesOf(['@acme/plain'], 'PlainStep', 'plain-engine') });
    await mkdir(join(target, 'assets'));
    expect(await skill(dir, target)).toBe(0);
    expect(Object.keys(await contentsOf(target)).sort()).toEqual(['SKILL.md', 'assets/']);
  });

  it('gives the same files when nothing has changed', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    const before = await contentsOf(target);
    expect(await skill(dir, target)).toBe(0);
    expect(await contentsOf(target)).toEqual(before);
    expect(output.results.join('\n')).not.toContain('removed');
  });

  it('follows no link in the target when it looks for files to remove', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    const marked = await readFile(join(target, 'references/acme/sms.md'), 'utf8');
    await write(dir, { 'elsewhere/old.md': marked });
    await symlink(join(dir, 'elsewhere'), join(target, 'references/linked'));
    await symlink(join(dir, 'elsewhere/old.md'), join(target, 'references/old.md'));
    expect(await skill(dir, target)).toBe(0);
    expect(await readFile(join(dir, 'elsewhere/old.md'), 'utf8')).toBe(marked);
    expect(await filesOf(target)).toEqual(expect.arrayContaining(['references/linked', 'references/old.md']));
  });

  // Runs the command, which must fail with the error given and leave all that
  // is below the distribution's folder as it was.
  async function refused(dir: string, target: string, ...said: string[]): Promise<void> {
    const before = await contentsOf(dir);
    output.results = [];
    output.errors = [];
    expect(await skill(dir, target)).toBe(1);
    expect(output.errors).toHaveLength(1);
    for (const text of said) {
      expect(output.errors[0]).toContain(text);
    }
    expect(output.results).toEqual([]);
    expect(await contentsOf(dir)).toEqual(before);
  }

  it("refuses a folder whose name can't be a skill's", async () => {
    const dir = await distributionIn();
    for (const name of ['My Skill', 'Acme', 'a--b', '-a', 'a-', 'a_b', 'a.b', 'a'.repeat(65)]) {
      await refused(
        dir,
        join(dir, name),
        `'${name}' can't be the name of a skill`,
        'such as --target .claude/skills/tessere',
      );
    }
    await mkdir(join(dir, 'My Skill'));
    await within(join(dir, 'My Skill'), () => refused(dir, '.', "'My Skill' can't be the name of a skill"));
    expect(await skill(dir, join(dir, 'a'.repeat(64)))).toBe(0);
  });

  it('refuses a SKILL.md that it did not export', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    const quoted =
      '---\nname: acme\n---\n\n# Acme\n\n<!-- Exported by tessere export skills from @acme/tessere 1.2.3. -->\n';
    for (const text of ['', quoted]) {
      await write(target, { 'SKILL.md': text });
      await refused(
        dir,
        target,
        `${join(target, 'SKILL.md')} wasn't exported by tessere export skills`,
        'another --target',
      );
    }
  });

  it('refuses the skill of another distribution', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target, { name: '@acme/tessere-cli', command: 'acme-cli' })).toBe(0);
    await refused(
      dir,
      target,
      `${join(target, 'SKILL.md')} is of the skill of another distribution, @acme/tessere-cli, not of @acme/tessere`,
    );
  });

  it("refuses any other file in the way that isn't its own", async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    await write(target, { 'references/acme/sms.md': 'Mine.\n' });
    await refused(dir, target, `${join(target, 'references/acme/sms.md')} wasn't exported by tessere export skills`);

    await rm(target, { recursive: true });
    await write(target, { 'references/acme': 'Mine.\n' });
    await refused(dir, target, `${join(target, 'references/acme')} is in the way of a folder`);

    await rm(target, { recursive: true });
    await mkdir(join(target, 'SKILL.md'), { recursive: true });
    await refused(dir, target, `${join(target, 'SKILL.md')} wasn't exported by tessere export skills`);

    await write(dir, { file: 'Mine.\n' });
    await refused(dir, join(dir, 'file'), `${join(dir, 'file')} is a file, not a folder`);
    await refused(dir, join(dir, 'file/acme'), 'ENOTDIR');
  });

  it('writes nothing through a link in the target', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    await mkdir(target, { recursive: true });
    await mkdir(join(dir, 'elsewhere'));
    await symlink(join(dir, 'elsewhere'), join(target, 'references'));
    await refused(dir, target, `${join(target, 'references')} is in the way of a folder`);

    await rm(join(target, 'references'));
    expect(await skill(dir, join(dir, 'other'))).toBe(0);
    await symlink(join(dir, 'other/SKILL.md'), join(target, 'SKILL.md'));
    await refused(dir, target, `${join(target, 'SKILL.md')} wasn't exported by tessere export skills`);
  });

  it('refuses a chapter that is missing, or that is not written as one, naming its package', async () => {
    const dir = await distributionIn();
    const target = join(dir, 'out/acme');
    expect(await skill(dir, target)).toBe(0);
    const path = join(dir, 'node_modules/@acme/sms/skill/chapter.markdown');
    await writeFile(path, '# SMS\n');
    await refused(dir, target, "The chapter of '@acme/sms', skill/chapter.markdown, can't be used", 'frontmatter');
    await rm(path);
    await refused(dir, target, "Cannot read the chapter of '@acme/sms', skill/chapter.markdown", 'ENOENT');

    const metadata = { name: '@acme/tessere', version: '1.2.3', tessere: { skill: 'none.markdown' } };
    await write(dir, { 'package.json': JSON.stringify(metadata) });
    await refused(dir, target, "Cannot read the chapter of '@acme/tessere', none.markdown");
  });

  it('fails with the reason when its distribution cannot be loaded', async () => {
    const dir = await distributionIn();
    await write(dir, { 'services.yaml': servicesOf(['@acme/missing']) });
    await refused(dir, join(dir, 'out/acme'), '@acme/missing');
  });
});
