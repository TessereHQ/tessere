import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { ILogger, ILogSink, IProject, IWorkflow } from '@tessere/core';
import { Dsl } from '@tessere/dsl';
import type { DslResult, SourceReader } from '@tessere/dsl';
import { isMock, LogRecorder, planTests } from '@tessere/test';
import type { FileResult, Plan, PlannedTest, Test, TestResult } from '@tessere/test';
import { Builder } from './Builder';
import type { IBuildSession } from './Builder';
import type { Distribution } from './Distribution';
import type { Environment } from './IServiceLocator';
import { listenerContext, Processor } from './Processor';
import { ServiceLocator } from './ServiceLocator';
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
  /** The project that started. Null if the script has errors. */
  project: IProject | null;
  /** The diagnostics from parsing and validating the script. */
  diagnostics: DslResult['diagnostics'];
};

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

// The logger's app log, which a test records itself (LOG-028).
type AppLogger = {
  configureAppLog(settings: { level?: string; sinks?: readonly ILogSink[] }): void;
  flush(): Promise<void>;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProject(value: unknown): value is IProject {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const project = value as Partial<IProject>;
  return (
    typeof project.getListeners === 'function' &&
    typeof project.getWorkflow === 'function' &&
    typeof project.getConfig === 'function'
  );
}

/**
 * The runtime engine (section 4.8), which the `tessere` command of every
 * distribution runs. It ties the other packages together:
 *
 * 1. `create` sets up the service locator from a distribution's
 *    `services.yaml`: the component packages and shared services it lists.
 * 2. `validate` has the DSL component parse a script and check it against the
 *    distribution's manifests, which gives a service model. `bundle` also
 *    bundles it into one file.
 * 3. `start` has the `Builder` turn the service model into
 *    instances, and its `Processor` start the project's listeners.
 * 4. `close` stops them again, and flushes the shared services.
 *
 * A runtime runs one service at a time, since the service uses the runtime's
 * shared services, such as the logger.
 */
export class Runtime {
  // Runs the service that started, until `close`.
  private processor: Processor | undefined;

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
   * (RT-015, CLI-002). It runs until `close`.
   *
   * @throws BuildError if a component cannot be built, or Error if a listener
   *   cannot start or the runtime already runs a service.
   */
  async start(script: string, options: ScriptOptions = {}): Promise<StartResult> {
    if (this.processor !== undefined) {
      throw new Error('The runtime is already running a service');
    }

    // Which distribution runs the service, and its version (DIST-004), first,
    // so that the log of a script that doesn't start names them too.
    const { name, version } = this.distribution;
    this.logger().info('The service is starting', { distribution: name, version, script });

    // Parse and validate. A script with errors has no service model.
    const { diagnostics, model } = await this.validate(script, options);
    if (model === null) {
      return { diagnostics, project: null };
    }

    // Build the instances. The root block, `Project`, must give an IProject,
    // since that is what the Processor runs (CORE-038).
    const project = await new Builder(this.serviceLocator, this.env, this.read, rootOf(script, options)).build(model);
    if (!isProject(project)) {
      throw new Error(`The root type '${this.serviceLocator.wiring.rootType}' does not implement IProject`);
    }

    // Start the listeners, which start their executions in the store the
    // components were given. If one fails, the log is still flushed.
    const processor = new Processor(project, this.logger(), this.serviceLocator.context);
    try {
      await processor.start();
    } catch (error) {
      await this.serviceLocator.close();
      throw error;
    }
    this.processor = processor;

    return { diagnostics, project };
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
    const checked = new Map<string, DslResult>();
    const diagnostics: DslResult['diagnostics'] = [];
    const files: FileResult[] = [];
    for (const { file, scripts, problem } of selected) {
      if (problem !== undefined) {
        files.push({ file, problems: [problem], tests: [] });
        continue;
      }
      for (const script of scripts) {
        // Each script alone first, so that its problems are reported once,
        // and a script with errors runs no tests.
        let base = checked.get(script);
        if (base === undefined) {
          base = await this.validate(script, options);
          checked.set(script, base);
          diagnostics.push(...base.diagnostics);
        }
        const result = await this.testFile(dsl, file, script, base, testRootType, options);
        if (result !== undefined) {
          files.push(result);
        }
      }
    }
    return { diagnostics, files };
  }

  // A test file, attached to a script, so that the problems that are new are
  // its own. Nothing if --only names none of its tests.
  private async testFile(
    dsl: Dsl,
    file: string,
    script: string,
    base: DslResult,
    testRootType: string,
    options: TestOptions,
  ): Promise<FileResult | undefined> {
    if (base.model === null) {
      return { file, script, problems: ['Not run: its script has errors'], tests: [] };
    }
    const root = rootOf(script, options);
    const known = new Set(base.diagnostics.map(String));
    const { diagnostics, model } = await dsl.process(script, { projectRoot: root, attach: [file] });
    const own = diagnostics.filter((diagnostic) => !known.has(String(diagnostic)));
    const warnings = own.filter(({ severity }) => severity !== 'error').map(String);
    if (model === null) {
      return {
        file,
        script,
        problems: own.filter(({ severity }) => severity === 'error').map(String),
        warnings,
        tests: [],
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
    const tests: TestResult[] = [];
    for (const test of chosen) {
      tests.push(await this.runTest(plan, test, root));
    }
    return { file, script, description: plan.description, problems: [], warnings, tests };
  }

  /**
   * Stops the service that started, if any, letting requests in flight finish,
   * then flushes the shared services, such as the log.
   */
  async close(): Promise<void> {
    if (this.processor !== undefined) {
      await this.processor.stop();
      this.processor = undefined;
    }
    await this.serviceLocator.close();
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
        session = await new Builder(this.serviceLocator, test.env, this.read, root).session(plan.project, {
          substitutes: test.substitutes,
          given: { fixtures: test.fixtures },
          process: test.process,
        });
        instance = await session.instance(test.node);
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
      // A listener calls the project's workflows by id: each is built when
      // it is first called.
      const built = session;
      const source = {
        getConfig: () => built.config,
        getWorkflow: async (id: string) => {
          const node = plan.workflows.get(id);
          if (node === undefined) {
            throw new Error(`The project has no workflow or agent '${id}'`);
          }
          return (await built.instance(node)) as IWorkflow;
        },
      };
      const failures = await (instance as Test).run({
        listener: listenerContext(source, this.serviceLocator.context),
        mocks: mocks.filter(isMock),
      });
      await logger.flush();
      return { ...about, failures, log: recorder.getRecords() };
    } finally {
      // What is still on its way goes to the recorder, before the app log is
      // the distribution's again.
      await logger.flush();
      logger.configureAppLog({});
      await session?.close();
    }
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

  private logger(): ILogger {
    return this.serviceLocator.getService('Logger') as ILogger;
  }
}
