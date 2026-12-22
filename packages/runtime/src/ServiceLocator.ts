import { readFile } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import { resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  ExpressionEngines,
  IDebugger,
  IDebuggerProvider,
  IEventSubscriber,
  IExpressionEngine,
  IProcessValues,
  ITelemetry,
  ITelemetryProvider,
  SchemaFormats,
  Util,
  UtilEntry,
} from '@tessere/core';
import {
  isDebuggerProvider,
  isTelemetryProvider,
  NOOP_DEBUGGER,
  NOOP_TELEMETRY,
  STD_UTIL,
  withStd,
} from '@tessere/core';
import { argumentNames, linkManifest, readManifest, readPackage, selectorsOf, ValuesChecker } from '@tessere/manifest';
import { BUILT_IN_FORMATS, formatOf } from '@tessere/schema';
import type { Manifest, ManifestArgument, ManifestType } from '@tessere/manifest';
import { parse } from 'yaml';
import { declarationsOf, EventEmitter, eventProblems, isSubscriber } from './Events';
import type { Environment, Implementation, InstanceValues, IServiceLocator, ServiceWiring } from './IServiceLocator';
import { ExecutionContextStore } from './ExecutionContextStore';

/**
 * A helper on an expression engine's `util` (CORE-051): `<module>#<export>`,
 * found as a service's `class` is, or that as `from`, with a description for
 * people and what of it gives a different value on each run.
 */
export type UtilDefinition = string | { from: string; description?: string; varies?: boolean | string[] };

/**
 * A distribution's service definition, `services.yaml` (CORE-022 to CORE-024,
 * CORE-035). The Standard Distribution's ships with `@tessere/tessere`.
 */
export type ServiceDefinition = {
  /**
   * The name the `tessere` command shows for the distribution, such as
   * `Tessere Standard Distribution` (DIST-011). Undefined for a distribution
   * that it shows by its package's name.
   */
  name?: string;
  /** The type of a script's root block, such as `Service`. */
  root: string;
  /**
   * The type of a test file's root block, such as `TestSuite`, which `tessere
   * test` checks as part of a script. Undefined for a distribution without
   * tests.
   */
  testRoot?: string;
  /** The component packages whose types scripts can use. */
  components: (string | { package: string; exclude?: string[] })[];
  /**
   * Shared services by name, such as `Logger`: `class` is `<package>#<export>`,
   * `scope` the names, besides `config`, that the expressions in its
   * arguments read (CORE-024), and `util`, for an expression engine, the
   * helpers its expressions find on `util`, by their names (CORE-051).
   */
  services?: Record<
    string,
    { class: string; args?: unknown[]; scope?: string[]; util?: Record<string, UtilDefinition> }
  >;
  /** The expression engines, by the indicator that selects them in a script. */
  expressions: { default: string; engines: Record<string, string> };
  /** The shared services that receive every event, as `@Name` (CORE-041). */
  events?: { subscribers?: string[] };
  /**
   * The shared service, as `@Name`, that gives what a script's `Config` reads
   * as `process` (CORE-045). Undefined for a distribution that gives none.
   */
  process?: string;
  /**
   * The shared service, as `@Name`, that components record their telemetry
   * through (CORE-047). Undefined for a distribution without telemetry.
   */
  telemetry?: string;
  /**
   * The shared service, as `@Name`, that is the debug session of a service
   * run in debug mode (CORE-050). Undefined for a distribution that can't be
   * debugged.
   */
  debugger?: string;
};

/** A component package: its manifest, and the module that implements it. */
export type ComponentPackage = {
  /** The package name, such as `@tessere/listener-http`. */
  name: string;
  /** The package's version, which names it in the telemetry it records. Undefined if not known. */
  version?: string | undefined;
  manifest: Manifest;
  /** The package's exports, which include the classes its manifest names. */
  module: Readonly<Record<string, unknown>>;
};

/** What a service locator is configured with (FW-011). */
export type ServiceLocatorOptions = {
  /** The type of a script's root block, such as `Service`. */
  root: string;
  /** The type of a test file's root block, such as `TestSuite`. Undefined for none. */
  testRoot?: string | undefined;
  components: readonly ComponentPackage[];
  /** The shared services, by name, already created. */
  services?: Readonly<Record<string, unknown>>;
  engines: ExpressionEngines;
  /** What receives the events components emit, such as the logger (CORE-041). */
  subscribers?: readonly IEventSubscriber[];
  /**
   * What a script's `Config` reads as `process` (CORE-045). Undefined for a
   * distribution that gives none.
   */
  process?: IProcessValues | undefined;
  /**
   * The shared service components record their telemetry through, which
   * gives each one its handle as `$telemetry` (CORE-047). Undefined for none:
   * each handle then records nothing.
   */
  telemetry?: ITelemetryProvider | undefined;
  /**
   * The debug session of a service run in debug mode, which gives each
   * component its handle as `$debug` then (FW-019). Undefined for a
   * distribution that can't be debugged.
   */
  debugger?: IDebuggerProvider | undefined;
  /**
   * The executions of the service (EXC-002), which components receive as
   * `$context`. Give the store the shared services were created with, if any
   * of them needs it. Undefined for a new store.
   */
  context?: ExecutionContextStore;
};

type Module = Readonly<Record<string, unknown>>;

// A type and the package that provides it. A nested type, such as
// `HttpListener/Route`, belongs to the package of its top-level type.
type ResolvedType = {
  type: ManifestType;
  package: ComponentPackage;
};

// `%env(NAME)%` in a shared service's arguments, or `%env(NAME, "default")%`,
// whose default is text in double quotes, given when the variable is not set.
const ENV = /^%env\(([A-Za-z_][A-Za-z0-9_-]*)(?:\s*,\s*"([^"]*)")?\)%$/;

// An expression that is a whole value in a shared service's arguments, with
// the indicator of its engine if it names one: `{{ ... }}` or `(mus){{ ... }}`.
const EXPRESSION = /^\s*(?:\(([A-Za-z][A-Za-z0-9_-]*)\))?\{\{([\s\S]*)\}\}\s*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isEngine(value: unknown): value is IExpressionEngine {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { check, compile } = value as Partial<IExpressionEngine>;
  return typeof check === 'function' && typeof compile === 'function';
}

function isProcessValues(value: unknown): value is IProcessValues {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { schema, getValues } = value as { schema?: unknown; getValues?: unknown };
  return (
    typeof getValues === 'function' &&
    typeof schema === 'object' &&
    schema !== null &&
    (schema as { type?: unknown }).type === 'object'
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A helper's definition, as `services.yaml` gives it: its module and export,
// its description and what of it varies.
function utilDefinitionOf(
  name: string,
  definition: unknown,
): { from: string; description?: unknown; varies?: unknown } {
  const { from, description, varies } =
    typeof definition === 'string' ? { from: definition } : isPlainObject(definition) ? definition : {};
  if (typeof from !== 'string' || !/^[^#\s]+#[^#\s]+$/.test(from)) {
    throw new Error(
      `util.${name} must be written <module>#<export>, as './lib/util.js#${name}', or as from: with description and varies`,
    );
  }
  return { from, description, varies };
}

// The helpers that a service definition mounts on an expression engine
// (CORE-051), each the export of a module, which `load` finds as it finds a
// service's class.
async function utilOf(definitions: unknown, load: (specifier: string) => Promise<Module>): Promise<Util> {
  if (!isPlainObject(definitions)) {
    throw new Error(
      "util must give each helper by the name expressions write after util., as slugify: './lib/util.js#slugify'",
    );
  }
  const util: Record<string, UtilEntry> = {};
  for (const [name, definition] of Object.entries(definitions)) {
    if (name === STD_UTIL) {
      throw new Error(
        `util.${STD_UTIL} is Tessere's own, with the helpers every distribution has (CORE-053): give the helper another name`,
      );
    }
    const { from, description, varies = false } = utilDefinitionOf(name, definition);
    if (description !== undefined && typeof description !== 'string') {
      throw new Error(`util.${name}'s description must be text`);
    }
    if (typeof varies !== 'boolean' && !(Array.isArray(varies) && varies.every((path) => typeof path === 'string'))) {
      throw new Error(
        `util.${name}'s varies must be true, if the helper gives a different value on each run, or the paths of its members that do, as [random]`,
      );
    }
    const [specifier = '', exportName = ''] = from.split('#');
    let module: Module;
    try {
      module = await load(specifier);
    } catch (error) {
      throw new Error(`util.${name}: ${messageOf(error)}`, { cause: error });
    }
    if (!Object.hasOwn(module, exportName)) {
      throw new Error(`util.${name}: '${specifier}' does not export '${exportName}'`);
    }
    util[name] = { value: module[exportName], description, varies };
  }
  return util;
}

// Whether a service is an expression engine that takes helpers (CORE-051).
function takesUtil(service: unknown): service is IExpressionEngine & Required<Pick<IExpressionEngine, 'withUtil'>> {
  return isEngine(service) && typeof service.withUtil === 'function';
}

// The engine with the helpers mounted on it, Tessere's own, `std`, among them
// (CORE-053), which is what the shared service is then (CORE-051).
function withUtil(service: unknown, util: Util): unknown {
  if (!takesUtil(service)) {
    throw new Error(
      'it takes no util: only an expression engine that takes helpers does, such as the JavaScript engine',
    );
  }
  return service.withUtil(withStd(util));
}

// A shared service as the definition declares it, with no `util`: an engine
// that takes helpers still gets Tessere's own, `util.std` (CORE-053).
function withOwnUtil(service: unknown): unknown {
  return takesUtil(service) ? service.withUtil(withStd({})) : service;
}

// Reads a service definition, which must give the distribution a name as
// text, if it gives one (DIST-011).
async function readDefinition(file: string): Promise<ServiceDefinition> {
  const definition = parse(await readFile(file, 'utf8')) as ServiceDefinition;
  const { name } = definition as { name?: unknown };
  if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
    throw new Error(
      `The service definition's name, which the tessere command shows for the distribution, must be text, not ${JSON.stringify(name)}`,
    );
  }
  return definition;
}

// Whether a property holds child blocks rather than data.
function isComponent(schema: ManifestType['schema'], name: string): boolean {
  const property = schema.properties?.[name];
  return selectorsOf(property) !== undefined || selectorsOf(property?.items) !== undefined;
}

// The formats the packages add to the schema language (SCH-021): a pattern,
// as data, or a check, as an export of the package that declares it. A
// format's name is unique in the distribution, and can't be a built-in one's.
function formatsOf(components: readonly ComponentPackage[]): SchemaFormats {
  const formats: Record<string, SchemaFormats[string]> = {};
  const owners = new Map<string, string>();
  for (const component of components) {
    for (const [name, declaration] of Object.entries(component.manifest.formats ?? {})) {
      if (Object.hasOwn(BUILT_IN_FORMATS, name)) {
        throw new Error(`The package '${component.name}' declares the format '${name}', which is built in`);
      }
      const other = owners.get(name);
      if (other !== undefined) {
        throw new Error(`The packages '${other}' and '${component.name}' both declare the format '${name}'`);
      }
      try {
        formats[name] = formatOf(name, declaration, component.module);
      } catch (error) {
        throw new Error(`The package '${component.name}': ${messageOf(error)}`, { cause: error });
      }
      owners.set(name, component.name);
    }
  }
  return formats;
}

// Reads one entry of the definition's `components`: the package's component
// manifest, without the types the entry excludes, and its version, without
// loading its module.
async function readComponent(
  file: string,
  entry: ServiceDefinition['components'][number],
): Promise<Omit<ComponentPackage, 'module'>> {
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

  const { version } = (await readPackage(name, file)).metadata;
  return { name, version, manifest };
}

// Loads one entry of the definition's `components`: what `readComponent`
// reads, and the package's JavaScript module, which exports the classes that
// implement the types.
async function loadComponent(file: string, entry: ServiceDefinition['components'][number]): Promise<ComponentPackage> {
  const component = await readComponent(file, entry);
  const entryPoint = createRequire(file).resolve(component.name);
  const module = (await import(pathToFileURL(entryPoint).href)) as Module;
  return { ...component, module };
}

// The name of a shared service that the definition refers to as `@Name`.
function serviceName(reference: string): string {
  return reference.replace(/^@/, '');
}

// The expression engines of a definition, by their indicator: shared
// services, named `@Name` (CORE-035).
function enginesOf(definition: ServiceDefinition, services: Readonly<Record<string, unknown>>): ExpressionEngines {
  const engines: Record<string, IExpressionEngine> = {};
  for (const [indicator, service] of Object.entries(definition.expressions.engines)) {
    const engine = services[serviceName(service)];
    if (!isEngine(engine)) {
      throw new Error(`The expression engine '${indicator}' (${service}) is not an expression engine`);
    }
    engines[indicator] = engine;
  }
  return { default: definition.expressions.default, engines };
}

// What a script's Config reads as process, a shared service too (CORE-045).
// Undefined for a definition that names none.
function processValuesOf(
  definition: ServiceDefinition,
  services: Readonly<Record<string, unknown>>,
): IProcessValues | undefined {
  if (definition.process === undefined) {
    return undefined;
  }
  const name = serviceName(definition.process);
  if (!Object.hasOwn(services, name)) {
    throw new Error(`The process values '${definition.process}' are not a shared service of the distribution`);
  }
  const values = services[name];
  if (!isProcessValues(values)) {
    throw new Error(
      `The process values '${definition.process}' do not implement IProcessValues: getValues(), and an object schema`,
    );
  }
  return values;
}

// Creates the shared services a definition declares (CORE-024), each once and
// after the services its arguments name. In the arguments, at any depth of
// lists and objects, `@Name` is another shared service, `%env(NAME)%` an
// environment variable, or its default with `%env(NAME, "default")%`, `$context` the service's executions (EXC-002), a
// whole value `{{ ... }}` an expression, compiled with the distribution's
// engine for it and the service's scope, and anything else is passed as it
// is. An environment variable that is not set is passed as undefined, so
// that a service can default it, as the logger does for LOG_LEVEL. An
// expression engine that takes helpers is given those of its `util`, and
// Tessere's own, `std`, and is the shared service with them (CORE-051,
// CORE-053), so that `@Name` gives that one. With
// `names`, only those services are created, with the services they name.
async function createServices(
  definitions: NonNullable<ServiceDefinition['services']>,
  expressions: ServiceDefinition['expressions'] | undefined,
  load: (specifier: string) => Promise<Module>,
  env: Environment,
  context: ExecutionContextStore,
  names?: readonly string[],
): Promise<Record<string, unknown>> {
  const services = new Map<string, unknown>();
  const creating = new Set<string>();

  // An expression in the arguments of a service, compiled with the engine
  // its indicator names, itself a shared service, and only the names the
  // service reads. An expression that is part of a string is not supported.
  const expression = async (source: string, indicator: string | undefined, scope: readonly string[]) => {
    const name = indicator ?? expressions?.default ?? '';
    const service = expressions?.engines[name];
    if (service === undefined) {
      throw new Error(`There is no expression engine '${name}'`);
    }
    const engine = await create(service.replace(/^@/, ''));
    if (!isEngine(engine)) {
      throw new Error(`The expression engine '${name}' (${service}) is not an expression engine`);
    }
    return engine.compile(source, [...new Set(['config', ...scope])]);
  };

  const argument = async (arg: unknown, scope: readonly string[]): Promise<unknown> => {
    if (Array.isArray(arg)) {
      const items: unknown[] = [];
      for (const item of arg) {
        items.push(await argument(item, scope));
      }
      return items;
    }
    if (isPlainObject(arg)) {
      const entries: [string, unknown][] = [];
      for (const [key, value] of Object.entries(arg)) {
        entries.push([key, await argument(value, scope)]);
      }
      return Object.fromEntries(entries);
    }
    if (typeof arg !== 'string') {
      return arg;
    }
    const variable = ENV.exec(arg);
    if (variable !== null) {
      const [, name = '', fallback] = variable;
      return env[name] ?? fallback;
    }
    const marked = EXPRESSION.exec(arg);
    if (marked !== null) {
      return expression(marked[2] ?? '', marked[1], scope);
    }
    if (arg.includes('{{')) {
      throw new Error(`'${arg}' must be an expression as a whole, as in '{{ log.message }}'`);
    }
    if (arg === '$context') {
      return context;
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
        args.push(await argument(arg, definition.scope ?? []));
      }
      const created: unknown = new (implementation as Implementation)(...args);
      const instance =
        definition.util === undefined ? withOwnUtil(created) : withUtil(created, await utilOf(definition.util, load));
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

  for (const name of names ?? Object.keys(definitions)) {
    await create(name);
  }
  return Object.fromEntries(services);
}

/** A package of a distribution, by its name, with its version if known. */
export type WiringPackage = {
  readonly name: string;
  readonly version?: string | undefined;
};

/**
 * What `loadWiring` loads: the service wiring (FW-004), with the package that
 * each component manifest, and each expression engine, comes from.
 */
export type LoadedWiring = {
  readonly wiring: ServiceWiring;
  /** The package of each of the wiring's manifests, in the same order. */
  readonly components: readonly WiringPackage[];
  /** The package of each expression engine, by its indicator. */
  readonly engines: Readonly<Record<string, WiringPackage>>;
};

// Loads a module as a service definition's folder finds it: a package or a
// file of the distribution's own, from where the definition is, or a module
// of Node.js itself, such as node:crypto.
function moduleLoader(require: NodeJS.Require): (specifier: string) => Promise<Module> {
  return async (specifier) =>
    (await import(isBuiltin(specifier) ? specifier : pathToFileURL(require.resolve(specifier)).href)) as Module;
}
/**
 * Loads only the service wiring of a service definition (FW-004), as the
 * tools that check scripts need it: the manifests of its component
 * packages, and the shared services that are its expression engines and its
 * `process`, with the services that their arguments name. No component's
 * module is loaded, and no other service is created, such as the logger, so
 * loading is quick, writes nothing, and doesn't fail for a reason that has
 * nothing to do with checking scripts, such as a native module that is
 * missing.
 *
 * @param servicesFile The `services.yaml` file. Packages are found from its
 *   folder, as Node.js finds them for a file there.
 * @param env The environment variables that `%env(NAME)%` reads.
 * @throws Error if the definition, a package, a manifest, an engine or the
 *   process values are not valid.
 */
export async function loadWiring(servicesFile: string, env: Environment = process.env): Promise<LoadedWiring> {
  const file = resolvePath(servicesFile);
  const definition = await readDefinition(file);
  const require = createRequire(file);

  const components: Omit<ComponentPackage, 'module'>[] = [];
  for (const entry of definition.components) {
    components.push(await readComponent(file, entry));
  }
  const definitions = definition.services ?? {};
  const names = [
    ...Object.values(definition.expressions.engines).map(serviceName),
    ...(definition.process === undefined ? [] : [serviceName(definition.process)]),
  ];
  const services = await createServices(
    definitions,
    definition.expressions,
    moduleLoader(require),
    env,
    new ExecutionContextStore(),
    names,
  );

  const engines = enginesOf(definition, services);
  if (!Object.hasOwn(engines.engines, engines.default)) {
    throw new Error(`The default expression engine '${engines.default}' is not one of the engines`);
  }
  const packages: Record<string, WiringPackage> = {};
  for (const [indicator, service] of Object.entries(definition.expressions.engines)) {
    const [specifier = ''] = (definitions[serviceName(service)]?.class ?? '').split('#');
    const { version } = (await readPackage(specifier, file)).metadata;
    packages[indicator] = { name: specifier, version };
  }
  const processValues = processValuesOf(definition, services);

  return {
    wiring: {
      rootType: definition.root,
      ...(definition.testRoot === undefined ? {} : { testRootType: definition.testRoot }),
      manifests: components.map(({ manifest }) => manifest),
      engines,
      ...(processValues === undefined ? {} : { process: processValues }),
    },
    components: components.map(({ name, version }) => ({ name, version })),
    engines: packages,
  };
}

/**
 * The service locator (FW-001, FW-011): instantiates the types of a
 * distribution by name, checks the values each is built from (FW-003), and
 * injects the shared services.
 *
 * `ServiceLocator.create` configures one from a service definition. A
 * developer using the runtime as a library can also construct one in code
 * (FW-009), with the component packages and shared services already loaded.
 */
export class ServiceLocator implements IServiceLocator {
  readonly wiring: ServiceWiring;
  /**
   * The executions of the service, which its components read (EXC-002). The
   * `Processor` that runs the service starts them (EXC-003).
   */
  readonly context: ExecutionContextStore;
  private readonly types = new Map<string, ResolvedType>();
  /**
   * The shared service components record their telemetry through, which the
   * runtime starts when it starts a service (CORE-047). Undefined for none.
   */
  readonly telemetry: ITelemetryProvider | undefined;
  /**
   * The debug session of a service run in debug mode, which the runtime
   * starts and stops (DBG-012, CORE-050). Undefined for none.
   */
  readonly debugger: IDebuggerProvider | undefined;
  private debugging = false;
  private readonly services: Readonly<Record<string, unknown>>;
  private subscribers: readonly IEventSubscriber[];
  private readonly checker = new ValuesChecker();
  /**
   * The formats the distribution's packages add to the schema language
   * (SCH-021), which components receive as `$formats`.
   */
  readonly formats: SchemaFormats;

  /**
   * @throws Error if two packages provide the same type, a type's class is
   *   not exported, a type needs a shared service that is not given, a type's
   *   events are not declared correctly, or an engine is missing.
   */
  constructor(options: ServiceLocatorOptions) {
    const {
      root,
      testRoot,
      components,
      services = {},
      engines,
      subscribers = [],
      process: processValues,
      telemetry,
      debugger: debugSession,
      context = new ExecutionContextStore(),
    } = options;
    this.services = services;
    this.subscribers = subscribers;
    this.telemetry = telemetry;
    this.debugger = debugSession;
    this.context = context;
    context.useTelemetry(telemetry);
    this.wiring = {
      rootType: root,
      ...(testRoot === undefined ? {} : { testRootType: testRoot }),
      manifests: components.map(({ manifest }) => manifest),
      engines,
      ...(processValues === undefined ? {} : { process: processValues }),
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
    // it names exists (CORE-024), its events are declared correctly
    // (CORE-039), a connector type declares its request (CONN-008), and only
    // a listener type says in which workers it runs, as all or one.
    const check = (resolved: ResolvedType, name: string): void => {
      this.implementation(resolved, name);
      const problems = eventProblems(resolved.type);
      if (problems.length > 0) {
        throw new Error(`The type '${name}' of '${resolved.package.name}' cannot emit events: ${problems.join('; ')}`);
      }
      // A step's options are checked against its connector's request, so a
      // connector type must declare one (CONN-008).
      if (resolved.type.kind === 'connector' && resolved.type.request === undefined) {
        throw new Error(
          `The connector type '${name}' of '${resolved.package.name}' declares no request, the schema of what a ConnectorStep gives it in options (CONN-008)`,
        );
      }
      const workers: unknown = resolved.type.workers;
      if (workers !== undefined && resolved.type.kind !== 'listener') {
        throw new Error(
          `The type '${name}' of '${resolved.package.name}' declares workers, which only a listener type may`,
        );
      }
      if (workers !== undefined && workers !== 'all' && workers !== 'one') {
        throw new Error(
          `The listener type '${name}' of '${resolved.package.name}' declares workers ${JSON.stringify(workers)}: it runs in all workers or in one`,
        );
      }
      for (const arg of argumentNames(resolved.type.construct)) {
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

    this.formats = formatsOf(components);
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
    const definition = await readDefinition(file);
    const require = createRequire(file);

    // Load the component packages, and create the shared services, such as
    // the logger and the expression engines. The services and the components
    // share one execution context store.
    const components: ComponentPackage[] = [];
    for (const entry of definition.components) {
      components.push(await loadComponent(file, entry));
    }
    const context = new ExecutionContextStore();
    const services = await createServices(
      definition.services ?? {},
      definition.expressions,
      moduleLoader(require),
      env,
      context,
    );

    // Each engine is a shared service, named `@Name`.
    const engines = enginesOf(definition, services);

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

    // What a script's Config reads as process is a shared service too
    // (CORE-045).
    const processValues = processValuesOf(definition, services);

    // So is the service components record their telemetry through
    // (CORE-047).
    let telemetry: ITelemetryProvider | undefined;
    if (definition.telemetry !== undefined) {
      const name = definition.telemetry.replace(/^@/, '');
      if (!Object.hasOwn(services, name)) {
        throw new Error(`The telemetry '${definition.telemetry}' is not a shared service of the distribution`);
      }
      const provider = services[name];
      if (!isTelemetryProvider(provider)) {
        throw new Error(
          `The telemetry '${definition.telemetry}' does not implement ITelemetryProvider: forComponent(), current(), start() and flush()`,
        );
      }
      telemetry = provider;
    }

    // And the debug session of a service run in debug mode (CORE-050).
    let debugSession: IDebuggerProvider | undefined;
    if (definition.debugger !== undefined) {
      const name = definition.debugger.replace(/^@/, '');
      if (!Object.hasOwn(services, name)) {
        throw new Error(`The debugger '${definition.debugger}' is not a shared service of the distribution`);
      }
      const provider = services[name];
      if (!isDebuggerProvider(provider)) {
        throw new Error(
          `The debugger '${definition.debugger}' does not implement IDebuggerProvider: forComponent(), start() and stop()`,
        );
      }
      debugSession = provider;
    }

    return new ServiceLocator({
      root: definition.root,
      testRoot: definition.testRoot,
      components,
      services,
      engines,
      subscribers,
      process: processValues,
      telemetry,
      debugger: debugSession,
      context,
    });
  }

  /**
   * Whether the instances built from now on run in debug mode (DBG-008),
   * each with its handle from the distribution's `debugger` as `$debug`
   * (FW-019). Off until `debug` turns it on.
   */
  get debugMode(): boolean {
    return this.debugging;
  }

  /**
   * Builds the instances from now on in debug mode (DBG-008): each that
   * names `$debug` gets its handle from the distribution's `debugger`, and
   * not `NOOP_DEBUGGER` (FW-019), and a debugger that receives events, as
   * an event subscriber does, receives theirs, for its debug console
   * (DBG-017). The runtime calls it for a service that `tessere debug` runs,
   * before it builds the service.
   *
   * @throws Error if the distribution has no debugger.
   */
  debug(): IDebuggerProvider {
    if (this.debugger === undefined) {
      throw new Error(
        "The distribution can't debug scripts: its service definition names no debugger, a shared service such as @tessere/debugger-dap's DebugAdapter (CORE-050)",
      );
    }
    this.debugging = true;
    if (isSubscriber(this.debugger) && !this.subscribers.includes(this.debugger)) {
      this.subscribers = [...this.subscribers, this.debugger];
    }
    return this.debugger;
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

    // The id, as the type's id rule says. An id that refers to a definition
    // (DSL-107) is required too.
    if ((type.id === 'required' || typeof type.id === 'object') && id === undefined) {
      throw new Error(`The type '${name}' needs an id`);
    }
    if (type.id === 'none' && id !== undefined) {
      throw new Error(`The type '${name}' cannot have an id`);
    }

    // Check the values against the type's schema, after converting strings
    // where the schema expects numbers or booleans (FW-003).
    const properties = this.checker.check(type, values.properties);

    // Construct the instance with the arguments `construct` lists, then call
    // the methods it lists, in order (CORE-020). `$target` is the instance
    // the block's reference id refers to, `$source` where the block is
    // written, `$events` the instance's own
    // emitter (FW-012), created once, `$telemetry` its own telemetry handle
    // (FW-016), created once, `$debug` its own debugger handle in debug mode,
    // and the no-op otherwise (FW-019), `$formats` the formats of the
    // distribution (SCH-021), and `$context` the service's executions
    // (EXC-002). An object of names gives an object of their values, without
    // those that are undefined.
    let emitter: EventEmitter | undefined;
    let telemetry: ITelemetry | undefined;
    let debug: IDebugger | undefined;
    const argument = (arg: ManifestArgument): unknown => {
      if (typeof arg !== 'string') {
        const entries = Object.entries(arg).map(([key, name]) => [key, argument(name ?? key)] as const);
        return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
      }
      if (arg === '$id') {
        return id;
      }
      if (arg === '$target') {
        return values.target;
      }
      if (arg === '$source') {
        return values.source;
      }
      if (arg === '$attributes') {
        return Object.fromEntries(
          Object.entries(properties).filter(([property]) => !isComponent(type.schema, property)),
        );
      }
      if (arg === '$events') {
        emitter ??= new EventEmitter(
          name,
          id,
          declarationsOf(type, properties),
          values.subscribers === undefined ? this.subscribers : [...this.subscribers, ...values.subscribers],
          this.context,
        );
        return emitter;
      }
      if (arg === '$telemetry') {
        const { package: component } = resolved;
        telemetry ??=
          (values.telemetry ?? this.telemetry)?.forComponent({
            type: name,
            id,
            package: { name: component.name, version: component.version },
          }) ?? NOOP_TELEMETRY;
        return telemetry;
      }
      if (arg === '$debug') {
        const { package: component } = resolved;
        debug ??=
          this.debugging && this.debugger !== undefined
            ? this.debugger.forComponent({
                type: name,
                id,
                package: { name: component.name, version: component.version },
              })
            : NOOP_DEBUGGER;
        return debug;
      }
      if (arg === '$context') {
        return this.context;
      }
      if (arg === '$formats') {
        return this.formats;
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

  /**
   * Flushes shared services that hold anything back, such as the logger, and
   * then the telemetry provider, last, since what the others deliver may go
   * through it (FW-017).
   */
  async close(): Promise<void> {
    await Promise.allSettled(
      Object.values(this.services).map(async (service) => {
        const flush = (service as { flush?: unknown } | null)?.flush;
        if (service !== this.telemetry && typeof flush === 'function') {
          await (flush as () => Promise<void>).call(service);
        }
      }),
    );
    try {
      await this.telemetry?.flush();
    } catch (error) {
      // A provider that fails to flush must not stop the service from
      // stopping; the rest is flushed already.
      console.error('The telemetry failed to flush:', error);
    }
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
