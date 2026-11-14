import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExpressionEngines, IEventSubscriber, IExpressionEngine } from '@tessere/core';
import { linkManifest, readManifest, selectorsOf, ValuesChecker } from '@tessere/manifest';
import type { Manifest, ManifestType } from '@tessere/manifest';
import { parse } from 'yaml';
import { declarationsOf, EventEmitter, eventProblems, isSubscriber } from './Events';
import type { Environment, Implementation, InstanceValues, IServiceLocator, ServiceWiring } from './IServiceLocator';

/**
 * A distribution's service definition, `services.yaml` (CORE-022 to CORE-024,
 * CORE-035). The Standard Distribution's ships with `@tessere/runtime`.
 */
export type ServiceDefinition = {
  /** The type of a script's root block, such as `Project`. */
  root: string;
  /** The component packages whose types scripts can use. */
  components: (string | { package: string; exclude?: string[] })[];
  /** Shared services by name, such as `Logger`: `class` is `<package>#<export>`. */
  services?: Record<string, { class: string; args?: unknown[] }>;
  /** The expression engines, by the indicator that selects them in a script. */
  expressions: { default: string; engines: Record<string, string> };
  /** The shared services that receive every event, as `@Name` (CORE-041). */
  events?: { subscribers?: string[] };
};

/** A component package: its manifest, and the module that implements it. */
export type ComponentPackage = {
  /** The package name, such as `@tessere/listener-http`. */
  name: string;
  manifest: Manifest;
  /** The package's exports, which include the classes its manifest names. */
  module: Readonly<Record<string, unknown>>;
};

/** What a service locator is configured with (FW-011). */
export type ServiceLocatorOptions = {
  /** The type of a script's root block, such as `Project`. */
  root: string;
  components: readonly ComponentPackage[];
  /** The shared services, by name, already created. */
  services?: Readonly<Record<string, unknown>>;
  engines: ExpressionEngines;
  /** What receives the events components emit, such as the logger (CORE-041). */
  subscribers?: readonly IEventSubscriber[];
};

type Module = Readonly<Record<string, unknown>>;

// A type and the package that provides it. A nested type, such as
// `HttpListener/Route`, belongs to the package of its top-level type.
type ResolvedType = {
  type: ManifestType;
  package: ComponentPackage;
};

// `%env(NAME)%` in a shared service's arguments.
const ENV = /^%env\(([A-Za-z_][A-Za-z0-9_-]*)\)%$/;

function isEngine(value: unknown): value is IExpressionEngine {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { check, compile } = value as Partial<IExpressionEngine>;
  return typeof check === 'function' && typeof compile === 'function';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Whether a property holds child blocks rather than data.
function isComponent(schema: ManifestType['schema'], name: string): boolean {
  const property = schema.properties?.[name];
  return selectorsOf(property) !== undefined || selectorsOf(property?.items) !== undefined;
}

// Loads one entry of the definition's `components`: the package's component
// manifest, without the types the entry excludes, and its JavaScript module,
// which exports the classes that implement the types.
async function loadComponent(file: string, entry: ServiceDefinition['components'][number]): Promise<ComponentPackage> {
  const { package: name, exclude = [] } = typeof entry === 'string' ? { package: entry } : entry;
  const manifest = await readManifest(name, file);

  // Drop the types the distribution excludes, such as a type that another
  // package also provides (CORE-022).
  for (const excluded of exclude) {
    if (!Object.hasOwn(manifest.types, excluded)) {
      throw new Error(`The package '${name}' has no type '${excluded}' to exclude`);
    }
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete manifest.types[excluded];
  }

  const entryPoint = createRequire(file).resolve(name);
  const module = (await import(pathToFileURL(entryPoint).href)) as Module;

  return { name, manifest, module };
}

// Creates the shared services a definition declares (CORE-024), each once and
// after the services its arguments name. In the arguments, `@Name` is another
// shared service, `%env(NAME)%` an environment variable, and anything else is
// passed as it is. An environment variable that is not set is passed as
// undefined, so that a service can default it, as the logger does for
// LOG_LEVEL.
async function createServices(
  definitions: NonNullable<ServiceDefinition['services']>,
  load: (specifier: string) => Promise<Module>,
  env: Environment,
): Promise<Record<string, unknown>> {
  const services = new Map<string, unknown>();
  const creating = new Set<string>();

  const argument = async (arg: unknown): Promise<unknown> => {
    if (Array.isArray(arg)) {
      const items: unknown[] = [];
      for (const item of arg) {
        items.push(await argument(item));
      }
      return items;
    }
    if (typeof arg !== 'string') {
      return arg;
    }
    const variable = ENV.exec(arg);
    if (variable !== null) {
      return env[variable[1] ?? ''];
    }
    return arg.startsWith('@') ? create(arg.slice(1)) : arg;
  };

  const create = async (name: string): Promise<unknown> => {
    if (services.has(name)) {
      return services.get(name);
    }
    const definition = definitions[name];
    if (definition === undefined) {
      throw new Error(`The distribution has no shared service '${name}'`);
    }
    if (creating.has(name)) {
      throw new Error(`The shared service '${name}' depends on itself`);
    }
    creating.add(name);
    try {
      const [specifier = '', exportName = ''] = definition.class.split('#');
      const implementation = (await load(specifier))[exportName];
      if (typeof implementation !== 'function') {
        throw new Error(`The package '${specifier}' does not export '${exportName}'`);
      }
      const args: unknown[] = [];
      for (const arg of definition.args ?? []) {
        args.push(await argument(arg));
      }
      const instance: unknown = new (implementation as Implementation)(...args);
      services.set(name, instance);
      return instance;
    } catch (error) {
      throw new Error(`Cannot create the shared service '${name}': ${messageOf(error)}`, {
        cause: error,
      });
    } finally {
      creating.delete(name);
    }
  };

  for (const name of Object.keys(definitions)) {
    await create(name);
  }
  return Object.fromEntries(services);
}

/**
 * The service locator (FW-001, FW-011): instantiates the types of a
 * distribution by name, checks the values each is built from (FW-003), and
 * injects the shared services.
 *
 * `ServiceLocator.create` configures one from a service definition. A
 * developer using the framework as a library can also construct one in code
 * (FW-009), with the component packages and shared services already loaded.
 */
export class ServiceLocator implements IServiceLocator {
  readonly wiring: ServiceWiring;
  private readonly types = new Map<string, ResolvedType>();
  private readonly services: Readonly<Record<string, unknown>>;
  private readonly subscribers: readonly IEventSubscriber[];
  private readonly checker = new ValuesChecker();

  /**
   * @throws Error if two packages provide the same type, a type's class is
   *   not exported, a type needs a shared service that is not given, a type's
   *   events are not declared correctly, or an engine is missing.
   */
  constructor(options: ServiceLocatorOptions) {
    const { root, components, services = {}, engines, subscribers = [] } = options;
    this.services = services;
    this.subscribers = subscribers;
    this.wiring = {
      rootType: root,
      manifests: components.map(({ manifest }) => manifest),
      engines,
    };

    // Index the top-level types by name. Two packages must not provide a type
    // with the same name (CORE-022).
    for (const component of components) {
      for (const [name, type] of Object.entries(linkManifest(component.manifest).types)) {
        const other = this.types.get(name);
        if (other !== undefined) {
          throw new Error(
            `The packages '${other.package.name}' and '${component.name}' both provide the type '${name}'. Exclude it from one of them (CORE-022)`,
          );
        }
        this.types.set(name, { type, package: component });
      }
    }

    // Check that every type can be built, so that a broken distribution fails
    // before any script is built: its class is exported, every shared service
    // it names exists (CORE-024), and its events are declared correctly
    // (CORE-039).
    const check = (resolved: ResolvedType, name: string): void => {
      this.implementation(resolved, name);
      const problems = eventProblems(resolved.type);
      if (problems.length > 0) {
        throw new Error(`The type '${name}' of '${resolved.package.name}' cannot emit events: ${problems.join('; ')}`);
      }
      const { construct } = resolved.type;
      const args = [...(construct?.args ?? []), ...(construct?.calls ?? []).flatMap((call) => call.args ?? [])];
      for (const arg of args) {
        if (arg.startsWith('@') && !Object.hasOwn(services, arg.slice(1))) {
          throw new Error(
            `The type '${name}' of '${resolved.package.name}' needs the shared service '${arg}', which the distribution does not declare`,
          );
        }
      }
      for (const [nested, type] of Object.entries(resolved.type.types ?? {})) {
        check({ type, package: resolved.package }, `${name}/${nested}`);
      }
    };
    for (const [name, resolved] of this.types) {
      check(resolved, name);
    }

    if (!Object.hasOwn(engines.engines, engines.default)) {
      throw new Error(`The default expression engine '${engines.default}' is not one of the engines`);
    }
  }

  /**
   * Creates a service locator from a service definition and everything it
   * names: the component packages, and the shared services, which are created
   * here.
   *
   * @param servicesFile The `services.yaml` file. Packages are found from its folder,
   *   as Node.js finds them for a file there.
   * @param env The environment variables that `%env(NAME)%` reads.
   * @throws Error if the definition, a package or a manifest is not valid.
   */
  static async create(servicesFile: string, env: Environment = process.env): Promise<ServiceLocator> {
    // Read the service definition. `require` resolves package names as
    // Node.js would for a file in the definition's folder.
    const file = resolvePath(servicesFile);
    const definition = parse(await readFile(file, 'utf8')) as ServiceDefinition;
    const require = createRequire(file);

    // Load the component packages, and create the shared services, such as
    // the logger and the expression engines.
    const components: ComponentPackage[] = [];
    for (const entry of definition.components) {
      components.push(await loadComponent(file, entry));
    }
    const services = await createServices(
      definition.services ?? {},
      async (specifier) => (await import(pathToFileURL(require.resolve(specifier)).href)) as Module,
      env,
    );

    // Each engine is a shared service, named `@Name`.
    const engines: Record<string, IExpressionEngine> = {};
    for (const [indicator, service] of Object.entries(definition.expressions.engines)) {
      const engine = services[service.replace(/^@/, '')];
      if (!isEngine(engine)) {
        throw new Error(`The expression engine '${indicator}' (${service}) is not an expression engine`);
      }
      engines[indicator] = engine;
    }

    // Each event subscriber is a shared service, named `@Name` (CORE-041).
    const subscribers = (definition.events?.subscribers ?? []).map((service) => {
      const name = service.replace(/^@/, '');
      if (!Object.hasOwn(services, name)) {
        throw new Error(`The event subscriber '${service}' is not a shared service of the distribution`);
      }
      const subscriber = services[name];
      if (!isSubscriber(subscriber)) {
        throw new Error(`The event subscriber '${service}' does not implement IEventSubscriber`);
      }
      return subscriber;
    });

    return new ServiceLocator({
      root: definition.root,
      components,
      services,
      engines: { default: definition.expressions.default, engines },
      subscribers,
    });
  }

  getType(name: string): ManifestType {
    return this.resolve(name).type;
  }

  getService(name: string): unknown {
    if (!Object.hasOwn(this.services, name)) {
      throw new Error(`The distribution has no shared service '${name}'`);
    }
    return this.services[name];
  }

  async instantiate(name: string, values: InstanceValues): Promise<unknown> {
    const resolved = this.resolve(name);
    const { type } = resolved;
    const { id } = values;

    // The id, as the type's id rule says.
    if (type.id === 'required' && id === undefined) {
      throw new Error(`The type '${name}' needs an id`);
    }
    if (type.id === 'none' && id !== undefined) {
      throw new Error(`The type '${name}' cannot have an id`);
    }

    // Check the values against the type's schema, after converting strings
    // where the schema expects numbers or booleans (FW-003).
    const properties = this.checker.check(type, values.properties);

    // Construct the instance with the arguments `construct` lists, then call
    // the methods it lists, in order (CORE-020). `$events` is the instance's
    // own emitter (FW-012), created once.
    let emitter: EventEmitter | undefined;
    const argument = (arg: string): unknown => {
      if (arg === '$id') {
        return id;
      }
      if (arg === '$attributes') {
        return Object.fromEntries(
          Object.entries(properties).filter(([property]) => !isComponent(type.schema, property)),
        );
      }
      if (arg === '$events') {
        emitter ??= new EventEmitter(name, id, declarationsOf(type, properties), this.subscribers);
        return emitter;
      }
      if (arg.startsWith('@')) {
        return this.getService(arg.slice(1));
      }
      return properties[arg];
    };
    const implementation = this.implementation(resolved, name);
    const instance = new implementation(...(type.construct?.args ?? []).map(argument));
    for (const call of type.construct?.calls ?? []) {
      const method = (instance as Record<string, unknown>)[call.method];
      if (typeof method !== 'function') {
        throw new Error(`The class of the type '${name}' has no method '${call.method}'`);
      }
      await (method as (...args: unknown[]) => unknown).apply(instance, (call.args ?? []).map(argument));
    }
    return instance;
  }

  /** Flushes shared services that hold anything back, such as the logger. */
  async close(): Promise<void> {
    await Promise.allSettled(
      Object.values(this.services).map(async (service) => {
        const flush = (service as { flush?: unknown } | null)?.flush;
        if (typeof flush === 'function') {
          await (flush as () => Promise<void>).call(service);
        }
      }),
    );
  }

  // A type by its qualified name. A nested type, such as `HttpListener/Route`,
  // is found by walking down from its top-level type.
  private resolve(name: string): ResolvedType {
    const [first = '', ...rest] = name.split('/');
    const top = this.types.get(first);
    let type = top?.type;
    for (const part of rest) {
      type = type?.types !== undefined && Object.hasOwn(type.types, part) ? type.types[part] : undefined;
    }
    if (top === undefined || type === undefined) {
      throw new Error(`The distribution has no type '${name}'`);
    }
    return { type, package: top.package };
  }

  // The class that implements a type: the export its manifest names.
  private implementation(resolved: ResolvedType, name: string): Implementation {
    const { type, package: component } = resolved;
    const exported = type.export === undefined ? undefined : component.module[type.export];
    if (typeof exported !== 'function') {
      throw new Error(
        `The package '${component.name}' does not export '${type.export ?? '(none)'}' for the type '${name}'`,
      );
    }
    return exported as Implementation;
  }
}
