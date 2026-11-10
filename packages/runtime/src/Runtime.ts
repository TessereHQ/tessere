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
  /** Reads a script file. Defaults to reading it from disk. */
  read?: SourceReader;
};

/** A service that started. */
export interface IRunningService {
  readonly project: IProject;
  /** Stops the listeners, then flushes the shared services, such as the log. */
  stop(): Promise<void>;
}

export type StartResult = {
  diagnostics: DslResult['diagnostics'];
  /** Null if the script has errors. */
  service: IRunningService | null;
};

function isProject(value: unknown): value is IProject {
  if (typeof value !== 'object' || value === null) return false;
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
 */
export class Runtime {
  private constructor(
    private readonly locator: ServiceLocator,
    private readonly env: Environment,
    private readonly read: SourceReader,
  ) {}

  /**
   * Creates a runtime for a distribution.
   *
   * @param services The path of the distribution's service definition. The
   *   Standard Distribution's is `@tessere/runtime/services.yaml`.
   */
  static async create(
    services: string,
    options: RuntimeOptions = {},
  ): Promise<Runtime> {
    const env = options.env ?? process.env;
    return new Runtime(
      await ServiceLocator.create(services, env),
      env,
      options.read ?? ((path) => readFile(path, 'utf8')),
    );
  }

  /** Parses and validates a script (CLI-001). */
  validate(script: string): Promise<DslResult> {
    const { manifests, engines, rootType } = this.locator.wiring;
    return new Dsl({
      read: this.read,
      manifests,
      engines,
      rootType,
    }).process(script);
  }

  /**
   * Validates a script and, if it has no errors, builds and starts it
   * (RT-015, CLI-002).
   *
   * @throws BuildError if a component cannot be built, or Error if a listener
   *   cannot start.
   */
  async start(script: string): Promise<StartResult> {
    // Parse and validate. A script with errors has no service model.
    const { diagnostics, model } = await this.validate(script);
    if (model === null) return { diagnostics, service: null };

    // Build the instances. The root block, `Project`, must give an IProject,
    // since that is what the Processor runs (CORE-038).
    const project = await new Builder(this.locator, this.env).build(model);
    if (!isProject(project)) {
      throw new Error(
        `The root type '${this.locator.wiring.rootType}' does not implement IProject`,
      );
    }
    // Start the listeners. If one fails, the log is still flushed.
    const processor = new Processor(project, this.logger());
    try {
      await processor.start();
    } catch (error) {
      await this.locator.close();
      throw error;
    }
    return {
      diagnostics,
      service: {
        project,
        stop: async () => {
          await processor.stop();
          await this.locator.close();
        },
      },
    };
  }

  /** Flushes the shared services, such as the log. */
  close(): Promise<void> {
    return this.locator.close();
  }

  private logger(): ILogger {
    return this.locator.getService('Logger') as ILogger;
  }
}
