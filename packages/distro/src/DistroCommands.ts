import { ParameterType } from '@tessere/cli';
import type { CommandGroup, ICommand, Option, Parameters } from '@tessere/cli';
import type Console from '@tessere/console';
import { check, init, update } from './Distro';
import type { InitResult, UpdateResult } from './Distro';

// The `distro` commands of the `tessere` command (CLI-015): those of a
// distribution's maintainer, which set a distribution up and keep its
// services.yaml in step with its package.json (DIST-008 to DIST-010). Every
// distribution's command has them. They act on the folder --dir names, not on
// the distribution whose command runs them, which they never load.

const dir: Option = {
  name: 'dir',
  description:
    "The distribution's folder, which holds its package.json and services.yaml. Defaults to the working folder",
  type: ParameterType.VALUE,
  directives: ['-d', '--dir'],
  example: '--dir .',
  default: null,
};

/** The `distro` group of the `tessere` command, and its commands. */
export const DISTRO_GROUP: CommandGroup = {
  name: 'distro',
  description:
    "Sets up a distribution and keeps its services.yaml in step with its package.json: the commands of a distribution's maintainer",
  commands: [
    {
      name: 'init',
      description:
        'Sets up a distribution in a package: the bare minimum of dependencies, a bin named tessere, or the one that the package names, services.yaml and a Dockerfile, keeping what is there',
      options: [dir],
    },
    {
      name: 'update',
      description:
        "Brings services.yaml in step with package.json's dependencies: its components, and the shared services its packages declare; and widens the ranges of Tessere packages that admit only one minor of major 0",
      options: [dir],
    },
    {
      name: 'check',
      description:
        "Fails if services.yaml isn't in step with package.json, or doesn't load, or a range of a Tessere package admits only one minor of major 0",
      options: [dir],
    },
  ],
};

// A command of the group, which resolves to its exit code.
interface IDistroCommand extends ICommand {
  run(parameters: Parameters): Promise<number>;
}

// The folder --dir names, or else the working folder.
function folderOf(parameters: Parameters): string {
  return typeof parameters.dir === 'string' ? parameters.dir : '.';
}

// What a distribution's maintainer does after init, with the new
// distribution's own command, which runs the distro commands from then on.
function nextSteps({ command, bin }: InitResult): string[] {
  const steps = [
    ['npm install', 'Installs the packages it depends on'],
    [`node ${bin} distro check`, 'Checks that services.yaml loads'],
    [`node ${bin} --version`, `Runs the distribution's ${command} command`],
  ] as const;
  const width = Math.max(...steps.map(([step]) => step.length));
  return [
    '',
    'Next:',
    ...steps.map(([step, what]) => `  ${step.padEnd(width)}   ${what}`),
    '',
    `To offer a component, install it with npm install <package>, then run node ${bin} distro update.`,
  ];
}

// Writes the warnings of update or check to stderr.
function warn(output: Console, { warnings }: UpdateResult): void {
  for (const warning of warnings) {
    output.writeLog(`<warning>Warning</warning> ${warning}`);
  }
}

// `tessere distro init` (DIST-008): sets up a distribution in the folder, and
// says what it wrote, changed and kept, and what comes next.
export class InitCommand implements IDistroCommand {
  constructor(private readonly output: Console) {}

  async run(parameters: Parameters): Promise<number> {
    const result = await init(folderOf(parameters));
    for (const path of result.written) {
      this.output.write(`Wrote ${path}`);
    }
    if (result.typeChanged) {
      this.output.write(`Changed "type" in package.json from commonjs to module, since ${result.bin} is an ES module`);
    }
    for (const path of result.kept) {
      this.output.writeLog(`Kept ${path}, which was there already`);
    }
    for (const line of nextSteps(result)) {
      this.output.write(line);
    }
    return 0;
  }
}

// `tessere distro update` (DIST-009): brings the folder's services.yaml in
// step with its package.json, and says what changed, or that nothing had to.
export class UpdateCommand implements IDistroCommand {
  /** @param command The name of the command that runs it, such as `tessere`. */
  constructor(
    private readonly output: Console,
    private readonly command: string,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const result = await update(folderOf(parameters), this.command);
    warn(this.output, result);
    if (result.changes.length === 0) {
      this.output.write('services.yaml is up to date');
    } else {
      this.output.write('Updated services.yaml:');
      for (const change of result.changes) {
        this.output.write(`  ${change}`);
      }
    }
    if (result.ranges.length > 0) {
      this.output.write('Widened the ranges of package.json to every later release of major 0:');
      for (const range of result.ranges) {
        this.output.write(`  ${range}`);
      }
      this.output.write('Run npm install to bring package-lock.json in step.');
    }
    return 0;
  }
}

// `tessere distro check` (DIST-010): fails, listing what update would change,
// if the folder's services.yaml isn't in step with its package.json, naming
// update by the command that runs it.
export class CheckCommand implements IDistroCommand {
  /** @param command The name of the command that runs it, such as `tessere`. */
  constructor(
    private readonly output: Console,
    private readonly command: string,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const result = await check(folderOf(parameters), this.command);
    warn(this.output, result);
    if (result.changes.length === 0 && result.ranges.length === 0) {
      this.output.write('services.yaml is up to date');
      return 0;
    }
    if (result.changes.length > 0) {
      this.output.writeError(
        `services.yaml is not in step with package.json. ${this.command} distro update would make these changes:`,
      );
      for (const change of result.changes) {
        this.output.writeError(`  ${change}`);
      }
    }
    if (result.ranges.length > 0) {
      this.output.writeError(
        `These ranges of package.json admit only one minor of major 0, as npm install writes them. ${this.command} distro update would widen them:`,
      );
      for (const range of result.ranges) {
        this.output.writeError(`  ${range}`);
      }
    }
    return 1;
  }
}
