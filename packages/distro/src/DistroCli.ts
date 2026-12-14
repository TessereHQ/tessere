import { Interpreter, ParameterType } from '@tessere/cli';
import type { Option, Program } from '@tessere/cli';
import Console from '@tessere/console';
import { check, init, ownVersion, update } from './Distro';
import type { InitResult } from './Distro';

// The `tessere-distro` command: the tool of a distribution's maintainer,
// apart from the distribution's own `tessere` command, which its users run.

const dir: Option = {
  name: 'dir',
  description:
    "The distribution's folder, which holds its package.json and services.yaml. Defaults to the working folder",
  type: ParameterType.VALUE,
  directives: ['-d', '--dir'],
  example: '--dir .',
  default: null,
};

function programOf(version: string): Program {
  return {
    title: '@tessere/distro',
    version,
    name: 'tessere-distro',
    options: [
      {
        name: 'quiet',
        description: 'Only show errors',
        type: ParameterType.SWITCH,
        directives: ['-q', '--quiet'],
        example: '--quiet',
        default: false,
      },
      {
        name: 'nocolor',
        description: 'Do not use colors',
        type: ParameterType.SWITCH,
        directives: ['-c', '--nocolor'],
        example: '--nocolor',
        default: false,
      },
      {
        name: 'version',
        description: 'Show the version of this tool',
        type: ParameterType.SWITCH,
        directives: ['-v', '--version'],
        example: '--version',
        default: false,
      },
      dir,
      {
        name: 'help',
        description: 'Show this help',
        type: ParameterType.SWITCH,
        directives: ['-h', '--help'],
        example: '--help',
        default: false,
      },
    ],
    commands: [
      {
        name: 'init',
        description:
          'Sets up a distribution in a package: the bare minimum of dependencies, a bin named tessere, or the one that the package names, services.yaml and a Dockerfile, keeping what is there',
      },
      {
        name: 'update',
        description:
          "Brings services.yaml in step with package.json's dependencies: its components, and the shared services its packages declare; and widens the ranges of Tessere packages that admit only one minor of major 0",
      },
      {
        name: 'check',
        description:
          "Fails if services.yaml isn't in step with package.json, or doesn't load, or a range of a Tessere package admits only one minor of major 0",
      },
    ],
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// What a distribution's maintainer does after init.
function nextSteps({ command, bin }: InitResult): string[] {
  const steps = [
    ['npm install', 'Installs the packages it depends on'],
    ['npx tessere-distro check', 'Checks that services.yaml loads'],
    [`node ${bin} --version`, `Runs the distribution's ${command} command`],
  ] as const;
  const width = Math.max(...steps.map(([step]) => step.length));
  return [
    '',
    'Next:',
    ...steps.map(([step, what]) => `  ${step.padEnd(width)}   ${what}`),
    '',
    'To offer a component, install it with npm install <package>, then run npx tessere-distro update.',
  ];
}

/**
 * Runs the `tessere-distro` command with the arguments that follow its name,
 * those of the process if none are given, and resolves with its exit code.
 * Results go to stdout, and warnings and errors to stderr (CLI-008).
 */
export async function main(args: readonly string[] = process.argv.slice(2)): Promise<number> {
  const version = ownVersion();
  const interpreter = new Interpreter(programOf(version), [...args]);
  const options = interpreter.getGlobalOptions();
  const output = new Console(options?.quiet === true, options?.nocolor !== true);
  interpreter.setConsole(output);

  if (options?.version === true) {
    output.write(`@tessere/distro ${version}`);
    return 0;
  }
  if (!interpreter.init()) {
    return 0;
  }
  const command = interpreter.getCommand();
  if (options?.help === true) {
    interpreter.displayHelp();
    return 0;
  }
  if (command === null) {
    interpreter.displayHelp(args[0]);
    return 1;
  }
  const parameters = interpreter.getParameters(command);
  if (options === null || parameters === null) {
    interpreter.displayCommandHelp(command);
    return 1;
  }
  const folder = typeof options.dir === 'string' ? options.dir : '.';

  try {
    if (command.name === 'init') {
      const result = await init(folder);
      for (const path of result.written) {
        output.write(`Wrote ${path}`);
      }
      if (result.typeChanged) {
        output.write(`Changed "type" in package.json from commonjs to module, since ${result.bin} is an ES module`);
      }
      for (const path of result.kept) {
        output.writeLog(`Kept ${path}, which was there already`);
      }
      for (const line of nextSteps(result)) {
        output.write(line);
      }
      return 0;
    }
    const result = command.name === 'update' ? await update(folder) : await check(folder);
    for (const warning of result.warnings) {
      output.writeLog(`<warning>Warning</warning> ${warning}`);
    }
    if (command.name === 'update') {
      if (result.changes.length === 0) {
        output.write('services.yaml is up to date');
      } else {
        output.write('Updated services.yaml:');
        for (const change of result.changes) {
          output.write(`  ${change}`);
        }
      }
      if (result.ranges.length > 0) {
        output.write('Widened the ranges of package.json to every later release of major 0:');
        for (const range of result.ranges) {
          output.write(`  ${range}`);
        }
        output.write('Run npm install to bring package-lock.json in step.');
      }
      return 0;
    }
    if (result.changes.length === 0 && result.ranges.length === 0) {
      output.write('services.yaml is up to date');
      return 0;
    }
    if (result.changes.length > 0) {
      output.writeError(
        'services.yaml is not in step with package.json. tessere-distro update would make these changes:',
      );
      for (const change of result.changes) {
        output.writeError(`  ${change}`);
      }
    }
    if (result.ranges.length > 0) {
      output.writeError(
        'These ranges of package.json admit only one minor of major 0, as npm install writes them. tessere-distro update would widen them:',
      );
      for (const range of result.ranges) {
        output.writeError(`  ${range}`);
      }
    }
    return 1;
  } catch (error) {
    output.writeError(messageOf(error));
    return 1;
  }
}
