import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';

// Which distribution checks the scripts of a directory: the `tessere`
// command or the image that its settings name, or else the project's own
// `tessere`, then the one on the PATH, then the Standard Distribution built
// into the extension. Nothing here uses VS Code, so that it can be tested
// with stand-ins for what it probes.

/** Where a distribution's export comes from. */
export type Source =
  | {
      readonly kind: 'command';
      /** The `tessere` command, as an absolute path. */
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
};

export type LookupOptions = {
  /** The directory whose scripts are checked, as an absolute path, such as a script's project root. */
  readonly directory: string;
  /** The workspace folder that holds it, as an absolute path. Undefined for a file outside every folder. */
  readonly folder?: string | undefined;
  /** `tessere.path`: the `tessere` command, as a path absolute or relative to the folder. */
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

// The names that the `tessere` command can have on a platform: on Windows,
// with each extension of PATHEXT, as npm installs a command as tessere.cmd.
function commandNames(platform: NodeJS.Platform, env: LookupOptions['env']): string[] {
  if (platform !== 'win32') {
    return ['tessere'];
  }
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((extension) => extension !== '');
  return extensions.map((extension) => `tessere${extension.toLowerCase()}`);
}

// The directories whose `tessere` is the project's own: from the directory up
// to the workspace folder, nearest first. None for a workspace that isn't
// trusted, or a directory outside the folder.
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

/**
 * Every `tessere` command that the search finds for a directory, in the
 * order it takes them: the project's, nearest first, with `./tessere` before
 * `node_modules/.bin/tessere` in each directory, then those on the PATH.
 */
export async function findCommands(options: LookupOptions): Promise<Source[]> {
  const names = commandNames(options.platform, options.env);
  const found: Source[] = [];
  const add = async (candidates: string[], origin: 'project' | 'path') => {
    for (const command of candidates) {
      if (!found.some((source) => source.kind === 'command' && source.command === command)) {
        if (await options.probe.isExecutable(command)) {
          found.push({ kind: 'command', command, origin });
        }
      }
    }
  };
  for (const dir of projectDirectories(options)) {
    await add(
      [...names.map((name) => join(dir, name)), ...names.map((name) => join(dir, 'node_modules', '.bin', name))],
      'project',
    );
  }
  const base = options.folder ?? options.directory;
  for (const dir of pathDirectories(options)) {
    await add(
      names.map((name) => resolve(base, dir, name)),
      'path',
    );
  }
  return found;
}

/**
 * The distribution that checks the scripts of a directory: the command that
 * `tessere.path` names, or else the image that `tessere.image` names, or else
 * the first `tessere` the search finds, or else the Standard Distribution
 * built into the extension.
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
  const [first] = await findCommands(options);
  return first ?? { kind: 'builtin' };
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
