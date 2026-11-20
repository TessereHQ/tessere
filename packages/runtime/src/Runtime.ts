import { readFile } from 'node:fs/promises';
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

export type StartResult = {
  /** The project that started. Null if the script has errors. */
  project: IProject | null;
  /** The diagnostics from parsing and validating the script. */
  diagnostics: DslResult['diagnostics'];
};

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
 *    distribution's manifests, which gives a service model.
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
  validate(script: string): Promise<DslResult> {
    const { manifests, engines, rootType } = this.serviceLocator.wiring;
    return new Dsl({
      read: this.read,
      manifests,
      engines,
      rootType,
    }).process(script);
  }

  /**
   * Validates a script and, if it has no errors, builds and starts it
   * (RT-015, CLI-002). It runs until `close`.
   *
   * @throws BuildError if a component cannot be built, or Error if a listener
   *   cannot start or the runtime already runs a service.
   */
  async start(script: string): Promise<StartResult> {
    if (this.processor !== undefined) {
      throw new Error('The runtime is already running a service');
    }

    // Parse and validate. A script with errors has no service model.
    const { diagnostics, model } = await this.validate(script);
    if (model === null) {
      return { diagnostics, project: null };
    }

    // Build the instances. The root block, `Project`, must give an IProject,
    // since that is what the Processor runs (CORE-038).
    const project = await new Builder(this.serviceLocator, this.env, this.read).build(model);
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

  private logger(): ILogger {
    return this.serviceLocator.getService('Logger') as ILogger;
  }
}
