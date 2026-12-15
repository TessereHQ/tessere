import cluster from 'node:cluster';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { relative, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ParameterType, runProgram, standardOptions } from '@tessere/cli';
import type { Argument, ICommand, Option, Parameters, Program } from '@tessere/cli';
import Console from '@tessere/console';
import { LanguageService } from '@tessere/dsl';
import type { Diagnostic } from '@tessere/dsl';
import { passed, reportLines } from '@tessere/test';
import type { Distribution, ScriptOptions } from '@tessere/runtime';
import { Runtime, TEST_FILES } from '@tessere/runtime';
import { Primary, runWorker } from './Cluster';
import { terminalText } from './Documentation';
import { CheckCommand, DISTRO_GROUP, InitCommand, UpdateCommand } from './DistroCommands';
import { exportSkill } from './Skill';
import type { ForkWorker, IPrimaryChannel } from './Cluster';
import { FileWatcher, recordingReader } from './Watch';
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

const skillTarget: Argument = {
  name: 'target',
  description: "The folder to write the skill to, whose name becomes the skill's",
  type: ParameterType.VALUE,
  directives: ['-t', '--target'],
  example: '--target .claude/skills/tessere',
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

const watch: Option = {
  name: 'watch',
  description:
    'Restarts the service when the script, a file it imports, a file it reads, or the .env file changes. For development: runs on one worker',
  type: ParameterType.SWITCH,
  directives: ['--watch'],
  example: '--watch',
  default: false,
};

const only: Option = {
  name: 'only',
  description: 'Runs only the tests, or the suites of tests, with these ids, separated by commas',
  type: ParameterType.VALUE,
  directives: ['--only'],
  example: '--only quotes-a-parcel,france-weight-limit',
  default: null,
};

const debugTests: Option = {
  name: 'debug',
  description:
    'Runs the tests in debug mode, one at a time, once a debugger, such as VS Code, has attached and set its breakpoints',
  type: ParameterType.SWITCH,
  directives: ['--debug'],
  example: '--debug',
  default: false,
};

const debugHost: Option = {
  name: 'debugHost',
  description:
    'The address the debug session listens on. Defaults to 127.0.0.1: another lets whoever reaches it evaluate expressions in the service, so set TESSERE_DEBUG_TOKEN',
  type: ParameterType.VALUE,
  directives: ['--debug-host'],
  example: '--debug-host 0.0.0.0',
  default: null,
};

const debugPort: Option = {
  name: 'debugPort',
  description: 'The port the debug session listens on. Defaults to 4711',
  type: ParameterType.VALUE,
  directives: ['--debug-port'],
  example: '--debug-port 4711',
  default: null,
};

const noWait: Option = {
  name: 'noWait',
  description: 'Starts the listeners at once, without waiting for a debugger to set its breakpoints',
  type: ParameterType.SWITCH,
  directives: ['--no-wait'],
  example: '--no-wait',
  default: false,
};

const typeOption: Option = {
  name: 'type',
  description:
    "Shows one type, such as HttpListener, or HttpListener.Handler, which is nested in it: what can be written in it, a connector's request and response, and the event and the reply of a listener or a command",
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

// The name the command shows for a distribution: the one its service
// definition gives it, or else its package's (DIST-011).
const titleOf = ({ name, title }: Distribution): string => title ?? name;

// The distribution's command, its bin's name (DIST-014).
const commandOf = ({ command }: Distribution): string => command ?? 'tessere';

// The command line of a distribution's `tessere` command, whose banner names
// the distribution and its version (DIST-004, DIST-011), and whose usage
// lines name its command, its package's bin (DIST-014).
const programOf = (distribution: Distribution): Program => ({
  title: titleOf(distribution),
  version: distribution.version,
  name: commandOf(distribution),
  options: standardOptions('the distribution'),
  commands: [
    {
      name: 'validate',
      description: 'Checks a script and reports its problems',
      arguments: [script],
      options: [root],
    },
    {
      name: 'run',
      description:
        'Starts the service a script describes, or runs the app it describes once, with the command line after --',
      arguments: [script],
      options: [root, workers, watch],
    },
    {
      name: 'debug',
      description:
        'Runs a script as run does, in debug mode, in one process, and waits for a debugger, such as VS Code, to attach',
      arguments: [script],
      options: [root, debugHost, debugPort, noWait],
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
      options: [against, root, only, debugTests, debugHost, debugPort],
    },
    {
      name: 'export',
      description: 'Exports what the distribution offers: the types scripts can use, or a skill for coding agents',
      commands: [
        {
          name: 'components',
          description: 'Lists the types scripts can use in the distribution, by kind, or shows one of them',
          options: [typeOption, json],
        },
        {
          name: 'skills',
          description:
            "Writes a skill from which a coding agent learns to write the distribution's scripts, or updates it there",
          arguments: [skillTarget],
        },
      ],
    },
    DISTRO_GROUP,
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

// Whether the scripts of a distribution describe apps, whose root type is of
// the kind `app`, rather than services (CLI-002).
function runsApps(runtime: Runtime): boolean {
  return runtime.rootType.kind === 'app';
}

// The error for a command line after -- given to a script that describes a
// service, which takes none.
function noLine(command: string): string {
  return `The script describes a service, which takes no command line: leave out what follows -- after ${command}`;
}

// The invocation of an app with a command line, on the process's streams.
function invocationOf(line: readonly string[] | undefined): {
  args: readonly string[];
  stdout: NodeJS.WriteStream;
  stderr: NodeJS.WriteStream;
} {
  return { args: line ?? [], stdout: process.stdout, stderr: process.stderr };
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
// primary, and the workers it starts run this command again, as workers. An
// app runs once, in this process, with the command line after --, and the
// command exits with the app's exit code.
class RunCommand implements IRuntimeCommand {
  /**
   * @param line The command line after `--`, for an app. Undefined without
   *   `--`.
   */
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
    private readonly args: readonly string[],
    private readonly envFile: EnvFile,
    private readonly line: readonly string[] | undefined,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const script = String(parameters.script);
    const options = rootOption(parameters);
    const worker = cluster.isWorker ? workerOf(process.env) : undefined;
    if (worker !== undefined) {
      return runWorker(await Runtime.create(this.distribution), script, options, worker, primaryChannel());
    }
    // The kind of the root type tells an app from a service before anything
    // is built.
    const runtime = await Runtime.create(this.distribution);
    if (runsApps(runtime)) {
      return this.app(runtime, script, options, parameters);
    }
    if (this.line !== undefined) {
      await runtime.close();
      this.output.writeError(noLine('run'));
      return 1;
    }
    if (parameters.watch === true) {
      await runtime.close();
      if (
        typeof parameters.workers === 'string' &&
        resolveWorkers(parameters.workers, availableParallelism(), '--workers') !== 1
      ) {
        this.output.writeError('--watch runs the service on one worker, in this process: leave out --workers');
        return 1;
      }
      const variable = process.env[WORKERS_VARIABLE];
      if (variable !== undefined && variable !== '' && variable !== '1') {
        this.output.writeLog(
          `--watch runs the service on one worker, in this process, whatever ${WORKERS_VARIABLE} says`,
        );
      }
      // From where the command started, whatever the working folder is when
      // the service restarts.
      return this.watching(
        resolve(script),
        options.root === undefined ? options : { ...options, root: resolve(options.root) },
      );
    }
    let count: number;
    try {
      count =
        typeof parameters.workers === 'string'
          ? resolveWorkers(parameters.workers, availableParallelism(), '--workers')
          : resolveWorkers(process.env[WORKERS_VARIABLE], availableParallelism(), WORKERS_VARIABLE);
    } catch (error) {
      await runtime.close();
      throw error;
    }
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

  // Runs an app once, in this process, with the command line after --, and
  // gives its exit code, or 1 for a script with errors. An app runs once, so
  // --workers and --watch are refused, and TESSERE_WORKERS is ignored. The
  // command installs no signal handler: SIGINT and SIGTERM end the process,
  // as they end any command (APP-014).
  private async app(runtime: Runtime, script: string, options: ScriptOptions, parameters: Parameters): Promise<number> {
    try {
      if (parameters.watch === true || typeof parameters.workers === 'string') {
        this.output.writeError(
          `${parameters.watch === true ? '--watch' : '--workers'} is for services: the script describes an app, which runs once, in this process`,
        );
        return 1;
      }
      const { exitCode } = await runtime.invoke(script, invocationOf(this.line), {
        ...options,
        validated: (diagnostics) => {
          report(this.output, diagnostics);
        },
      });
      return exitCode ?? 1;
    } finally {
      await runtime.close();
    }
  }

  // Runs the service in this process, as its only worker, until a signal
  // stops it.
  private async alone(runtime: Runtime, script: string, options: ScriptOptions, reports: boolean): Promise<number> {
    const { diagnostics, service } = await runtime.start(script, options);
    if (reports) {
      report(this.output, diagnostics);
    }
    if (service === null) {
      await runtime.close();
      return 1;
    }
    const signal = await waitForSignal().signal;
    this.output.writeLog(`Received ${signal}, stopping`);
    await runtime.close();
    return 0;
  }

  // Runs the service in this process until a signal stops it, and restarts it
  // whenever a file it reads changes (CLI-009). A change is checked first: a
  // script with errors leaves the service running as it was, so that a save
  // halfway through an edit doesn't take it down. The old service stops, as
  // on a signal, before the new one starts, so that its ports are free. One
  // that can't start, at first or after a change, waits for the next change.
  private async watching(script: string, options: ScriptOptions): Promise<number> {
    let running: Runtime | undefined;
    let reloads = Promise.resolve();
    const watcher = new FileWatcher((files) => {
      reloads = reloads.then(() => attempt(files));
    });

    const attempt = async (files?: readonly string[]): Promise<void> => {
      if (files !== undefined) {
        this.envFile.reload();
      }
      const reader = recordingReader();
      let runtime: Runtime;
      try {
        runtime = await Runtime.create(this.distribution, { read: reader.read });
      } catch (error) {
        this.output.writeError(messageOf(error));
        return;
      }
      if (files !== undefined) {
        runtime.log.info('The script changed', { files: files.map((file) => relative(process.cwd(), file)) });
      }
      const { diagnostics, model } = await runtime.validate(script, options);
      report(this.output, diagnostics);
      if (model === null) {
        // The files of the service that runs stay watched, with those of the
        // script with errors, which may import a file that isn't there yet.
        watcher.watch([...watcher.files, ...reader.files, this.envFile.path]);
        await runtime.close();
        this.output.writeError(
          running === undefined
            ? 'The script has errors: the service starts once they are fixed'
            : 'The script has errors: the service keeps running as it was',
        );
        return;
      }
      if (running !== undefined) {
        await running.close();
        running = undefined;
      }
      try {
        const started = await runtime.start(script, options);
        if (started.service === null) {
          report(this.output, started.diagnostics);
          throw new Error('The script has errors');
        }
      } catch (error) {
        watcher.watch([...reader.files, this.envFile.path]);
        this.output.writeError(`${messageOf(error)}: the service starts again once a file changes`);
        await runtime.close().catch(() => undefined);
        return;
      }
      // The service has read every file it uses now, those of its
      // placeholders included.
      watcher.watch([...reader.files, this.envFile.path]);
      running = runtime;
      if (files !== undefined) {
        runtime.log.info('The service restarted', { script });
      }
    };

    await attempt();
    const signal = await waitForSignal().signal;
    this.output.writeLog(`Received ${signal}, stopping`);
    watcher.close();
    await reloads;
    await running?.close();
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

// Where a debug session listens unless the command says otherwise (DBG-008):
// on the loopback interface, at the port of DAP's own examples.
const DEBUG_HOST = '127.0.0.1';
const DEBUG_PORT = 4711;

// The variable that gives the token a debugger must give the session
// (DBG-018). Unset or empty for none.
const DEBUG_TOKEN_VARIABLE = 'TESSERE_DEBUG_TOKEN';

// Whether an address is of the loopback interface, which only this machine
// reaches.
function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

// The port --debug-port gives.
function debugPortOf(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) {
    throw new Error(`--debug-port must be a port, a whole number from 0 to 65535, not '${value}'`);
  }
  return port;
}

// Where the debug session of `tessere debug` or `tessere test --debug`
// listens, by --debug-host and --debug-port, and the token a debugger must
// give it, from TESSERE_DEBUG_TOKEN (DBG-018).
function debugListening(parameters: Parameters): { host: string; port: number; token: string | undefined } {
  const host = typeof parameters.debugHost === 'string' ? parameters.debugHost : DEBUG_HOST;
  const port = typeof parameters.debugPort === 'string' ? debugPortOf(parameters.debugPort) : DEBUG_PORT;
  const variable = process.env[DEBUG_TOKEN_VARIABLE];
  return { host, port, token: variable === '' ? undefined : variable };
}

// Warns in the system log of a debug session that listens beyond this
// machine without a token, which whoever reaches it can use.
function warnIfOpen(runtime: Runtime, { host, port, token }: ReturnType<typeof debugListening>): void {
  if (!isLoopback(host) && token === undefined) {
    runtime.log.warn(
      `The debug session listens on ${host}, which isn't a loopback address, without a token: whoever reaches its port can evaluate expressions in the service. Set ${DEBUG_TOKEN_VARIABLE} to require one`,
      { host, port },
    );
  }
}

// `tessere debug` (CLI-005): runs the service as `tessere run` does, but in
// debug mode (DBG-008) and in one process, whatever TESSERE_WORKERS says
// (DBG-015), with the distribution's debug session listening where
// --debug-host and --debug-port say. Unless --no-wait, the listeners start
// once a debugger has set its breakpoints, so that no event goes past one.
// It runs until SIGINT or SIGTERM, or until the debugger stops the service.
class DebugCommand implements IRuntimeCommand {
  /**
   * @param line The command line after `--`, for an app. Undefined without
   *   `--`.
   */
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
    private readonly line: readonly string[] | undefined,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const listening = debugListening(parameters);
    const runtime = await Runtime.create(this.distribution);
    if (runsApps(runtime)) {
      return this.app(runtime, parameters, listening);
    }
    if (this.line !== undefined) {
      await runtime.close();
      this.output.writeError(noLine('debug'));
      return 1;
    }
    const { host, port, token } = listening;
    const workers = process.env[WORKERS_VARIABLE];
    if (workers !== undefined && workers !== '' && workers !== '1') {
      this.output.writeLog(`tessere debug runs the service in one process, whatever ${WORKERS_VARIABLE} says`);
    }
    warnIfOpen(runtime, listening);
    // What ends the service, a signal or the debugger, can come while the
    // session still waits for a debugger, which can be a long while.
    const signals = waitForSignal();
    let endedByDebugger = (): void => undefined;
    const ended = Promise.race([
      signals.signal,
      new Promise<'debugger'>((resolveEnd) => {
        endedByDebugger = () => {
          resolveEnd('debugger');
        };
      }),
    ]);
    try {
      const starting = runtime.start(String(parameters.script), {
        ...rootOption(parameters),
        debug: {
          host,
          port,
          wait: parameters.noWait !== true,
          token,
          stop: () => {
            endedByDebugger();
            return Promise.resolve();
          },
        },
      });
      // A service that ends while its session waits ends the start too, which
      // then fails, as closing the runtime stops the session.
      starting.catch(() => undefined);
      const started = await Promise.race([starting, ended.then(() => undefined)]);
      if (started !== undefined) {
        report(this.output, started.diagnostics);
        if (started.service === null) {
          return 1;
        }
      }
      const end = await ended;
      this.output.writeLog(end === 'debugger' ? 'The debugger stopped the service' : `Received ${end}, stopping`);
      return 0;
    } finally {
      signals.cancel();
      await runtime.close();
    }
  }

  // Runs an app once in debug mode, with the command line after --, once a
  // debugger has set its breakpoints, unless --no-wait, and gives its exit
  // code. A run can't be cancelled yet (WF-007), so a debugger that ends the
  // session lets the run go on to its end; SIGINT and SIGTERM end the
  // process, as they end any command.
  private async app(
    runtime: Runtime,
    parameters: Parameters,
    listening: ReturnType<typeof debugListening>,
  ): Promise<number> {
    try {
      warnIfOpen(runtime, listening);
      const { host, port, token } = listening;
      const { exitCode } = await runtime.invoke(String(parameters.script), invocationOf(this.line), {
        ...rootOption(parameters),
        debug: { host, port, wait: parameters.noWait !== true, token, stop: () => Promise.resolve() },
        validated: (diagnostics) => {
          report(this.output, diagnostics);
        },
      });
      return exitCode ?? 1;
    } finally {
      await runtime.close();
    }
  }
}

// `tessere export components` (CLI-003): the types a script can use in the
// distribution, by kind, with their descriptions, or, with --type, the
// documentation of one, by its name or its path: what an editor's hover shows,
// its description, what its parentheses take and its entries, and then a
// connector's request and response, or the event and the reply of a listener
// or a command. With --json, the distribution's export instead (DIST-005),
// which tools such as the VS Code extension check scripts with, written as it
// is, whatever --quiet says.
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
          `${titleOf(this.distribution)} has no type '${parameters.type}': ${commandOf(this.distribution)} export components lists those it has`,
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
    const lines = [`${titleOf(this.distribution)} ${this.distribution.version}`];
    const listed: string[] = [];
    for (const kind of [...kinds.keys()].sort()) {
      lines.push('', `<highlight>${kind}</highlight>`);
      for (const [name, description] of (kinds.get(kind) ?? []).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`  ${name.padEnd(width)}  ${description}`.trimEnd());
        listed.push(name);
      }
    }
    // The example is a type of the distribution's own: its root, such as
    // Service or App, or else the first it lists.
    const example = listed.includes(exported.root) ? exported.root : listed[0];
    lines.push(
      '',
      `Show what a type takes with ${commandOf(this.distribution)} export components --type <type>${example === undefined ? '' : `, such as --type ${example}`}`,
    );
    this.output.write(lines.join('\n'));
    return 0;
  }
}

// `tessere export skills` (CLI-014): writes the distribution's agent skill to
// a folder, in place of one that it wrote there before.
class SkillCommand implements IRuntimeCommand {
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    const { directory, written, removed } = await exportSkill(
      this.distribution,
      String(parameters.target),
      programOf(this.distribution).commands.map(({ name }) => name),
    );
    this.output.write(
      [
        `Wrote the skill of ${titleOf(this.distribution)} ${this.distribution.version} to ${directory}`,
        ...written.map((path) => `  ${path}`),
        ...removed.map((path) => `  removed ${path}`),
      ].join('\n'),
    );
    return 0;
  }
}

// `tessere test` (CLI-004): runs the test files of --path, and exits non-zero
// if a test fails, or the script or a test file has errors. The results go
// to stdout, and the system log, from the level LOG_LEVEL gives, error if it
// gives none, to its sinks. With --debug, it runs the tests in debug mode
// (TEST-014, DBG-008), one at a time, in one process, once a debugger has
// set its breakpoints, with the session listening where --debug-host and
// --debug-port say, as for `tessere debug`, and the system log from info, so
// that it says where; a debugger that ends the session ends the run.
class TestCommand implements IRuntimeCommand {
  constructor(
    private readonly output: Console,
    private readonly distribution: Distribution,
  ) {}

  async run(parameters: Parameters): Promise<number> {
    // In debug mode, the system log says where the session waits for a
    // debugger.
    const listening = parameters.debug === true ? debugListening(parameters) : undefined;
    const env = { ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? (listening === undefined ? 'error' : 'info') };
    const runtime = await Runtime.create(this.distribution, { env });
    if (listening !== undefined) {
      warnIfOpen(runtime, listening);
    }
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
        ...(listening === undefined ? {} : { debug: { ...listening, wait: true } }),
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

// The .env file in the working folder, for local development, which sets the
// variables that are not set already. `tessere run --watch` loads it again
// when it changes: the variables it set before are set from it anew, and those
// it no longer has are unset, while those set elsewhere stay as they are.
class EnvFile {
  readonly path: string;
  private set: string[] = [];

  constructor(file: string) {
    this.path = resolve(file);
  }

  load(): void {
    if (!existsSync(this.path)) {
      return;
    }
    for (const [name, value] of Object.entries(parseEnv(readFileSync(this.path, 'utf8')))) {
      if (process.env[name] === undefined && value !== undefined) {
        process.env[name] = value;
        this.set.push(name);
      }
    }
  }

  reload(): void {
    for (const name of this.set.splice(0)) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete process.env[name];
    }
    this.load();
  }
}

/**
 * Runs the `tessere` command of a distribution (RT-014), with the arguments
 * that follow the command's name, those of the process if none are given,
 * and resolves with its exit code. Results go to stdout, and logs and errors
 * to stderr (CLI-008). A distribution's bin sets the exit code of its process
 * to what this resolves with. What follows the first `--` is the command line
 * of an app that `run` or `debug` runs (CLI-002, CLI-005), which the command
 * doesn't read.
 */
export async function main(
  distribution: Distribution,
  args: readonly string[] = process.argv.slice(2),
): Promise<number> {
  const dash = args.indexOf('--');
  const own = dash === -1 ? args : args.slice(0, dash);
  const line = dash === -1 ? undefined : args.slice(dash + 1);
  return runProgram(programOf(distribution), own, async ({ path, parameters, console: output }) => {
    // The command by its path, such as `export components`, since a name is
    // unique only within its group (CLI-015).
    const name = path.join(' ');
    if (line !== undefined && name !== 'run' && name !== 'debug') {
      output.writeError(`Only run and debug take a command line after --, for an app: ${name} doesn't`);
      return 1;
    }
    // A project's .env configures what runs its scripts. What the commands of
    // `export` write, the export and the skill, describes the distribution
    // alone, whatever folder it is made in, and the commands of `distro` act
    // on a distribution's folder, and run no scripts.
    const envFile = new EnvFile('.env');
    if (path[0] !== 'export' && path[0] !== 'distro') {
      envFile.load();
    }

    const commands: Record<string, IRuntimeCommand | undefined> = {
      validate: new ValidateCommand(output, distribution),
      run: new RunCommand(output, distribution, args, envFile, line),
      debug: new DebugCommand(output, distribution, line),
      bundle: new BundleCommand(output, distribution),
      test: new TestCommand(output, distribution),
      'export components': new ComponentsCommand(output, distribution),
      'export skills': new SkillCommand(output, distribution),
      'distro init': new InitCommand(output),
      'distro update': new UpdateCommand(output, commandOf(distribution)),
      'distro check': new CheckCommand(output, commandOf(distribution)),
    };
    return (await commands[name]?.run(parameters)) ?? 1;
  });
}
