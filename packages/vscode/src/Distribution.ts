import { access, constants, readFile, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';

// Which distribution checks the scripts of a directory: the command or the
// image that its settings name, or else the project's own, its `tessere` or
// a distribution that its package.json depends on, then the `tessere` on the
// PATH, then the Standard Distribution built into the extension. Nothing
// here uses VS Code, so that it can be tested with stand-ins for what it
// probes.

/** Where a distribution's export comes from. */
export type Source =
  | {
      readonly kind: 'command';
      /** The distribution's command, such as `tessere`, as an absolute path. */
      readonly command: string;
      /** How it was found: named by `tessere.path`, in the project, or on the PATH. */
      readonly origin: 'setting' | 'project' | 'path';
    }
  | { readonly kind: 'image'; readonly image: string }
  | { readonly kind: 'builtin' };

/** What the lookup asks of the file system. */
export type Probe = {
  /** Whether a file exists and can be run: on Windows, whether it is a file. */
  isExecutable(file: string): Promise<boolean>;
  /** Whether a file exists. */
  isFile(file: string): Promise<boolean>;
  /** The text of a file, or undefined for one that can't be read. */
  readText(file: string): Promise<string | undefined>;
};

/** The file system itself. */
export const disk: Probe = {
  async isExecutable(file) {
    if (!(await disk.isFile(file))) {
      return false;
    }
    return (
      process.platform === 'win32' ||
      access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    );
  },
  isFile(file) {
    return stat(file).then(
      (info) => info.isFile(),
      () => false,
    );
  },
  async readText(file) {
    // Only a regular file is read, since reading a pipe may never end.
    return (await disk.isFile(file)) ? readFile(file, 'utf8').catch(() => undefined) : undefined;
  },
};

export type LookupOptions = {
  /** The directory whose scripts are checked, as an absolute path, such as a script's project root. */
  readonly directory: string;
  /** The workspace folder that holds it, as an absolute path. Undefined for a file outside every folder. */
  readonly folder?: string | undefined;
  /** `tessere.path`: a distribution's command, as a path absolute or relative to the folder. */
  readonly path?: string | undefined;
  /** `tessere.image`: a distribution's Docker image. */
  readonly image?: string | undefined;
  /** Whether the workspace is trusted. If it isn't, nothing that the workspace provides is run. */
  readonly trusted: boolean;
  readonly platform: NodeJS.Platform;
  /** The environment, for `PATH`, and on Windows `PATHEXT`. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly probe: Probe;
};

/** Whether a path is a folder, or is inside it. */
export function isInside(path: string, folder: string): boolean {
  const between = relative(folder, path);
  return between === '' || (!between.startsWith('..') && !isAbsolute(between));
}

// The files that a command can be on a platform: on Windows, its name with
// each extension of PATHEXT, as npm installs tessere as tessere.cmd.
function commandFiles(command: string, { platform, env }: LookupOptions): string[] {
  if (platform !== 'win32') {
    return [command];
  }
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((extension) => extension !== '');
  return extensions.map((extension) => `${command}${extension.toLowerCase()}`);
}

// The directories whose distribution is the project's own: from the
// directory up to the workspace folder, nearest first. None for a workspace
// that isn't trusted, or a directory outside the folder.
function projectDirectories({ directory, folder, trusted }: LookupOptions): string[] {
  if (!trusted || folder === undefined || !isInside(directory, folder)) {
    return [];
  }
  const directories: string[] = [];
  const top = resolve(folder);
  for (let current = resolve(directory); ; current = dirname(current)) {
    directories.push(current);
    if (current === top || dirname(current) === current) {
      return directories;
    }
  }
}

// The directories of the PATH, in order. A workspace that isn't trusted
// doesn't use an entry that is relative, or inside its folder, since the
// workspace could provide the command there.
function pathDirectories({ env, folder, trusted }: LookupOptions): string[] {
  const entries = (env.PATH ?? env.Path ?? '').split(delimiter).filter((entry) => entry !== '');
  return entries.filter(
    (entry) => trusted || (isAbsolute(entry) && (folder === undefined || !isInside(resolve(entry), folder))),
  );
}

// The name of a package, and that of a command, as a package.json gives
// them. It may come from anywhere, so a name that could lead a path out of
// its folder, such as ../../x, or that a shell would read, is neither.
const PACKAGE_NAME = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/;
const COMMAND_NAME = /^\w[\w.-]*$/;

// The entries of a package.json that name what npm installs with a project.
const DEPENDENCIES = ['dependencies', 'devDependencies', 'optionalDependencies'];

// The entries of a JSON object, and none for anything else.
function entriesOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// What a package.json says: nothing, for one that can't be read.
async function readPackage(directory: string, probe: Probe): Promise<unknown> {
  try {
    return JSON.parse((await probe.readText(join(directory, 'package.json'))) ?? '');
  } catch {
    return undefined;
  }
}

/**
 * The command of a distribution's package, from its `package.json`, by the
 * rule of DIST-014: the name of its one bin, or its own name without its
 * scope, for a bin given as a path alone, or else `tessere`. Undefined for
 * a package that isn't a distribution, which doesn't depend on
 * `@tessere/distro`, that installs no such command, or whose command's name
 * isn't a plain file name.
 */
export function commandOfDistribution(metadata: unknown): string | undefined {
  const { name, bin, dependencies } = entriesOf(metadata);
  if (!Object.hasOwn(entriesOf(dependencies), '@tessere/distro')) {
    return undefined;
  }
  const bins =
    typeof bin === 'string'
      ? [typeof name === 'string' ? name.replace(/^@[^/]+\//, '') : '']
      : Object.keys(entriesOf(bin));
  const command = bins.length === 1 ? bins[0] : bins.find((each) => each === 'tessere');
  return command !== undefined && COMMAND_NAME.test(command) ? command : undefined;
}

// The commands of the distributions that the package.json of a directory
// depends on, those named tessere first: each in the node_modules/.bin
// beside its package, which npm installs in the directory, or in one above
// it, for a workspace. `directories` are the directory and those above it.
// A distribution is a package with a services.yaml, which is looked for
// first, so that no other package's package.json is read.
async function dependencyCommands(directories: readonly string[], options: LookupOptions): Promise<string[]> {
  const { probe } = options;
  const [directory] = directories;
  const project = directory === undefined ? {} : entriesOf(await readPackage(directory, probe));
  const names = new Set(DEPENDENCIES.flatMap((field) => Object.keys(entriesOf(project[field]))));
  const found = await Promise.all(
    [...names]
      .filter((name) => PACKAGE_NAME.test(name))
      .map(async (name) => {
        for (const above of directories) {
          const modules = join(above, 'node_modules');
          if (await probe.isFile(join(modules, name, 'services.yaml'))) {
            const command = commandOfDistribution(await readPackage(join(modules, name), probe));
            return command === undefined ? [] : [{ command, bin: join(modules, '.bin') }];
          }
        }
        return [];
      }),
  );
  const commands = found.flat();
  return [
    ...commands.filter(({ command }) => command === 'tessere'),
    ...commands.filter(({ command }) => command !== 'tessere'),
  ].flatMap(({ command, bin }) => commandFiles(command, options).map((file) => join(bin, file)));
}

// The commands that the search finds for a directory, each once, in the
// order it takes them. It looks no further than it is read.
async function* search(options: LookupOptions): AsyncGenerator<Source> {
  const seen = new Set<string>();
  async function* those(commands: readonly string[], origin: 'project' | 'path'): AsyncGenerator<Source> {
    for (const command of commands) {
      if (!seen.has(command)) {
        seen.add(command);
        if (await options.probe.isExecutable(command)) {
          yield { kind: 'command', command, origin };
        }
      }
    }
  }

  const files = commandFiles('tessere', options);
  const directories = projectDirectories(options);
  for (const [index, dir] of directories.entries()) {
    yield* those(
      [...files.map((file) => join(dir, file)), ...files.map((file) => join(dir, 'node_modules', '.bin', file))],
      'project',
    );
    yield* those(await dependencyCommands(directories.slice(index), options), 'project');
  }
  // Nothing on the PATH says what a command is, so only tessere is looked
  // for there.
  const base = options.folder ?? options.directory;
  for (const dir of pathDirectories(options)) {
    yield* those(
      files.map((file) => resolve(base, dir, file)),
      'path',
    );
  }
}

/**
 * Every distribution's command that the search finds for a directory, in
 * the order it takes them: the project's, nearest first, and in each
 * directory `./tessere`, then `node_modules/.bin/tessere`, then the commands
 * of the distributions that its `package.json` depends on, whatever their
 * names; then each `tessere` on the PATH.
 */
export async function findCommands(options: LookupOptions): Promise<Source[]> {
  const found: Source[] = [];
  for await (const source of search(options)) {
    found.push(source);
  }
  return found;
}

/**
 * The distribution that checks the scripts of a directory: the command that
 * `tessere.path` names, or else the image that `tessere.image` names, or else
 * the first command that `findCommands` gives, after which nothing more is
 * looked for, or else the Standard Distribution built into the extension.
 */
export async function findSource(options: LookupOptions): Promise<Source> {
  const path = options.path?.trim() ?? '';
  if (path !== '') {
    return { kind: 'command', command: resolve(options.folder ?? options.directory, path), origin: 'setting' };
  }
  const image = options.image?.trim() ?? '';
  if (image !== '') {
    return { kind: 'image', image };
  }
  for await (const first of search(options)) {
    return first;
  }
  return { kind: 'builtin' };
}

/**
 * The name of a source's command, such as `tessere-cli`, as the extension
 * writes it in what it tells the author: `tessere` for an image, whose
 * command it doesn't know, and for the distribution built in.
 */
export function commandName(source: Source): string {
  return source.kind === 'command' ? basename(source.command).replace(/\.(?:com|exe|bat|cmd)$/i, '') : 'tessere';
}

/** How the extension names a source to the author, with a command relative to the folder. */
export function describeSource(source: Source, folder?: string): string {
  switch (source.kind) {
    case 'command': {
      if (folder !== undefined && isInside(source.command, folder)) {
        const path = relative(folder, source.command).split('\\').join('/');
        return path.startsWith('.') ? path : `./${path}`;
      }
      return source.command;
    }
    case 'image':
      return source.image;
    case 'builtin':
      return 'built in';
  }
}

/**
 * The image that a service's Dockerfile builds `FROM`: that of the stage
 * that copies a script to `/app/script`, a distribution image's script
 * location (RT-002, RT-003). Undefined for any other Dockerfile.
 */
export function serviceImageOf(dockerfile: string): string | undefined {
  let image: string | undefined;
  for (const line of dockerfile.split(/\r\n|\n|\r/)) {
    const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i.exec(line);
    if (from?.[1] !== undefined) {
      image = from[1];
      continue;
    }
    if (/^\s*(?:COPY|ADD)\b.*\s\/app\/script\/?\s*$/i.test(line) && image !== undefined) {
      return image;
    }
  }
  return undefined;
}
