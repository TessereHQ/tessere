#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Interpreter, ParameterType } from '@tessere/cli';
import type { Argument, ICommand, Option, Parameters, Program } from '@tessere/cli';
import Console from '@tessere/console';
import type { Diagnostic } from '@tessere/dsl';
import { Runtime } from './Runtime';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

// The Standard Distribution's service definition (DIST-007), which ships with
// this package. It lists the component packages a script can use and the
// shared services, such as the logger.
const STANDARD_SERVICES = fileURLToPath(new URL('../services.yaml', import.meta.url));

const script: Argument = {
  name: 'script',
  description: 'The .tess file to use',
  type: ParameterType.VALUE,
  directives: ['-s', '--script'],
  example: '--script ./index.tess',
};

const target: Argument = {
  name: 'target',
  description: 'The file to write the bundle to, or a directory to write it in, named after the script',
  type: ParameterType.VALUE,
  directives: ['-t', '--target'],
  example: '--target ./dist',
};

const root: Option = {
  name: 'root',
  description:
    "The project root, which the script's imports and files may not leave. Defaults to the script's directory",
  type: ParameterType.VALUE,
  directives: ['-r', '--root'],
  example: '--root .',
  default: null,
};

const program: Program = {
  title: 'Tessere',
  version,
  name: 'tessere',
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
  ],
  commands: [
    {
      name: 'validate',
      description: 'Checks a script and reports its problems',
      arguments: [script],
      options: [root],
    },
    {
      name: 'run',
      description: 'Starts the service a script describes',
      arguments: [script],
      options: [root],
    },
    {
      name: 'bundle',
      description: 'Checks a script and writes it as one file, with its imports and files included',
      arguments: [script, target],
      options: [root],
    },
  ],
};

// A command of the `tessere` command, which resolves to its exit code.
interface IRuntimeCommand extends ICommand {
  run(parameters: Parameters): Promise<number>;
}

// The signals that stop `tessere run`: Ctrl+C, and what a container or
// service manager sends.
type StopSignal = 'SIGINT' | 'SIGTERM';

// Resolves with the first of the signals the process receives, and keeps the
// process alive until then. Listening for a signal doesn't, so without the
// timer a service whose listeners hold nothing open, such as a schedule
// listener whose schedules are all turned off, would end at once.
function waitForSignal(signals: readonly StopSignal[] = ['SIGINT', 'SIGTERM']): Promise<StopSignal> {
  return new Promise((resolve) => {
    const alive = setInterval(() => undefined, 2 ** 31 - 1);
    const handler = (signal: StopSignal) => {
      clearInterval(alive);
      for (const each of signals) {
        process.off(each, handler);
      }
      resolve(signal);
    };
    for (const signal of signals) {
      process.on(signal, handler);
    }
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function report(output: Console, diagnostics: readonly Diagnostic[]): void {
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === 'error') {
      output.writeError(String(diagnostic));
    } else {
      output.writeLog(String(diagnostic));
    }
  }
}

// The project root given with --root, if any.
function rootOption(parameters: Parameters): { root?: string } {
  return typeof parameters.root === 'string' ? { root: parameters.root } : {};
}

// `tessere validate` (CLI-001): exits non-zero if the script has errors.
class ValidateCommand implements IRuntimeCommand {
  constructor(private readonly output: Console) {}

  async run(parameters: Parameters): Promise<number> {
    const runtime = await Runtime.create(STANDARD_SERVICES);
    const { diagnostics } = await runtime.validate(String(parameters.script), rootOption(parameters));
    await runtime.close();
    report(this.output, diagnostics);
    const errors = diagnostics.filter(({ severity }) => severity === 'error');
    if (errors.length > 0) {
      return 1;
    }
    this.output.write(`${String(parameters.script)} is valid`);
    return 0;
  }
}

// `tessere bundle` (CLI-011): writes the script as one file, unless it has
// errors.
class BundleCommand implements IRuntimeCommand {
  constructor(private readonly output: Console) {}

  async run(parameters: Parameters): Promise<number> {
    const runtime = await Runtime.create(STANDARD_SERVICES);
    let file: string | null;
    try {
      const result = await runtime.bundle(String(parameters.script), {
        ...rootOption(parameters),
        target: String(parameters.target),
      });
      report(this.output, result.diagnostics);
      file = result.file;
    } finally {
      await runtime.close();
    }
    if (file === null) {
      return 1;
    }
    this.output.write(`Bundled ${String(parameters.script)} into ${file}`);
    return 0;
  }
}

// `tessere run` (CLI-002): runs the service until SIGINT or SIGTERM.
class RunCommand implements IRuntimeCommand {
  constructor(private readonly output: Console) {}

  async run(parameters: Parameters): Promise<number> {
    const runtime = await Runtime.create(STANDARD_SERVICES);
    const { diagnostics, project } = await runtime.start(String(parameters.script), rootOption(parameters));
    report(this.output, diagnostics);
    if (project === null) {
      await runtime.close();
      return 1;
    }
    const signal = await waitForSignal();
    this.output.writeLog(`Received ${signal}, stopping`);
    await runtime.close();
    return 0;
  }
}

async function main(): Promise<number> {
  const interpreter = new Interpreter(program);
  if (!interpreter.init()) {
    return 0;
  }

  const command = interpreter.getCommand();
  if (command === null) {
    interpreter.displayHelp(process.argv[2]);
    return 1;
  }
  const options = interpreter.getGlobalOptions();
  const parameters = interpreter.getParameters(command);
  if (options === null || parameters === null) {
    interpreter.displayCommandHelp(command);
    return 1;
  }

  const output = new Console(options.quiet === true, options.nocolor !== true);
  interpreter.setConsole(output);

  // A .env file in the working folder sets environment variables for local
  // development, without overriding those already set.
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }

  const commands: Record<string, IRuntimeCommand | undefined> = {
    validate: new ValidateCommand(output),
    run: new RunCommand(output),
    bundle: new BundleCommand(output),
  };
  try {
    return (await commands[command.name]?.run(parameters)) ?? 1;
  } catch (error) {
    output.writeError(messageOf(error));
    return 1;
  }
}

process.exitCode = await main();
