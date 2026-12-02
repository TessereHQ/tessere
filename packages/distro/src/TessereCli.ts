import cluster from 'node:cluster';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseEnv } from 'node:util';
import { Interpreter, ParameterType } from '@tessere/cli';
import type { Argument, ICommand, Option, Parameters, Program } from '@tessere/cli';
import Console from '@tessere/console';
import { LanguageService } from '@tessere/dsl';
import type { Diagnostic } from '@tessere/dsl';
import { passed, reportLines } from '@tessere/test';
import type { Distribution, ScriptOptions } from '@tessere/runtime';
import { Runtime, TEST_FILES } from '@tessere/runtime';
import { Primary, runWorker } from './Cluster';
import { terminalText } from './Documentation';
import type { ForkWorker, IPrimaryChannel } from './Cluster';
import { resolveWorkers, WORKER_VARIABLE, workerOf, WORKERS_VARIABLE } from './Workers';

// The `tessere` command (RT-014): its CLI definition, the same for every
// distribution, which gives it its name, its version and the components its
// scripts can use.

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

const path: Argument = {
  name: 'path',
  description:
    'The tests to run: the test files of a directory, such as . for the current one, at any depth, or one test file. Each runs against the script that holds the file of its name: quote.test.tess against the one that holds quote.tess',
  type: ParameterType.VALUE,
  directives: ['-p', '--path'],
  example: '--path .',
};

const against: Option = {
  name: 'script',
  description:
    'The script to check every test file against. Defaults, for each test file, to the scripts that hold the file it tests: quote.test.tess tests quote.tess',
  type: ParameterType.VALUE,
  directives: ['-s', '--script'],
  example: '--script ./index.tess',
  default: null,
};

const workers: Option = {
  name: 'workers',
  description: `How many workers run the service: a whole number; 0, for one for each CPU; or a share of the CPUs, such as 50%. Defaults to ${WORKERS_VARIABLE}, or 1`,
  type: ParameterType.VALUE,
  directives: ['-w', '--workers'],
  example: '--workers 50%',
  default: null,
};

const only: Option = {
  name: 'only',
  description: 'Runs only the tests, or the suites of tests, with these ids, separated by commas',
  type: ParameterType.VALUE,
  directives: ['--only'],
  example: '--only quotes-a-parcel,france-weight-limit',
  default: null,
};

const typeOption: Option = {
  name: 'type',
  description:
    'Shows what one type is and what can be written in it, such as HttpListener, as an editor shows it over a block of it',
  type: ParameterType.VALUE,
  directives: ['--type'],
  example: '--type HttpListener',
  default: null,
};

const json: Option = {
  name: 'json',
  description: "Prints the distribution's export instead, as JSON, for tools such as editors",
  type: ParameterType.SWITCH,
  directives: ['--json'],
  example: '--json',
  default: false,
};

// The command line of a distribution's `tessere` command, whose banner names
// the distribution and its version (DIST-004).
const programOf = ({ name, version }: Distribution): Program => ({
  title: name,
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
    {
      name: 'version',
      description: 'Show the name and version of the distribution',
      type: ParameterType.SWITCH,
      directives: ['-v', '--version'],
      example: '--version',
      default: false,
    },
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
      name: 'validate',
      description: 'Checks a script and reports its problems',
      arguments: [script],
      options: [root],
    },
    {
      name: 'run',
      description: 'Starts the service a script describes',
      arguments: [script],
      options: [root, workers],
    },
    {
      name: 'bundle',
      description: 'Checks a script and writes it as one file, with its imports and files included',
      arguments: [script, target],
      options: [root],
    },
    {
      name: 'test',
      description: `Runs tests: the ${TEST_FILES} files of a path, each with mocks in place of the systems its script calls`,
      arguments: [path],
      options: [against, root, only],
    },
    {
      name: 'components',
      description: 'Lists the types scripts can use in the distribution, by kind, or shows one of them',
      options: [typeOption, json],
    },
  ],
});

// A command of the `tessere` command, which resolves to its exit code.
interface IRuntimeCommand extends ICommand {
  run(parameters: Parameters): Promise<number>;
}

// The signals that stop `tessere run`: Ctrl+C, and what a container or
// service manager sends.
type StopSignal = 'SIGINT' | 'SIGTERM';

// Resolves with the first of the signals the process receives, and keeps the
// process alive until then, or until it is cancelled, after which it never
// resolves. Listening for a signal doesn't keep the process alive, so without
// the timer a service whose listeners hold nothing open, such as a schedule
// listener whose schedules are all turned off, would end at once.
function waitForSignal(signals: readonly StopSignal[] = ['SIGINT', 'SIGTERM']): {
  signal: Promise<StopSignal>;
  cancel: () => void;
} {
  let cancel: () => void = () => undefined;
  const signal = new Promise<StopSignal>((resolve) => {
    const alive = setInterval(() => undefined, 2 ** 31 - 1);
    const handler = (received: StopSignal) => {
      cancel();
      resolve(received);
    };
    cancel = () => {
      clearInterval(alive);
      for (const each of signals) {
        process.off(each, handler);
      }
    };
    for (const each of signals) {
      process.on(each, handler);
    }
  });
  return { signal, cancel };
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
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const runtime = await Runtime.create(this.distribution);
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
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const runtime = await Runtime.create(this.distribution);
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

// Starts each worker of a primary with the cluster module of Node.js, which
// runs the distribution's bin again, with the arguments the command was
// given and the environment it sees, which includes what a .env file set,
// and shares the ports the workers listen on between them.
function clusterFork(args: readonly string[]): ForkWorker {
  cluster.setupPrimary({ args: [...args] });
  return ({ number, count }) => {
    const worker = cluster.fork({
      ...process.env,
      [WORKER_VARIABLE]: String(number),
      [WORKERS_VARIABLE]: String(count),
    });
    return {
      send: (message) => {
        if (worker.isConnected()) {
          worker.send(message);
        }
      },
      onMessage: (listener) => {
        worker.on('message', listener);
      },
      onExit: (listener) => {
        worker.on('exit', listener);
      },
    };
  };
}

// The channel of a worker of the cluster module to its primary.
function primaryChannel(): IPrimaryChannel {
  return {
    send: (message) =>
      new Promise((resolve) => {
        if (process.send === undefined || !process.connected) {
          resolve();
          return;
        }
        process.send(message, undefined, undefined, () => {
          resolve();
        });
      }),
    onMessage: (listener) => {
      process.on('message', listener);
    },
    disconnect: () => {
      cluster.worker?.disconnect();
    },
  };
}

// `tessere run` (CLI-002): runs the service until SIGINT or SIGTERM, on as
// many workers as --workers or TESSERE_WORKERS say, one by default. With
// one, the service runs in this process. With more, this process is their
// primary, and the workers it starts run this command again, as workers.
class RunCommand implements IRuntimeCommand {
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
    private readonly args: readonly string[],
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const script = String(parameters.script);
    const options = rootOption(parameters);
    const worker = cluster.isWorker ? workerOf(process.env) : undefined;
    if (worker !== undefined) {
      return runWorker(await Runtime.create(this.distribution), script, options, worker, primaryChannel());
    }
    const count =
      typeof parameters.workers === 'string'
        ? resolveWorkers(parameters.workers, availableParallelism(), '--workers')
        : resolveWorkers(process.env[WORKERS_VARIABLE], availableParallelism(), WORKERS_VARIABLE);
    const runtime = await Runtime.create(this.distribution);
    if (count === 1) {
      return this.alone(runtime, script, options, true);
    }

    // The primary checks the script once, and reports its problems.
    const { diagnostics, model } = await runtime.validate(script, options);
    report(this.output, diagnostics);
    if (model === null) {
      await runtime.close();
      return 1;
    }
    // A script whose listeners all run in one worker gains nothing from more.
    const listeners = runtime.listeners(model);
    if (!listeners.some(({ workers: runsIn }) => runsIn === 'all')) {
      runtime.log.warn('The service runs one worker, since none of its listeners runs in more than one', {
        workers: count,
        listeners: listeners.map(({ id, type }) => id ?? type),
      });
      return this.alone(runtime, script, options, false);
    }
    // The primary builds nothing, but its own records, such as of a worker
    // that crashed, go where the workers' telemetry goes (RT-019).
    await runtime.startTelemetry(model, { primary: true });
    return this.primary(runtime, script, options, count);
  }

  // Runs the service in this process, as its only worker, until a signal
  // stops it.
  private async alone(runtime: Runtime, script: string, options: ScriptOptions, reports: boolean): Promise<number> {
    const { diagnostics, project } = await runtime.start(script, options);
    if (reports) {
      report(this.output, diagnostics);
    }
    if (project === null) {
      await runtime.close();
      return 1;
    }
    const signal = await waitForSignal().signal;
    this.output.writeLog(`Received ${signal}, stopping`);
    await runtime.close();
    return 0;
  }

  // Runs the service on several workers, as their primary, until a signal
  // stops them, or they crash too often.
  private async primary(runtime: Runtime, script: string, options: ScriptOptions, count: number): Promise<number> {
    const { name, version } = this.distribution;
    runtime.log.info('The service is starting', { distribution: name, version, script, workers: count });
    const cpus = availableParallelism();
    if (count > cpus) {
      runtime.log.warn('The service runs more workers than it has CPUs', { workers: count, cpus });
    }
    const primary = new Primary({ count, fork: clusterFork(this.args), log: runtime.log });
    try {
      await primary.start();
    } catch (error) {
      this.output.writeError(messageOf(error));
      await runtime.close();
      return 1;
    }
    const waiting = waitForSignal();
    const ended = await Promise.race([
      waiting.signal.then((signal) => ({ signal })),
      primary.failed.then((error) => ({ error })),
    ]);
    waiting.cancel();
    if ('error' in ended) {
      this.output.writeError(ended.error.message);
      await runtime.close();
      return 1;
    }
    this.output.writeLog(`Received ${ended.signal}, stopping`);
    await primary.stop();
    await runtime.close();
    return 0;
  }
}

// `tessere components` (CLI-003): the types a script can use in the
// distribution, by kind, with their descriptions, or, with --type, the
// documentation of one, as an editor's hover shows it: its description, what
// its parentheses take, and its entries. With --json, the distribution's
// export instead (DIST-005), which tools such as the VS Code extension check
// scripts with, written as it is, whatever --quiet says.
class ComponentsCommand implements IRuntimeCommand {
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const exported = await Runtime.export(this.distribution);
    if (parameters.json === true) {
      console.info(JSON.stringify(exported, null, 2));
      return 0;
    }
    if (typeof parameters.type === 'string') {
      const documentation = LanguageService.fromExport(exported).document(parameters.type);
      if (documentation === undefined) {
        this.output.writeError(
          `${exported.distribution.name} has no type '${parameters.type}': tessere components lists those it has`,
        );
        return 1;
      }
      this.output.write(terminalText(documentation));
      return 0;
    }
    const kinds = new Map<string, [string, string][]>();
    for (const { manifest } of exported.components) {
      for (const [name, type] of Object.entries(manifest.types)) {
        const types = kinds.get(type.kind) ?? [];
        types.push([name, type.description ?? '']);
        kinds.set(type.kind, types);
      }
    }
    const width = Math.max(0, ...[...kinds.values()].flat().map(([name]) => name.length));
    const lines = [`${exported.distribution.name} ${exported.distribution.version}`];
    for (const kind of [...kinds.keys()].sort()) {
      lines.push('', `<highlight>${kind}</highlight>`);
      for (const [name, description] of (kinds.get(kind) ?? []).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`  ${name.padEnd(width)}  ${description}`.trimEnd());
      }
    }
    lines.push('', 'Show what a type takes with tessere components --type <type>, such as --type HttpListener');
    this.output.write(lines.join('\n'));
    return 0;
  }
}

// `tessere test` (CLI-004): runs the test files of --path, and exits non-zero
// if a test fails, or the script or a test file has errors. The results go
// to stdout, and the system log, from the level LOG_LEVEL gives, error if it
// gives none, to its sinks.
class TestCommand implements IRuntimeCommand {
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const env = { ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'error' };
    const runtime = await Runtime.create(this.distribution, { env });
    const ids =
      typeof parameters.only === 'string'
        ? parameters.only
            .split(',')
            .map((id) => id.trim())
            .filter((id) => id !== '')
        : undefined;
    const script = typeof parameters.script === 'string' ? parameters.script : undefined;
    const target = String(parameters.path);
    let result;
    try {
      result = await runtime.test(target, {
        ...rootOption(parameters),
        ...(script === undefined ? {} : { script }),
        ...(ids === undefined ? {} : { only: ids }),
      });
    } finally {
      await runtime.close();
    }
    report(this.output, result.diagnostics);
    const errors = result.diagnostics.some(({ severity }) => severity === 'error');
    if (result.files.length === 0) {
      if (!errors) {
        const which = ids === undefined ? '' : ` with the tests ${ids.join(', ')}`;
        this.output.writeError(`No test files${which} in ${target}`);
      }
      return 1;
    }
    for (const line of reportLines(result.files, { tags: true })) {
      this.output.write(line);
    }
    return !errors && passed(result.files) ? 0 : 1;
  }
}

// Sets the variables of a .env file in the working folder, for local
// development, that are not set already.
function loadEnvFile(file: string): void {
  if (!existsSync(file)) {
    return;
  }
  for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
    if (process.env[name] === undefined && value !== undefined) {
      process.env[name] = value;
    }
  }
}

/**
 * Runs the `tessere` command of a distribution (RT-014), with the arguments
 * that follow the command's name, those of the process if none are given,
 * and resolves with its exit code. Results go to stdout, and logs and errors
 * to stderr (CLI-008). A distribution's bin sets the exit code of its process
 * to what this resolves with.
 */
export async function main(
  distribution: Distribution,
  args: readonly string[] = process.argv.slice(2),
): Promise<number> {
  const interpreter = new Interpreter(programOf(distribution), [...args]);
  const options = interpreter.getGlobalOptions();
  const output = new Console(options?.quiet === true, options?.nocolor !== true);
  interpreter.setConsole(output);

  if (options?.version === true) {
    output.write(`${distribution.name} ${distribution.version}`);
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

  // A project's .env configures what runs its scripts. The export describes
  // the distribution alone, whatever folder it is made in.
  if (command.name !== 'components') {
    loadEnvFile('.env');
  }

  const commands: Record<string, IRuntimeCommand | undefined> = {
    validate: new ValidateCommand(output, distribution),
    run: new RunCommand(output, distribution, args),
    bundle: new BundleCommand(output, distribution),
    test: new TestCommand(output, distribution),
    components: new ComponentsCommand(output, distribution),
  };
  try {
    return (await commands[command.name]?.run(parameters)) ?? 1;
  } catch (error) {
    output.writeError(messageOf(error));
    return 1;
  }
}
