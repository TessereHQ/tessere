import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { ILogger, IProject } from '@tessere/core';
import { Dsl } from '@tessere/dsl';
import type { DslResult, SourceReader } from '@tessere/dsl';
import { Builder, Processor, ServiceLocator } from '@tessere/framework';
import type { Environment } from '@tessere/framework';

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
 * The runtime engine (section 5.1). It ties the other packages together:
 *
 * 1. `create` sets up the framework's service locator from a distribution's
 *    `services.yaml`: the component packages and shared services it lists.
 * 2. `validate` has the DSL component parse a script and check it against the
 *    distribution's manifests, which gives a service model. `bundle` also
 *    bundles it into one file.
 * 3. `start` has the framework's `Builder` turn the service model into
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
    private readonly serviceLocator: ServiceLocator,
    private readonly env: Environment,
    private readonly read: SourceReader,
  ) {}

  /**
   * Creates a runtime for a distribution.
   *
   * @param servicesFile The path of the distribution's service definition. The
   *   Standard Distribution's is `@tessere/runtime/services.yaml`.
   */
  static async create(servicesFile: string, options: RuntimeOptions = {}): Promise<Runtime> {
    const env = options.env ?? process.env;
    const serviceLocator = await ServiceLocator.create(servicesFile, env);

    return new Runtime(serviceLocator, env, options.read ?? ((path) => readFile(path, 'utf8')));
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

  private dsl(): Dsl {
    const { manifests, engines, rootType } = this.serviceLocator.wiring;
    return new Dsl({ read: this.read, manifests, engines, rootType });
  }

  private logger(): ILogger {
    return this.serviceLocator.getService('Logger') as ILogger;
  }
}
