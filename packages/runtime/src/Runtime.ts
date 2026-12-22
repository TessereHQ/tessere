import { readFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DebugOptions,
  DebugService,
  IDebuggerProvider,
  IListener,
  ILogger,
  ILogSink,
  Invocation,
  IService,
  ITelemetryProvider,
  TelemetryService,
  IWorkflow,
  LogInput,
  ServiceModelNode,
} from '@tessere/core';
import { isApp, isService, RecordingTelemetry, SERVICE_MODEL_VALUE_KEY } from '@tessere/core';
import { answersWithoutCommand } from '@tessere/cli';
import { Dsl, EXPORT_FORMAT } from '@tessere/dsl';
import type { DistributionExport, DslResult, SourceReader } from '@tessere/dsl';
import { readPackage, TELEMETRY } from '@tessere/manifest';
import { isMock, LogRecorder, planTests } from '@tessere/test';
import type { FileResult, Plan, PlannedTest, Test, TestResult } from '@tessere/test';
import { Builder, ConfigError } from './Builder';
import type { IBuildSession } from './Builder';
import { debugPlaces } from './DebugPlaces';
import type { Distribution } from './Distribution';
import type { Environment } from './IServiceLocator';
import { closeConnectors, listenerContext, Processor } from './Processor';
import { loadWiring, ServiceLocator } from './ServiceLocator';
import { TestFileFinder } from './TestFiles';

export { TEST_FILES } from './TestFiles';

export type RuntimeOptions = {
  /**
   * Environment variables, for `%env(NAME)%` and `%secret(NAME)%`. Defaults
   * to `process.env`.
   */
  env?: Environment;
  /** Reads a script file, and the files of `%file(...)%`, `%json(...)%` and `%yaml(...)%`. Defaults to reading them from disk. */
  read?: SourceReader;
};

export type ScriptOptions = {
  /**
   * The project root: the directory that the script's imports and files may
   * not leave (DSL-123). Defaults to the directory of the script.
   */
  root?: string;
};

/**
 * One of the workers of a service that runs on several: processes on one
 * machine, each of which runs the whole service.
 */
export type Worker = {
  /** Its number, from 1. */
  readonly number: number;
  /** How many workers run the service. */
  readonly count: number;
};

export type StartOptions = ScriptOptions & {
  /**
   * The worker that starts the service, for a service that runs on several.
   * The first starts every listener, and each other one only the listeners
   * whose type runs in every worker (`workers: all` in its manifest). The
   * runtime's records name it. Worker 1 of 1 if not given.
   */
  worker?: Worker;
  /**
   * Runs the service in debug mode (DBG-008), as `tessere debug` does, with
   * the distribution's `debugger`, in one process: each component gets its
   * handle as `$debug` (FW-019), and the debug session starts once the
   * service is built, before its listeners. Undefined to run it as `tessere
   * run` does.
   */
  debug?: DebugStartOptions;
};

/** How a service runs in debug mode: where its debug session listens, and what ends the service. */
export type DebugStartOptions = DebugOptions & {
  /**
   * Stops the service, for a debugger that ends it, as `terminate` does. The
   * command that runs the service gives it, so that it ends as on a signal.
   * Closes the runtime if not given.
   */
  stop?: () => Promise<void>;
};

/**
 * A listener of a script, and whether it runs in every worker of a service
 * that runs on several (`all`), or only in the first (`one`), as its type
 * declares in its manifest. A type that doesn't say runs in one.
 */
export type ListenerWorkers = {
  /** The listener's id, if it has one. */
  id: string | undefined;
  /** Its type, as the distribution names it. */
  type: string;
  workers: 'all' | 'one';
};

export type BundleOptions = ScriptOptions & {
  /**
   * The file to write the bundle to, or a directory to write it in, under the
   * name of the script. A path that ends with a separator is a directory.
   */
  target: string;
};

export type BundleResult = {
  /** The diagnostics from parsing and validating the script. */
  diagnostics: DslResult['diagnostics'];
  /** The file the bundle was written to, or null if the script has errors. */
  file: string | null;
};

export type TestOptions = ScriptOptions & {
  /**
   * The script every test file is checked against. If not given, each is
   * checked against the scripts that hold the file it tests: `quote.test.tess`
   * tests `quote.tess` beside it, which is a main file or a file that main
   * files import, in its directory or the nearest one above that has any. A
   * test file that tests no file is checked against the main files of its
   * directory, or the nearest one above that has any.
   */
  script?: string;
  /**
   * Runs only the tests with these ids, and those of the suites with these
   * ids, at any depth. Every test if not given.
   */
  only?: readonly string[];
  /**
   * Runs the tests in debug mode (DBG-008), as `tessere test --debug` does,
   * with the distribution's `debugger`: one at a time, each in a frame of its
   * own, once the debug session has started, and, with `wait`, once a
   * debugger has set its breakpoints, which go on the definitions of the test
   * files and of their scripts. A debugger that ends the session ends the
   * run: the tests that hadn't run then fail, saying so. Undefined to run them
   * as `tessere test` does.
   */
  debug?: DebugOptions;
};

// A test file checked against one of its scripts: its result before its
// tests run, and, for one whose tests can run, what they run from.
type CheckedFile = {
  readonly result: FileResult;
  readonly run?: {
    readonly plan: Plan;
    /** The tests that --only chose, or all of them. */
    readonly tests: readonly PlannedTest[];
    readonly root: string;
    /** The script's model, with the test file attached, whose definitions breakpoints go on. */
    readonly model: ServiceModelNode;
  };
};

export type TestRunResult = {
  /**
   * The diagnostics of the scripts the test files were checked against, each
   * once. A script with errors runs none of their tests.
   */
  diagnostics: DslResult['diagnostics'];
  /** Each test file, with how its tests went, once for each script it was checked against. */
  files: FileResult[];
};

export type StartResult = {
  /** The service that started. Null if the script has errors. */
  service: IService | null;
  /** The diagnostics from parsing and validating the script. */
  diagnostics: DslResult['diagnostics'];
};

export type InvokeOptions = ScriptOptions & {
  /**
   * Runs the app in debug mode (DBG-008), as `tessere debug` does, with the
   * distribution's `debugger`: the debug session starts once the app is
   * built, before the command line is read. Undefined to run it as `tessere
   * run` does.
   */
  debug?: DebugStartOptions;
  /**
   * Given the diagnostics once the script is validated, before the app
   * runs, so that its warnings come before what the app writes.
   */
  validated?: (diagnostics: DslResult['diagnostics']) => void;
};

export type InvokeResult = {
  /** The exit code the app gave. Null if the script has errors. */
  exitCode: number | null;
  /** The diagnostics from parsing and validating the script. */
  diagnostics: DslResult['diagnostics'];
};

/**
 * The type of a distribution's scripts' root block, as its service definition
 * names it (CORE-023), with its kind: `service` for a root that runs until
 * it is stopped, `app` for one that runs once for each command line.
 */
export type RootType = {
  readonly type: string;
  readonly kind: string;
};

// A test that a debugger kept from running, by ending the run.
function notRun(test: PlannedTest): TestResult {
  return {
    id: test.id,
    description: test.description,
    source: test.source,
    suites: test.suites,
    failures: [{ message: 'Not run: the debugger ended the tests', source: test.source }],
    log: [],
  };
}

// True if a path ends with a separator, or names a directory that exists.
async function isDirectory(path: string): Promise<boolean> {
  if (/[\\/]$/.test(path)) {
    return true;
  }
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function rootOf(script: string, { root }: ScriptOptions): string {
  return root ?? dirname(script);
}

// The version of this package, Tessere's runtime, which a debugger is told
// (VER-007).
const RUNTIME_VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

// An attribute of the root block given as text, such as its `name`.
function textOf(model: ServiceModelNode, name: string): string | undefined {
  const value = model.attributes[name];
  return typeof value === 'string' ? value : undefined;
}

// The listeners of a script: the blocks of kind listener in its root.
// Whether a block of the model, at any depth, gives Telemetry (OBS-013,
// CORE-056), a data child, which the model holds among its attributes.
function hasTelemetry(node: ServiceModelNode): boolean {
  const values = node.attributes[TELEMETRY];
  if (
    typeof values === 'object' &&
    values !== null &&
    !Array.isArray(values) &&
    !Object.hasOwn(values, SERVICE_MODEL_VALUE_KEY)
  ) {
    return true;
  }
  return Object.values(node.children)
    .flat()
    .some((child) => hasTelemetry(child));
}

function listenerNodes(model: ServiceModelNode): ServiceModelNode[] {
  return Object.values(model.children)
    .flat()
    .filter(({ kind }) => kind === 'listener');
}

// The kinds of an app's blocks that only its commands use, which a line that
// runs no command is answered without (CLI-016).
const LEFT_OUT: ReadonlySet<string> = new Set(['connector', 'model', 'workflow', 'agent', 'logger']);

// The system log, with the number of the worker that writes it on each
// record, for a service that runs on several workers.
function withWorker(logger: ILogger, { number, count }: Worker): ILogger {
  if (count === 1) {
    return logger;
  }
  const named = (event: LogInput): LogInput => {
    if (event === undefined) {
      return { worker: number };
    }
    return typeof event === 'object' && event !== null && !Array.isArray(event) ? { worker: number, ...event } : event;
  };
  return {
    trace: (message, event) => {
      logger.trace(message, named(event));
    },
    debug: (message, event) => {
      logger.debug(message, named(event));
    },
    info: (message, event) => {
      logger.info(message, named(event));
    },
    warn: (message, event) => {
      logger.warn(message, named(event));
    },
    error: (message, event) => {
      logger.error(message, named(event));
    },
    fatal: (message, event) => {
      logger.fatal(message, named(event));
    },
  };
}

// The logger's app log, which a test records itself (LOG-028).
type AppLogger = {
  configureAppLog(settings: { level?: string; sinks?: readonly ILogSink[] }): void;
  flush(): Promise<void>;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The runtime engine (section 4.8), which the `tessere` command of every
 * distribution runs. It ties the other packages together:
 *
 * 1. `create` sets up the service locator from a distribution's
 *    `services.yaml`: the component packages and shared services it lists.
 * 2. `validate` has the DSL parse a script and check it against the
 *    distribution's manifests, which gives a service model. `bundle` also
 *    bundles it into one file.
 * 3. `start` has the `Builder` turn the service model into
 *    instances, and its `Processor` start the service's listeners. For an app,
 *    `invoke` builds it, and runs it once for a command line.
 * 4. `close` stops them again, and flushes the shared services.
 *
 * A runtime runs one service, or one run of an app, at a time, since it uses
 * the runtime's shared services, such as the logger.
 */
export class Runtime {
  // Runs the service that started, until `close`.
  private processor: Processor | undefined;
  // The debug session of a service, or of tests, that run in debug mode,
  // until `close`, or until the tests end.
  private debugSession: IDebuggerProvider | undefined;
  // The build of the test that runs, whose config and secrets a debug
  // session of tests is given.
  private testBuild: IBuildSession | undefined;
  // The build of the service or the app that runs, whose secrets the
  // telemetry provider masks (NFR-002). The provider starts before it, so it
  // reads them through a getter, as they are read.
  private build: IBuildSession | undefined;
  // Whether a debugger ended a run of tests, whose tests don't run from then.
  private testsEnded = false;
  // Whether an app runs, until its run ends.
  private invoking = false;

  private constructor(
    /** The distribution the runtime runs scripts on. */
    readonly distribution: Distribution,
    private readonly serviceLocator: ServiceLocator,
    private readonly env: Environment,
    private readonly read: SourceReader,
  ) {}

  /**
   * Creates a runtime for a distribution: loads its service definition, the
   * manifests and modules of the component packages it lists, and creates its
   * shared services. The distribution must declare a `Logger` shared service,
   * as `@tessere/logger` provides, which receives the system log.
   *
   * @throws Error if the service definition, or a package it lists, can't be
   *   loaded.
   */
  static async create(distribution: Distribution, options: RuntimeOptions = {}): Promise<Runtime> {
    const env = options.env ?? process.env;
    const serviceLocator = await ServiceLocator.create(distribution.services, env);

    return new Runtime(distribution, serviceLocator, env, options.read ?? ((path) => readFile(path, 'utf8')));
  }

  /**
   * A distribution's export (DIST-005): what the DSL needs to check its
   * scripts, as data, for the tools that check them without running the
   * distribution, such as the VS Code extension. `tessere export components
   * --json` prints it. Only that is loaded (`loadWiring`): no component's module, and
   * no shared service but the expression engines and `process`.
   *
   * @throws Error if the distribution can't be loaded.
   */
  static async export(
    distribution: Distribution,
    options: Pick<RuntimeOptions, 'env'> = {},
  ): Promise<DistributionExport> {
    const { wiring, components, engines } = await loadWiring(distribution.services, options.env ?? process.env);
    const { version: dsl } = (await readPackage('@tessere/dsl', fileURLToPath(import.meta.url))).metadata;
    if (dsl === undefined) {
      throw new Error("The version of @tessere/dsl can't be read");
    }
    const withVersion = (version: string | undefined) => (version === undefined ? {} : { version });
    return {
      format: EXPORT_FORMAT,
      distribution: { name: distribution.name, version: distribution.version },
      dsl,
      root: wiring.rootType,
      ...(wiring.testRootType === undefined ? {} : { testRoot: wiring.testRootType }),
      components: components.map(({ name, version }, index) => ({
        package: name,
        ...withVersion(version),
        manifest: wiring.manifests[index] ?? { types: {} },
      })),
      expressions: {
        default: wiring.engines.default,
        engines: Object.fromEntries(
          Object.entries(wiring.engines.engines).map(([selector, engine]) => [
            selector,
            {
              package: engines[selector]?.name ?? '',
              ...withVersion(engines[selector]?.version),
              scan: engine.scan,
              ...(engine.util === undefined ? {} : { util: engine.util }),
            },
          ]),
        ),
      },
      ...(wiring.process === undefined ? {} : { process: wiring.process.schema }),
    };
  }

  /** Parses and validates a script (CLI-001). */
  validate(script: string, options: ScriptOptions = {}): Promise<DslResult> {
    return this.dsl().process(script, { projectRoot: rootOf(script, options) });
  }

  /**
   * Validates a script and, if it has no errors, writes it to `target` as one
   * file, with its imports spliced in and its files embedded (CLI-011,
   * DSL-125). A target that is a directory gets a file named after the
   * script. The directory is created if needed.
   *
   * @throws Error if the target is one of the script's own files, or cannot
   *   be written.
   */
  async bundle(script: string, options: BundleOptions): Promise<BundleResult> {
    const { diagnostics, bundle } = await this.dsl().bundle(script, { projectRoot: rootOf(script, options) });
    if (bundle === null) {
      return { diagnostics, file: null };
    }
    const file = (await isDirectory(options.target)) ? join(options.target, basename(script)) : options.target;
    if (bundle.sources.includes(resolve(file))) {
      throw new Error(`The target ${file} is one of the script's own files`);
    }
    await mkdir(dirname(resolve(file)), { recursive: true });
    await writeFile(file, bundle.source, 'utf8');
    return { diagnostics, file };
  }

  /**
   * Validates a script and, if it has no errors, builds and starts it
   * (RT-015, CLI-002). It runs until `close`. A worker of a service that runs
   * on several starts only the listeners its number calls for (`worker` in
   * `StartOptions`).
   *
   * @throws BuildError if a component cannot be built, or Error if a listener
   *   cannot start, the worker is not one of its count, or the runtime
   *   already runs a service.
   */
  async start(script: string, options: StartOptions = {}): Promise<StartResult> {
    if (this.processor !== undefined || this.invoking) {
      throw new Error('The runtime is already running a service');
    }
    const worker = options.worker ?? { number: 1, count: 1 };
    const { number, count } = worker;
    if (!Number.isInteger(count) || count < 1 || !Number.isInteger(number) || number < 1 || number > count) {
      throw new Error(
        `Worker ${String(number)} of ${String(count)} is not a worker: it is numbered from 1 to the count`,
      );
    }
    if (options.debug !== undefined && count !== 1) {
      throw new Error(`A service runs in debug mode in one process, not in ${String(count)} workers`);
    }
    // A distribution that can't debug refuses before anything starts.
    const debugSession = options.debug === undefined ? undefined : this.serviceLocator.debug();
    const log = withWorker(this.log, worker);

    // Which distribution runs the service, and its version (DIST-004), first,
    // so that the log of a script that doesn't start names them too.
    const { name, version } = this.distribution;
    log.info('The service is starting', { distribution: name, version, script });

    // Parse and validate. A script with errors has no service model.
    const { diagnostics, model } = await this.validate(script, options);
    if (model === null) {
      return { diagnostics, service: null };
    }

    // Start the telemetry before the build, so that what components do while
    // they are built is traced too (FW-017). A provider that can't start, such
    // as for a switch that isn't true or false, stops the service starting.
    try {
      await this.startTelemetry(model, { worker });
    } catch (error) {
      await this.serviceLocator.close();
      throw error;
    }

    // Build the instances. The root block, `Service`, must give an IService,
    // since that is what the Processor runs (CORE-038). They are built in a
    // session, so that the listeners' instances can be told by their blocks.
    const builder = new Builder(this.serviceLocator, this.env, this.read, rootOf(script, options));
    const session = await builder.session(model);
    this.build = session;
    let service: unknown;
    try {
      service = await session.instance(model);
    } catch (error) {
      // What was logged and traced while it was built is delivered, as when
      // a listener can't start.
      await session.close();
      await this.serviceLocator.close();
      throw error;
    }
    if (!isService(service)) {
      await session.close();
      await this.serviceLocator.close();
      const { rootType } = this.serviceLocator.wiring;
      throw new Error(
        isApp(service)
          ? `The root type '${rootType}' is an app, which runs once for each command line: invoke runs it, not start`
          : `The root type '${rootType}' does not implement IService`,
      );
    }

    // In debug mode, the debug session starts before the listeners, and waits
    // for a debugger to set its breakpoints if asked to, so that no event goes
    // past one (DBG-012).
    if (debugSession !== undefined && options.debug !== undefined) {
      try {
        await this.startDebugging(debugSession, model, session, options.debug, log);
      } catch (error) {
        await session.close();
        await this.serviceLocator.close();
        throw error;
      }
    }

    // The first worker starts every listener, and each other one only the
    // listeners that run in every worker, so that a listener that acts on
    // what every process sees, such as a timetable, acts once.
    let starts: (listener: IListener) => boolean = () => true;
    if (number > 1) {
      const everywhere = new Set<unknown>();
      for (const node of listenerNodes(model)) {
        if (this.workersOf(node) === 'all') {
          everywhere.add(await session.instance(node));
        }
      }
      starts = (listener) => everywhere.has(listener);
    }

    // Start the listeners, which start their executions in the store the
    // components were given. If one fails, the log is still flushed.
    const processor = new Processor(service, log, this.serviceLocator.context);
    try {
      await processor.start(starts);
    } catch (error) {
      await this.stopDebugging();
      await this.serviceLocator.close();
      throw error;
    }
    this.processor = processor;

    return { diagnostics, service };
  }

  /**
   * Validates the script of an app and, if it has no errors, builds it and
   * runs it once, for one command line (CORE-052, CLI-002): the app reads the
   * line, runs the command it names, and writes to the invocation's streams.
   * Once the run has ended, the app's connectors are closed (CONN-005). `close`
   * then flushes the shared services, such as the log.
   *
   * @throws BuildError if a component cannot be built, or Error if the root
   *   is not an app, or the runtime already runs a service or an app.
   */
  async invoke(script: string, invocation: Invocation, options: InvokeOptions = {}): Promise<InvokeResult> {
    if (this.processor !== undefined || this.invoking) {
      throw new Error('The runtime is already running a service');
    }
    // A distribution that can't debug refuses before anything runs.
    const debugSession = options.debug === undefined ? undefined : this.serviceLocator.debug();
    const log = this.log;
    const { name, version } = this.distribution;
    this.invoking = true;
    try {
      log.info('The app is starting', { distribution: name, version, script });
      const { diagnostics, model } = await this.validate(script, options);
      options.validated?.(diagnostics);
      if (model === null) {
        return { diagnostics, exitCode: null };
      }
      // Telemetry starts before the build, so that what components do while
      // they are built is traced too (FW-017).
      await this.startTelemetry(model, { worker: { number: 1, count: 1 } });
      const builder = new Builder(this.serviceLocator, this.env, this.read, rootOf(script, options));
      let session: IBuildSession;
      try {
        session = await builder.session(model);
      } catch (error) {
        // A line that runs no command, such as `--help`, doesn't need what
        // the commands do (CLI-016).
        if (error instanceof ConfigError && answersWithoutCommand(invocation.args)) {
          return { diagnostics, exitCode: await this.answerWithoutConfig(builder, model, invocation, error) };
        }
        throw error;
      }
      this.build = session;
      let app: unknown;
      try {
        app = await session.instance(model);
      } catch (error) {
        await session.close();
        throw error;
      }
      if (!isApp(app)) {
        await session.close();
        const { rootType } = this.serviceLocator.wiring;
        throw new Error(
          isService(app)
            ? `The root type '${rootType}' is a service, which runs until it is stopped: start runs it, not invoke`
            : `The root type '${rootType}' does not implement IApp`,
        );
      }
      try {
        // In debug mode, the session starts before the line is read, and
        // waits for a debugger to set its breakpoints if asked to (DBG-012).
        if (debugSession !== undefined && options.debug !== undefined) {
          await this.startDebugging(debugSession, model, session, options.debug, log);
        }
        const exitCode = await app.run(listenerContext(app, this.serviceLocator.context), invocation);
        return { diagnostics, exitCode };
      } finally {
        await this.stopDebugging();
        await closeConnectors(app, log);
      }
    } finally {
      this.invoking = false;
    }
  }

  // Answers a line that runs no command, such as `--help`, for an app whose
  // Config can't be evaluated (CLI-016): with what the line reads, the app's
  // options, outputs and commands, built with the keys of the Config that
  // can be evaluated, and without its definitions and its Logger, which only
  // a command uses. No debug session starts, since nothing runs. If the app
  // can't be built so, as when a value of it evaluated at instantiation may
  // read a key left out, the line fails with the error of the whole build,
  // `failure`.
  private async answerWithoutConfig(
    builder: Builder,
    model: ServiceModelNode,
    invocation: Invocation,
    failure: ConfigError,
  ): Promise<number> {
    const children: ServiceModelNode['children'] = {};
    for (const [name, child] of Object.entries(model.children)) {
      if (Array.isArray(child)) {
        children[name] = child.filter((each) => !LEFT_OUT.has(each.kind));
      } else if (!LEFT_OUT.has(child.kind)) {
        children[name] = child;
      }
    }
    const lean: ServiceModelNode = { ...model, children };
    let session: IBuildSession;
    try {
      session = await builder.session(lean, { partialConfig: true });
    } catch {
      throw failure;
    }
    this.build = session;
    try {
      const app = await session.instance(lean);
      if (!isApp(app)) {
        throw failure;
      }
      this.log.debug('The app answers a line that runs no command without its whole Config', {
        error: failure.message,
      });
      return await app.run(listenerContext(app, this.serviceLocator.context), invocation);
    } catch {
      throw failure;
    } finally {
      await session.close();
    }
  }

  /**
   * Runs the tests of a path (CLI-004): the test files of a directory, at any
   * depth, or one test file. Each test file, `*.test.tess`, is checked as part of its script (`script` in
   * `TestOptions`), as if its `TestSuite` were a block of the script's root,
   * and each of its tests is built on its own, with its mocks
   * in place of the script's definitions, every other connector and model
   * replaced by one that refuses every call, and the environment its file
   * gives as the only one the script's placeholders read. No listener is
   * started. The app log of each test is recorded, for its report. Files are
   * named relative to the working directory if the path is relative, and in
   * full otherwise.
   *
   * @throws Error if the distribution has no tests, the runtime runs a
   *   service, or the path doesn't exist, or is neither a directory nor a
   *   test file.
   */
  async test(path: string, options: TestOptions = {}): Promise<TestRunResult> {
    if (this.processor !== undefined) {
      throw new Error('The runtime is already running a service');
    }
    const { manifests, engines, rootType, testRootType, process: processValues } = this.serviceLocator.wiring;
    if (testRootType === undefined) {
      throw new Error('The distribution has no tests: its service definition names no testRoot');
    }
    // A distribution that can't debug refuses before anything runs.
    const debugSession = options.debug === undefined ? undefined : this.serviceLocator.debug();
    const finder = new TestFileFinder(this.dsl(), {
      ...(options.root === undefined ? {} : { root: options.root }),
      ...(options.script === undefined ? {} : { script: options.script }),
    });
    // The files in the form the path was given in: relative to the working
    // directory for a relative path, as validate names a script's files, so
    // that their problems name them so too.
    const named = (file: string) => (isAbsolute(path) ? file : relative(process.cwd(), file));
    const selected = (await finder.select(path)).map((each) => ({
      ...each,
      file: named(each.file),
      scripts: each.scripts.map(named),
    }));

    const dsl = new Dsl({
      read: this.read,
      manifests,
      engines,
      rootType,
      attachType: testRootType,
      ...(processValues === undefined ? {} : { process: processValues.schema }),
    });
    // Every test file is checked against its scripts before any test runs,
    // so that a debug session knows every place a breakpoint can go.
    const validated = new Map<string, DslResult>();
    const diagnostics: DslResult['diagnostics'] = [];
    const checked: CheckedFile[] = [];
    for (const { file, scripts, problem } of selected) {
      if (problem !== undefined) {
        checked.push({ result: { file, problems: [problem], tests: [] } });
        continue;
      }
      for (const script of scripts) {
        // Each script alone first, so that its problems are reported once,
        // and a script with errors runs no tests.
        let base = validated.get(script);
        if (base === undefined) {
          base = await this.validate(script, options);
          validated.set(script, base);
          diagnostics.push(...base.diagnostics);
        }
        const each = await this.checkFile(dsl, file, script, base, testRootType, options);
        if (each !== undefined) {
          checked.push(each);
        }
      }
    }
    if (debugSession !== undefined && options.debug !== undefined) {
      await this.debugTests(debugSession, checked, options.debug);
    }
    const files: FileResult[] = [];
    try {
      for (const { result, run } of checked) {
        if (run === undefined) {
          files.push(result);
          continue;
        }
        const tests: TestResult[] = [];
        for (const test of run.tests) {
          tests.push(this.testsEnded ? notRun(test) : await this.runTest(run.plan, test, run.root));
        }
        files.push({ ...result, tests });
      }
    } finally {
      await this.stopDebugging();
    }
    return { diagnostics, files };
  }

  // Starts the debug session of a run of tests (DBG-008), with the places of
  // every test file and of its scripts, the config and the secrets of the
  // test that runs, and a stop that ends the run, waiting for a debugger if
  // asked to.
  private async debugTests(
    session: IDebuggerProvider,
    checked: readonly CheckedFile[],
    options: DebugOptions,
  ): Promise<void> {
    const build = () => this.testBuild;
    const { name, version } = this.distribution;
    const service: DebugService = {
      places: checked.flatMap(({ run }) => (run === undefined ? [] : debugPlaces(run.model))),
      engines: this.serviceLocator.wiring.engines,
      get config() {
        return build()?.config ?? {};
      },
      get secrets() {
        return build()?.secrets ?? [];
      },
      options,
      versions: { distribution: { name, version }, runtime: RUNTIME_VERSION },
      stop: () => {
        this.testsEnded = true;
        return this.stopDebugging();
      },
    };
    // Kept from now, so that closing the runtime while the session waits for
    // a debugger stops it, which ends the wait.
    this.debugSession = session;
    this.testsEnded = false;
    try {
      await session.start(service, this.log);
    } catch (error) {
      this.debugSession = undefined;
      throw error;
    }
  }

  // A test file, attached to a script, so that the problems that are new are
  // its own. Nothing if --only names none of its tests.
  private async checkFile(
    dsl: Dsl,
    file: string,
    script: string,
    base: DslResult,
    testRootType: string,
    options: TestOptions,
  ): Promise<CheckedFile | undefined> {
    if (base.model === null) {
      return { result: { file, script, problems: ['Not run: its script has errors'], tests: [] } };
    }
    const root = rootOf(script, options);
    const known = new Set(base.diagnostics.map(String));
    const { diagnostics, model } = await dsl.process(script, { projectRoot: root, attach: [file] });
    const own = diagnostics.filter((diagnostic) => !known.has(String(diagnostic)));
    const warnings = own.filter(({ severity }) => severity !== 'error').map(String);
    if (model === null) {
      return {
        result: {
          file,
          script,
          problems: own.filter(({ severity }) => severity === 'error').map(String),
          warnings,
          tests: [],
        },
      };
    }
    const plan = planTests(model, testRootType);
    // A test runs if --only names it, or a suite that holds it.
    const only = options.only;
    const chosen = plan.tests.filter(
      ({ id, suites }) => only === undefined || only.includes(id) || suites.some((suite) => only.includes(suite.id)),
    );
    if (chosen.length === 0 && only !== undefined) {
      return undefined;
    }
    return {
      result: { file, script, description: plan.description, problems: [], warnings, tests: [] },
      run: { plan, tests: chosen, root, model },
    };
  }

  /**
   * Stops the service that started, if any, letting requests in flight finish,
   * then flushes the shared services, such as the log.
   */
  async close(): Promise<void> {
    // The debug session stops first, so that the executions paused in it go
    // on, and the listeners can finish them.
    await this.stopDebugging();
    if (this.processor !== undefined) {
      await this.processor.stop();
      this.processor = undefined;
    }
    await this.serviceLocator.close();
  }

  // Starts the debug session of a service or an app that runs in debug mode
  // (DBG-008), for its model, with the config and secrets of its build.
  private async startDebugging(
    debugSession: IDebuggerProvider,
    model: ServiceModelNode,
    session: IBuildSession,
    debug: DebugStartOptions,
    log: ILogger,
  ): Promise<void> {
    const { stop, ...debugOptions } = debug;
    const { name, version } = this.distribution;
    // Kept from now, so that closing the runtime while the session waits for
    // a debugger stops it, which ends the wait.
    this.debugSession = debugSession;
    try {
      await debugSession.start(
        {
          places: debugPlaces(model),
          engines: this.serviceLocator.wiring.engines,
          config: session.config,
          secrets: session.secrets,
          options: debugOptions,
          versions: {
            service: { name: textOf(model, 'name'), version: textOf(model, 'version') },
            distribution: { name, version },
            runtime: RUNTIME_VERSION,
          },
          stop: stop ?? (() => this.close()),
        },
        log,
      );
    } catch (error) {
      this.debugSession = undefined;
      throw error;
    }
  }

  // Stops the debug session of a service or an app in debug mode, once.
  private async stopDebugging(): Promise<void> {
    const session = this.debugSession;
    this.debugSession = undefined;
    await session?.stop();
  }

  // Builds what one test uses, with its mocks in place and its environment,
  // runs it, and records its app log. Only what the test reaches is built,
  // so that a definition it doesn't use can't fail it. A test the DSL found
  // nothing wrong with, but whose plan did, such as a step its workflow
  // doesn't have, doesn't run.
  private async runTest(plan: Plan, test: PlannedTest, root: string): Promise<TestResult> {
    const about = { id: test.id, description: test.description, source: test.source, suites: test.suites };
    if (test.problems.length > 0) {
      return { ...about, failures: test.problems.map((message) => ({ message, source: test.source })), log: [] };
    }
    const logger = this.serviceLocator.getService('Logger') as AppLogger;
    const recorder = new LogRecorder();
    logger.configureAppLog({ level: 'trace', sinks: [recorder] });
    let session: IBuildSession | undefined;
    try {
      let instance: unknown;
      const mocks: unknown[] = [];
      try {
        // Telemetry is on, through a handle that exports nothing, so that
        // the values the script names for its spans are evaluated, and one
        // that fails, fails the test (TEST-016).
        session = await new Builder(this.serviceLocator, test.env, this.read, root).session(plan.service, {
          substitutes: test.substitutes,
          given: { fixtures: test.fixtures },
          process: test.process,
          telemetry: new RecordingTelemetry(),
          // The recorder receives every event, so that a block's log level
          // doesn't hide a traced value that failed (TEST-016).
          subscribers: [recorder],
        });
        this.testBuild = session;
        instance = await session.instance(test.node);
        // A command runs inside its app, which joins it when it is built
        // (APP-017).
        if (test.root !== undefined) {
          await session.instance(test.root);
        }
        for (const node of test.mocks) {
          mocks.push(await session.instance(node));
        }
      } catch (error) {
        await logger.flush();
        const message = `The service can't be built for the test: ${messageOf(error)}`;
        return { ...about, failures: [{ message, source: test.source }], log: recorder.getRecords() };
      }
      // Each mock learns the type of what it replaces, such as the response
      // its connector type declares.
      test.mocks.forEach((node, index) => {
        const mock = mocks[index];
        const target = test.replaced.get(node);
        if (isMock(mock) && target !== undefined) {
          mock.replaces?.(this.serviceLocator.getType(target.type));
        }
      });
      // A listener calls the service's workflows by id: each is built when
      // it is first called. The builds run one after another, since a
      // listener may ask for several at once, as GraphQL does for the fields
      // of one request, and a build that started before another ends would
      // find what that one builds, such as the same workflow or a definition
      // both use, unfinished, as if it depended on itself. A build that
      // fails doesn't stop those after it.
      const built = session;
      let building: Promise<unknown> = Promise.resolve();
      const source = {
        getConfig: () => built.config,
        getWorkflow: async (id: string) => {
          const node = plan.workflows.get(id);
          if (node === undefined) {
            throw new Error(`The service has no workflow or agent '${id}'`);
          }
          const instance = building.then(() => built.instance(node));
          building = instance.catch(() => undefined);
          return (await instance) as IWorkflow;
        },
      };
      const failures = await (instance as Test).run({
        listener: listenerContext(source, this.serviceLocator.context),
        mocks: mocks.filter(isMock),
        fixtures: built.value('fixtures'),
      });
      await logger.flush();
      return { ...about, failures: [...failures, ...recorder.tracedFailures()], log: recorder.getRecords() };
    } finally {
      // What is still on its way goes to the recorder, before the app log is
      // the distribution's again.
      await logger.flush();
      logger.configureAppLog({});
      this.testBuild = undefined;
      await session?.close();
    }
  }

  /**
   * The listeners of a script, by the service model `validate` gives, each
   * with whether it runs in every worker of a service that runs on several,
   * as its type declares, in the order the script writes them. Nothing is
   * built.
   */
  listeners(model: ServiceModelNode): ListenerWorkers[] {
    return listenerNodes(model).map((node) => ({ id: node.id, type: node.type, workers: this.workersOf(node) }));
  }

  /**
   * The type of the root block of the distribution's scripts, and its kind,
   * as its manifest declares it, such as `Service` of kind `service`, or `App`
   * of kind `app` (CORE-023). Read without building anything, so that a
   * command can tell how to run a script before it does.
   */
  get rootType(): RootType {
    const type = this.serviceLocator.wiring.rootType;
    return { type, kind: this.serviceLocator.getType(type).kind };
  }

  /** The system log, which the distribution's `Logger` shared service writes. */
  get log(): ILogger {
    return this.serviceLocator.getService('Logger') as ILogger;
  }

  /**
   * The shared service the distribution names under `telemetry`, which its
   * components record their telemetry through (CORE-047). Undefined for a
   * distribution without one.
   */
  get telemetry(): ITelemetryProvider | undefined {
    return this.serviceLocator.telemetry;
  }

  /**
   * The shared service the distribution names under `debugger`, the debug
   * session of a service run in debug mode (CORE-050). Undefined for a
   * distribution that can't debug scripts.
   */
  get debugger(): IDebuggerProvider | undefined {
    return this.serviceLocator.debugger;
  }

  /**
   * Starts the distribution's telemetry provider, if it has one, for the
   * service of a validated script (FW-017): with its name and version, from
   * the `name` and `version` of its root block if they are given as text,
   * the distribution, the process it runs in, and the values of the
   * script's secrets, read as the build reads them, which the provider masks
   * in what it records on a span (NFR-002), and the session of the code
   * running now, which it gives each span (OBS-017). `start` calls it for the
   * worker it runs in. The primary of a service on several workers calls it
   * for its own records, since it builds nothing. `close` flushes it.
   *
   * @throws Error from the provider, if it cannot start.
   */
  async startTelemetry(model: ServiceModelNode, process: { worker: Worker } | { primary: true }): Promise<void> {
    const telemetry = this.serviceLocator.telemetry;
    if (telemetry === undefined) {
      return;
    }
    const { name, version } = this.distribution;
    // The secrets of the build, read when the provider records, since the
    // build starts after the provider, and reads them as it goes (NFR-002).
    const build = () => this.build;
    const { context } = this.serviceLocator;
    const service: TelemetryService = {
      name: textOf(model, 'name'),
      version: textOf(model, 'version'),
      distribution: { name, version },
      get secrets() {
        return build()?.secrets ?? [];
      },
      // The session of the code that starts a span, which the provider gives
      // it (OBS-017).
      session: () => context.session(),
      ...('worker' in process ? { worker: process.worker } : { primary: true }),
    };
    const log = 'worker' in process ? withWorker(this.log, process.worker) : this.log;
    await telemetry.start(service, log);
    this.warnOfValues(telemetry, model, log);
  }

  // A provider that can't capture, such as a distribution's own that
  // predates it, records none of the values the operator captures or the
  // script names for its spans, rather than record them unmasked (OBS-013,
  // OBS-014): said once, at start, while telemetry is on and they are asked
  // for.
  private warnOfValues(telemetry: ITelemetryProvider, model: ServiceModelNode, log: ILogger): void {
    const handle = telemetry.forComponent({ type: model.type });
    if (!handle.enabled || handle.captures !== undefined) {
      return;
    }
    const asked = [
      ...((this.env.TESSERE_TELEMETRY_CAPTURE ?? '').trim() === '' ? [] : ['TESSERE_TELEMETRY_CAPTURE']),
      ...(hasTelemetry(model) ? [TELEMETRY] : []),
    ];
    if (asked.length > 0) {
      log.warn(
        "The telemetry provider can't record the values of events, so spans hold none of those the operator captures or the script names in Telemetry",
        { asked },
      );
    }
  }

  // Whether a listener runs in every worker, as its type declares, or in one.
  private workersOf(node: ServiceModelNode): 'all' | 'one' {
    return this.serviceLocator.getType(node.type).workers ?? 'one';
  }

  private dsl(): Dsl {
    const { manifests, engines, rootType, process: processValues } = this.serviceLocator.wiring;
    return new Dsl({
      read: this.read,
      manifests,
      engines,
      rootType,
      ...(processValues === undefined ? {} : { process: processValues.schema }),
    });
  }
}
