import { join } from 'node:path';
import type {
  IEventEmitter,
  ILogSink,
  IProject,
  ITelemetry,
  ITelemetryProvider,
  TelemetryComponent,
} from '@tessere/core';
import { NOOP_TELEMETRY } from '@tessere/core';
import { Logger } from '@tessere/logger';
import { readManifest, readPackage } from '@tessere/manifest';
import type { ManifestType } from '@tessere/manifest';
import { declarationsOf, EventEmitter, ExecutionContextStore, Processor } from '@tessere/runtime';
import type { Environment } from '@tessere/runtime';
import { ConsoleSink } from '@tessere/sink-console';
import type { ConsoleSinkFormat } from '@tessere/sink-console';

/** What a service is created with (FW-013). */
export type ServiceOptions = {
  /**
   * The component packages that the service's components come from, such as
   * `@tessere/listener-http`, as a distribution's service definition lists
   * them (CORE-022). The service reads their manifests, without loading
   * their code, for the events each type declares.
   */
  components: readonly string[];
  /**
   * A file the packages are found from, as Node.js finds packages for a file
   * there, such as `import.meta.filename`. Undefined for the main script.
   */
  from?: string | undefined;
  /** Where `LOG_LEVEL` and `LOG_FORMAT` are read. Undefined for `process.env`. */
  env?: Environment | undefined;
  /**
   * The system log's sinks, which the app log goes to as well (LOG-027).
   * Undefined for the Standard Distribution's: one console sink on stdout, in
   * the format `LOG_FORMAT` names (RT-016).
   */
  sinks?: readonly ILogSink[] | undefined;
  /**
   * What the components record their telemetry through, as a distribution's
   * service definition names it under `telemetry` (CORE-047), such as
   * `@tessere/telemetry-otel`'s `OpenTelemetry`. The service starts it with
   * the project, and flushes it when the project stops. Undefined for none:
   * each component's handle then records nothing.
   */
  telemetry?: ITelemetryProvider | undefined;
};

/**
 * A Tessere service wired up in TypeScript (FW-009, FW-013): what a
 * distribution gives the components of a script, for components created with
 * `new`. It holds the service's executions and its logger, gives each
 * component the emitter of its events, and starts and stops a project.
 */
export class Service {
  /** The executions of the service, which components take as `$context` (EXC-002). */
  readonly context = new ExecutionContextStore();
  /**
   * The logger, which components take as `@Logger`. It writes the system log,
   * and the app log from the events the components emit (LOG-026).
   */
  readonly logger: Logger;
  /** What the components record their telemetry through. Undefined for none. */
  readonly telemetry: ITelemetryProvider | undefined;
  // The project the service runs, and what runs it.
  private running: { project: IProject; processor: Processor } | undefined;

  private constructor(
    private readonly types: ReadonlyMap<string, ManifestType>,
    private readonly packages: ReadonlyMap<string, NonNullable<TelemetryComponent['package']>>,
    sinks: readonly ILogSink[] | undefined,
    env: Environment,
    telemetry: ITelemetryProvider | undefined,
  ) {
    this.telemetry = telemetry;
    this.context.useTelemetry(telemetry);
    // As the Standard Distribution's services.yaml wires them. The console
    // sink checks the format, and the logger the level.
    this.logger = new Logger(
      env.LOG_LEVEL,
      this.context,
      sinks ?? [
        new ConsoleSink(
          'Writes the system log to stdout.',
          true,
          'stdout',
          env.LOG_FORMAT as ConsoleSinkFormat | undefined,
        ),
      ],
    );
  }

  /**
   * Creates a service from the manifests of its component packages.
   *
   * @throws Error if a package cannot be found or has no manifest, two
   *   packages provide the same type (CORE-022), or the logger's settings in
   *   the environment are not valid.
   */
  static async create(options: ServiceOptions): Promise<Service> {
    const from = options.from ?? process.argv[1] ?? join(process.cwd(), 'index.js');
    const types = new Map<string, ManifestType>();
    const owners = new Map<string, NonNullable<TelemetryComponent['package']>>();
    for (const component of options.components) {
      const manifest = await readManifest(component, from);
      const { version } = (await readPackage(component, from)).metadata;
      for (const [name, type] of Object.entries(manifest.types)) {
        const other = owners.get(name);
        if (other !== undefined) {
          throw new Error(`The packages '${other.name}' and '${component}' both provide the type '${name}' (CORE-022)`);
        }
        owners.set(name, { name: component, version });
        types.set(name, type);
      }
    }
    return new Service(types, owners, options.sinks, options.env ?? process.env, options.telemetry);
  }

  /**
   * The emitter of a component of a type, as a distribution's service locator
   * gives it as `$events` (FW-012): it accepts only the events the type's
   * manifest declares, each with the level and the message declared for it,
   * and delivers them to the logger, which writes them to the app log.
   *
   * @param type The type's name, such as `HttpListener`, or a qualified name
   *   for a nested type, such as `HttpListener/Route`.
   * @param id The component's id. Undefined for a component without one.
   * @param attributes The component's attributes, for a type that takes the
   *   level or the message of an event from one, as `LogStep` takes its
   *   level. A message that is a run-time value, as `LogStep`'s is, is not
   *   one of them: the component gives it when it emits the event.
   * @throws Error if none of the service's packages provides the type, the
   *   type declares no events, or an attribute an event needs is not given.
   */
  events(type: string, id?: string, attributes: Readonly<Record<string, unknown>> = {}): IEventEmitter {
    const declared = this.type(type);
    if (declared.events === undefined || Object.keys(declared.events).length === 0) {
      throw new Error(`The type '${type}' declares no events, so its components take no emitter`);
    }
    return new EventEmitter(type, id, declarationsOf(declared, attributes), [this.logger], this.context);
  }

  /**
   * The telemetry handle of a component of a type, as a distribution's
   * service locator gives it as `$telemetry` (FW-016): it names the
   * component's type, its id and its package in all it records. It records
   * nothing for a service without telemetry.
   *
   * @param type The type's name, such as `HttpConnector`, or a qualified
   *   name for a nested type.
   * @param id The component's id. Undefined for a component without one.
   * @throws Error if none of the service's packages provides the type.
   */
  telemetryOf(type: string, id?: string): ITelemetry {
    this.type(type);
    const [first = ''] = type.split('/');
    return this.telemetry?.forComponent({ type, id, package: this.packages.get(first) }) ?? NOOP_TELEMETRY;
  }

  /**
   * Starts the service's telemetry, if it has any, for the project, then the
   * project's listeners, which handle each event in an execution of
   * `context` (FW-005, EXC-003).
   *
   * @throws Error if the service already runs a project, or from the
   *   telemetry or a listener that cannot start, once the listeners started
   *   before it are stopped, and the log and the telemetry are delivered.
   */
  async start(project: IProject): Promise<void> {
    if (this.running !== undefined) {
      throw new Error(`The service already runs the project '${this.running.project.getTitle()}'`);
    }
    const processor = new Processor(project, this.logger, this.context);
    try {
      await this.telemetry?.start({ name: project.getTitle() }, this.logger);
      await processor.start();
    } catch (error) {
      await this.flush();
      throw error;
    }
    this.running = { project, processor };
  }

  /**
   * Stops the project's listeners, letting the executions in flight finish
   * (LSN-002), closes its connectors (CONN-005), then delivers what the
   * logger still holds (LOG-012), and the telemetry, last. Without a project
   * running, it only delivers them.
   */
  async stop(): Promise<void> {
    const running = this.running;
    this.running = undefined;
    await running?.processor.stop();
    await this.flush();
  }

  // The log, then the telemetry, which what the log delivers may go through.
  private async flush(): Promise<void> {
    await this.logger.flush();
    await this.telemetry?.flush();
  }

  /**
   * Starts the project, and stops it on `SIGINT` or `SIGTERM`, such as
   * Ctrl+C, as `tessere run` does (FW-005). It keeps the process alive until
   * then, even when no listener holds anything open.
   *
   * @throws Error as `start` does.
   */
  async run(project: IProject): Promise<void> {
    await this.start(project);
    await new Promise<void>((resolve) => {
      const alive = setInterval(() => undefined, 2 ** 31 - 1);
      const stop = () => {
        clearInterval(alive);
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        resolve();
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    });
    await this.stop();
  }

  // A type by its name, or by its qualified name, found by walking down from
  // its top-level type, as the service locator finds it.
  private type(name: string): ManifestType {
    const [first = '', ...rest] = name.split('/');
    let type = this.types.get(first);
    for (const part of rest) {
      type = type?.types !== undefined && Object.hasOwn(type.types, part) ? type.types[part] : undefined;
    }
    if (type === undefined) {
      throw new Error(`None of the service's components provides the type '${name}': add its package to components`);
    }
    return type;
  }
}
