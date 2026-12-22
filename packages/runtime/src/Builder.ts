import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type {
  ExpressionContext,
  IEventSubscriber,
  IExpressionEngine,
  IResolver,
  ITelemetryProvider,
  ResolverOrigin,
  ServiceModelExpression,
  ServiceModelNode,
  ServiceModelPlaceholder,
  ServiceModelReference,
  ServiceModelTemplate,
  ServiceModelValue,
  SourceLocation,
} from '@tessere/core';
import { SERVICE_MODEL_VALUE_KEY } from '@tessere/core';
import { decodeDataUrl, isDataUrl, parseData } from '@tessere/dsl';
import { argumentNames, propertyOf } from '@tessere/manifest';
import { checkValue } from '@tessere/schema';
import type { ManifestSchema } from '@tessere/manifest';
import type { Environment, IServiceLocator } from './IServiceLocator';

/** A node of the service model cannot be built into an instance. */
export class BuildError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BuildError';
  }
}

/** A key of the model's `Config` cannot be evaluated. */
export class ConfigError extends BuildError {
  constructor(
    message: string,
    /** The key, as `config` has it. */
    readonly key: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

type Marked = ServiceModelPlaceholder | ServiceModelExpression | ServiceModelTemplate | ServiceModelReference;

type Evaluate = (context: ExpressionContext) => Promise<unknown>;

function isMarked(value: ServiceModelValue): value is Marked {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, SERVICE_MODEL_VALUE_KEY)
  );
}

function scopeOf(schema: ManifestSchema | undefined): readonly string[] {
  return schema?.['x-tessere']?.scope ?? [];
}

// A place in a script as editors and terminals link it: file:line:column,
// counted from one.
function placeOf({ file, line, column }: SourceLocation): string {
  return `${file ?? '(script)'}:${line + 1}:${column + 1}`;
}

function describe(node: ServiceModelNode): string {
  const id = node.id === undefined ? '' : ` '${node.id}'`;
  const where = node.source === undefined ? '' : ` at ${placeOf(node.source)}`;
  return `${node.type}${id}${where}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function listOf(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

type Reads = { readonly reads: readonly string[]; readonly readsComplete: boolean };

// The expressions of a value, at any depth, those of its templates too.
function expressionsIn(value: ServiceModelValue): ServiceModelExpression[] {
  if (value === null || typeof value !== 'object') {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap(expressionsIn);
  }
  if (isMarked(value)) {
    switch (value[SERVICE_MODEL_VALUE_KEY]) {
      case 'expression':
        return [value];
      case 'template':
        return value.parts.filter((part): part is ServiceModelExpression => typeof part !== 'string');
      // Read when the service is built, not when the value is.
      case 'placeholder':
      case 'reference':
        return [];
    }
  }
  return Object.values(value).flatMap(expressionsIn);
}

// What a value of the script reads at run time, from its expressions'
// engines' `check`: nothing for a literal, and what its expressions read
// together, complete only if each engine can tell all its expression reads.
// Few components ask what a value reads, such as a block's `Telemetry` values,
// so it is checked the first time one does, once, and kept: checking every
// expression of the script at the build would add half of what compiling it
// costs, or more, for one that compiles to JavaScript first. An engine whose
// check fails can't tell what its expression reads.
function readsOf(expressions: readonly (readonly [ServiceModelExpression, IExpressionEngine])[]): () => Reads {
  if (expressions.length === 0) {
    const none: Reads = { reads: Object.freeze([]), readsComplete: true };
    return () => none;
  }
  let checked: Reads | undefined;
  return () => {
    if (checked === undefined) {
      const reads = new Set<string>();
      let readsComplete = true;
      for (const [expression, engine] of expressions) {
        try {
          const check = engine.check(expression.source);
          check.reads.forEach((read) => reads.add(read));
          readsComplete &&= check.readsComplete;
        } catch {
          readsComplete = false;
        }
      }
      checked = { reads: Object.freeze([...reads]), readsComplete };
    }
    return checked;
  };
}

/**
 * Builds the instances a service model describes, and returns the root's
 * instance.
 *
 * The builder turns each block of the script into the values its type is
 * built from, and has the service locator instantiate it (FW-001): its id,
 * its attributes, and its child blocks, which are built first. Attributes
 * are evaluated when the service starts, except a property the manifest marks
 * `expression: runtime`, which becomes a resolver evaluated for each request
 * (CORE-037). The service locator then checks the values and calls the
 * type's class with them, as the type's manifest says.
 */
export class Builder {
  /**
   * @param read Reads the files of `%file(...)%`, `%json(...)%` and
   *   `%yaml(...)%`. Defaults to reading them from disk, as UTF-8 text.
   * @param root The project root, which the paths of files may not leave
   *   (DSL-123). Without it, each must stay inside the directory of the
   *   script that reads it.
   */
  constructor(
    private readonly locator: IServiceLocator,
    private readonly env: Environment = process.env,
    private readonly read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
    private readonly root?: string,
  ) {}

  /** @throws BuildError naming the node that cannot be built. */
  async build(model: ServiceModelNode, options: BuildOptions = {}): Promise<unknown> {
    const session = await this.session(model, options);
    try {
      return await session.instance(model);
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  /**
   * Starts building a model, without building any of it yet: its `Config` is
   * evaluated, and each node is built when it is asked for, with what it
   * needs, once. A test builds only what it uses this way. A node that is not
   * part of the model, such as a test's, can be asked for too: it reads the
   * model's `Config`, and gets the same instance of every node it shares with
   * the model, such as a definition it refers to.
   *
   * @throws ConfigError if a key of the `Config` cannot be evaluated,
   *   unless `options.partialConfig` is set, and BuildError if the values
   *   of `process` or those it is given can't be.
   */
  async session(model: ServiceModelNode, options: BuildOptions = {}): Promise<IBuildSession> {
    const build = new Build(
      this.locator,
      this.env,
      this.read,
      this.root,
      options.substitutes ?? new Map(),
      options.partialConfig === true,
      options.telemetry,
      options.subscribers ?? [],
    );
    await build.prepare(model, options.given ?? {}, options.process ?? {});
    return build;
  }
}

/** How a model is built. */
export type BuildOptions = {
  /**
   * Nodes built in place of others: for each key, its value is built
   * instead, so that every reference to the key, and every collection that
   * holds it, gets the value's instance, such as a test's mock of a
   * connector. The key itself is never built, nor are the values of its
   * attributes evaluated, unless it is the target of its own substitute,
   * which a block written `Type(@id)` whose type takes `$target` receives.
   */
  substitutes?: ReadonlyMap<ServiceModelNode, ServiceModelNode>;
  /**
   * Values by name, as the model writes them, that the expressions of the
   * nodes built read besides `config`, such as a test's `fixtures`: those
   * evaluated at instantiation that a manifest's `instantiationScope` names,
   * and run-time ones whose scope names them. They are evaluated once the
   * `Config` is, as literals are, so that they can read files.
   */
  given?: Readonly<Record<string, ServiceModelValue>>;
  /**
   * Values of `process` that replace the distribution's, by name, such as
   * those a test pins (CORE-045). Each must be one the distribution gives.
   */
  process?: Readonly<Record<string, unknown>>;
  /**
   * Leaves out of `config` each key of the `Config` that can't be evaluated,
   * such as one whose environment variable isn't set, and each key that
   * reads one left out, rather than fail. An expression evaluated at
   * instantiation that may read one of them then fails to build, so that
   * nothing is built with a value missing. A run-time one isn't checked: it
   * is evaluated only when something runs, which such a build isn't for, as
   * the runtime's for a line that runs no command (CLI-016).
   */
  partialConfig?: boolean;
  /**
   * The provider that gives each instance built its telemetry handle,
   * `$telemetry`, in place of the distribution's, such as the one a test
   * records with. Undefined for the distribution's.
   */
  telemetry?: ITelemetryProvider | undefined;
  /**
   * Subscribers that receive the events of each instance built too, beside
   * the distribution's, whatever the level of each event and of its block,
   * such as a test's, which fails on a `telemetry.failed` warning (TEST-016).
   */
  subscribers?: readonly IEventSubscriber[] | undefined;
};

/** A model being built, node by node (`Builder.session`). */
export interface IBuildSession {
  /** The values of the model's `Config`, as its expressions read them (DSL-099). */
  readonly config: Readonly<Record<string, unknown>>;
  /**
   * The instance of a node, of the model or not, built once, with the nodes
   * it needs. The names that the run-time expressions of a node that is not
   * part of the model read are those its own types declare.
   *
   * @throws BuildError naming the node that cannot be built.
   */
  instance(node: ServiceModelNode): Promise<unknown>;
  /**
   * The values that the `%secret(...)%` placeholders of what it built
   * resolved to, each once, which a debug session never shows (NFR-002,
   * DBG-014). The list grows as more is built.
   */
  readonly secrets: readonly string[];
  /**
   * A value the build was given by name, as evaluated, such as a test's
   * `fixtures` (`BuildOptions.given`). Undefined for one it wasn't given.
   */
  value(name: string): unknown;
  /** Closes the connectors it built (CONN-005). */
  close(): Promise<void>;
}

// The state of building one model.
class Build implements IBuildSession {
  // The names in scope for run-time expressions at each node (DSL-092), such
  // as `request` under a route and `params` under a workflow.
  private readonly scopes = new Map<ServiceModelNode, readonly string[]>();
  // Each node is built once, so that every reference to it, such as
  // `workflow = @greet`, gets the same instance.
  private readonly instances = new Map<ServiceModelNode, unknown>();
  // The nodes being built, to report a node that needs itself.
  private readonly building = new Set<ServiceModelNode>();
  // The service's `Config` block and its values (DSL-099).
  private configNode: ServiceModelNode | undefined;
  config: Record<string, unknown> = {};
  // The values given by name, which expressions read besides `config`.
  private given: Record<string, unknown> = {};
  // The values of the secrets read so far (NFR-002).
  readonly secrets: string[] = [];
  // The keys of the Config left out of it (`BuildOptions.partialConfig`).
  private readonly unavailable = new Set<string>();

  constructor(
    private readonly locator: IServiceLocator,
    private readonly env: Environment,
    private readonly read: (path: string) => Promise<string>,
    private readonly root: string | undefined,
    private readonly substitutes: ReadonlyMap<ServiceModelNode, ServiceModelNode>,
    private readonly partialConfig: boolean,
    private readonly telemetry: ITelemetryProvider | undefined,
    private readonly subscribers: readonly IEventSubscriber[],
  ) {}

  // Building takes three passes: collect the names each expression may read,
  // evaluate the service's config, and then build the instances that are
  // asked for, such as the root. A block's children are built before the
  // block itself, and a referenced block when the reference is evaluated.
  // When a block can't be built, the connectors built before it are closed,
  // since nothing else will close them (CONN-005).
  async prepare(
    root: ServiceModelNode,
    given: Readonly<Record<string, ServiceModelValue>>,
    pinned: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    this.collectScopes(root, []);
    // Expressions evaluated at instantiation read `process` where a manifest
    // names it, as the service's Config does (CORE-045), so it is read before
    // the Config is evaluated. The values the build is given are evaluated
    // after the Config.
    const processValues = await this.processValues(pinned);
    this.given = { process: processValues };
    await this.evaluateConfig(root);
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(given)) {
      try {
        values[name] = await this.convert(value, undefined, []);
      } catch (error) {
        throw new BuildError(`Cannot evaluate ${name}: ${messageOf(error)}`, { cause: error });
      }
    }
    this.given = { ...values, process: processValues };
  }

  value(name: string): unknown {
    return this.given[name];
  }

  close(): Promise<void> {
    return this.closeConnectors();
  }

  // The values of `process`: the distribution's, with those pinned in their
  // place, checked against the distribution's schema, so that what the
  // script was validated against holds (DSL-130). A distribution that gives
  // none has a `process` without values.
  private async processValues(pinned: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>> {
    const provider = this.locator.wiring.process;
    const schema = provider?.schema ?? { type: 'object', properties: [] };
    const names = (schema.properties ?? []).map(({ name }) => name);
    const unknown = Object.keys(pinned).filter((name) => !names.includes(name));
    if (unknown.length > 0) {
      const pins = unknown.map((name) => `process.${name}`).join(', ');
      throw new BuildError(`Cannot pin ${pins}, which the distribution doesn't give. It gives: ${listOf(names)}`);
    }
    let values: unknown;
    try {
      values = { ...(provider === undefined ? {} : await provider.getValues()), ...pinned };
    } catch (error) {
      throw new BuildError(`Cannot read the values of process: ${messageOf(error)}`, { cause: error });
    }
    const check = checkValue(schema, values, { what: 'process' });
    if (!check.ok) {
      const problems = check.problems.map(({ message }) => message).join('; ');
      throw new BuildError(`The values of process don't match the distribution's schema: ${problems}`);
    }
    return Object.freeze(check.value as Record<string, unknown>);
  }

  // Closes every connector built so far that holds something. A connector
  // that fails to close doesn't hide the error that stopped the build.
  private async closeConnectors(): Promise<void> {
    const closing = [...this.instances].flatMap(([node, instance]) => {
      const close = node.kind === 'connector' ? (instance as { close?: unknown } | null)?.close : undefined;
      return typeof close === 'function' ? [(close as () => Promise<void>).call(instance)] : [];
    });
    await Promise.allSettled(closing);
  }

  private schemaOf(node: ServiceModelNode): ManifestSchema {
    return this.locator.getType(node.type).schema;
  }

  // Whether a node's type is built with the instance of the definition its
  // id refers to (`$target`).
  private takesTarget(node: ServiceModelNode): boolean {
    return argumentNames(this.locator.getType(node.type).construct).includes('$target');
  }

  private collectScopes(node: ServiceModelNode, scope: readonly string[]): void {
    this.scopes.set(node, scope);
    let schema: ManifestSchema;
    try {
      schema = this.schemaOf(node);
    } catch (error) {
      throw new BuildError(`Cannot build ${describe(node)}: ${messageOf(error)}`, {
        cause: error,
      });
    }
    for (const [name, child] of Object.entries(node.children)) {
      const property = propertyOf(schema, name);
      const inner = [...scope, ...scopeOf(property), ...(Array.isArray(child) ? scopeOf(property?.items) : [])];
      for (const each of [child].flat()) {
        this.collectScopes(each, inner);
      }
    }
  }

  // The service's config is evaluated first, top to bottom, so that every
  // other value can read it (DSL-099). Each expression in it sees the keys
  // above it. A partial config leaves out the keys that fail.
  private async evaluateConfig(root: ServiceModelNode): Promise<void> {
    this.configNode = Object.values(root.children)
      .flat()
      .find((child) => child.kind === 'config');
    if (this.configNode === undefined) {
      return;
    }
    for (const [key, value] of Object.entries(this.configNode.attributes)) {
      try {
        this.config[key] = await this.convert(value, undefined, []);
      } catch (error) {
        if (this.partialConfig) {
          this.unavailable.add(key);
          continue;
        }
        throw new ConfigError(
          `Cannot evaluate config.${key} in ${describe(this.configNode)}: ${messageOf(error)}`,
          key,
          { cause: error },
        );
      }
    }
  }

  instance(node: ServiceModelNode): Promise<unknown> {
    return this.built(node, false);
  }

  // A node's instance, built once. A node that has a substitute gets the
  // substitute's instance instead, unless `own` says it is the target of its
  // own substitute. A node of none of the trees seen so far, such as a
  // test's or a substitute, has its scopes collected first.
  private async built(node: ServiceModelNode, own: boolean): Promise<unknown> {
    // An alias, such as Handler(@check), is the definition it stands for.
    if (node.alias !== undefined) {
      return this.built(node.alias.target, false);
    }
    const substitute = own ? undefined : this.substitutes.get(node);
    if (substitute !== undefined) {
      return this.built(substitute, false);
    }
    if (!this.scopes.has(node)) {
      this.collectScopes(node, []);
    }
    if (this.instances.has(node)) {
      return this.instances.get(node);
    }
    if (this.building.has(node)) {
      throw new BuildError(`${describe(node)} depends on itself`);
    }
    this.building.add(node);
    try {
      const properties = await this.properties(node);
      // A block whose id refers to a definition, such as an agent's
      // Workflow(@id) tool, receives that definition's instance (DSL-107),
      // if its type takes it. A substitute that takes the definition it
      // replaces gets that definition itself.
      const referred = this.takesTarget(node) ? node.target?.target : undefined;
      const target =
        referred === undefined ? undefined : await this.built(referred, this.substitutes.get(referred) === node);
      const instance = await this.locator.instantiate(node.type, {
        id: node.id,
        properties,
        ...(target === undefined ? {} : { target }),
        ...(node.source === undefined ? {} : { source: node.source }),
        ...(this.telemetry === undefined ? {} : { telemetry: this.telemetry }),
        ...(this.subscribers.length === 0 ? {} : { subscribers: this.subscribers }),
      });
      this.instances.set(node, instance);
      return instance;
    } catch (error) {
      if (error instanceof BuildError) {
        throw error;
      }
      throw new BuildError(`Cannot build ${describe(node)}: ${messageOf(error)}`, { cause: error });
    } finally {
      this.building.delete(node);
    }
  }

  // The values of a block's properties: each attribute converted, and each
  // child block built, a child list as an array. The service's config block
  // gets the values evaluated first (DSL-099).
  private async properties(node: ServiceModelNode): Promise<Record<string, unknown>> {
    if (node === this.configNode) {
      return { ...this.config };
    }
    const schema = this.schemaOf(node);
    const scope = this.scopes.get(node) ?? [];
    const properties: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(node.attributes)) {
      properties[name] = await this.convert(value, propertyOf(schema, name), scope);
    }
    for (const [name, child] of Object.entries(node.children)) {
      if (Array.isArray(child)) {
        const items: unknown[] = [];
        for (const each of child) {
          items.push(await this.instance(each));
        }
        properties[name] = items;
      } else {
        properties[name] = await this.instance(child);
      }
    }
    return properties;
  }

  // A value as a constructor receives it. A property that the manifest marks
  // `expression: runtime`, such as a handler's `params`, becomes one resolver
  // that the component calls per request (CORE-037), and so does a request,
  // such as a ConnectorStep's `options` (`requestOf`), whose expressions the
  // DSL has placed where its connector allows them (CONN-008). Anything else
  // is evaluated now, with only `config` in scope.
  private async convert(
    value: ServiceModelValue,
    schema: ManifestSchema | undefined,
    scope: readonly string[],
  ): Promise<unknown> {
    const inner = [...scope, ...scopeOf(schema)];
    if (schema?.['x-tessere']?.schema !== undefined) {
      return this.schemaBlock(value, schema, inner);
    }
    if (schema?.['x-tessere']?.expression === 'runtime' || schema?.['x-tessere']?.requestOf !== undefined) {
      return this.resolver(value, inner);
    }
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) {
        items.push(await this.convert(item, schema?.items, inner));
      }
      return items;
    }
    if (isMarked(value)) {
      this.checkAvailable(value);
      // Instantiation expressions read only `config` (DSL-092), and the
      // values the build is given by name, such as a test's fixtures, and
      // `process` (CORE-045).
      return (await this.compile(value, Object.keys(this.given)))({ ...this.given, config: { ...this.config } });
    }
    const entries: [string, unknown][] = [];
    for (const [key, entry] of Object.entries(value)) {
      entries.push([key, await this.convert(entry, propertyOf(schema, key), inner)]);
    }
    return Object.fromEntries(entries);
  }

  // A schema block, such as a workflow's `Params` (DSL-115): its `schema` is
  // data, the condition of each of its `rules` a resolver, and its other
  // entries, such as a `Result`'s `resolver`, what the manifest declares.
  private async schemaBlock(
    value: ServiceModelValue,
    property: ManifestSchema,
    scope: readonly string[],
  ): Promise<unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || isMarked(value)) {
      return value;
    }
    const entries: [string, unknown][] = [];
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'schema') {
        entries.push([key, structuredClone(entry)]);
      } else if (key === 'rules' && Array.isArray(entry)) {
        const rules: unknown[] = [];
        for (const rule of entry) {
          const { condition = null, error = null, ...rest } = rule as Record<string, ServiceModelValue>;
          rules.push({
            ...((await this.convert(rest, undefined, scope)) as Record<string, unknown>),
            condition: await this.resolver(condition, scope),
            error: await this.convert(error, undefined, scope),
          });
        }
        entries.push([key, rules]);
      } else {
        entries.push([key, await this.convert(entry, propertyOf(property, key), scope)]);
      }
    }
    return Object.fromEntries(entries);
  }

  // A resolver of a value. The values given by name that its scope reads are
  // added to what it is resolved with. One that is a single expression
  // carries its text and place in the script, so that a component can point
  // at it, as an AssertStep whose condition does not hold does. Each says
  // what it reads (`readsOf`).
  private async resolver(value: ServiceModelValue, scope: readonly string[]): Promise<IResolver> {
    const evaluate = await this.compile(value, scope);
    const given = Object.entries(this.given).filter(([name]) => scope.includes(name));
    const values = Object.fromEntries(given);
    const resolve: Evaluate = given.length === 0 ? evaluate : (context) => evaluate({ ...values, ...context });
    const check = readsOf(expressionsIn(value).map((expression) => [expression, this.engineOf(expression)] as const));
    const origin: ResolverOrigin | undefined =
      isMarked(value) && value[SERVICE_MODEL_VALUE_KEY] === 'expression'
        ? { expression: value.source, location: value.location }
        : undefined;
    return {
      resolve,
      ...(origin === undefined ? {} : { origin }),
      get reads() {
        return check().reads;
      },
      get readsComplete() {
        return check().readsComplete;
      },
    };
  }

  // Turns a value into a function of the context, compiling every expression
  // in it once.
  private async compile(value: ServiceModelValue, scope: readonly string[]): Promise<Evaluate> {
    if (value === null || typeof value !== 'object') {
      return () => Promise.resolve(value);
    }
    if (Array.isArray(value)) {
      const items: Evaluate[] = [];
      for (const item of value) {
        items.push(await this.compile(item, scope));
      }
      return async (context) => {
        const results: unknown[] = [];
        for (const item of items) {
          results.push(await item(context));
        }
        return results;
      };
    }
    if (isMarked(value)) {
      return this.compileMarked(value, scope);
    }
    const entries: [string, Evaluate][] = [];
    for (const [key, entry] of Object.entries(value)) {
      entries.push([key, await this.compile(entry, scope)]);
    }
    return async (context) => {
      const results: [string, unknown][] = [];
      for (const [key, entry] of entries) {
        results.push([key, await entry(context)]);
      }
      return Object.fromEntries(results);
    };
  }

  private async compileMarked(value: Marked, scope: readonly string[]): Promise<Evaluate> {
    switch (value[SERVICE_MODEL_VALUE_KEY]) {
      case 'placeholder': {
        const resolved = await this.placeholder(value);
        return () => Promise.resolve(resolved);
      }
      case 'reference': {
        const target = await this.instance(value.target);
        return () => Promise.resolve(target);
      }
      case 'expression': {
        const resolver = this.expression(value, scope);
        return (context) => resolver.resolve(context);
      }
      case 'template': {
        const parts = value.parts.map((part) => (typeof part === 'string' ? part : this.expression(part, scope)));
        return async (context) => {
          const texts: string[] = [];
          for (const part of parts) {
            texts.push(typeof part === 'string' ? part : String(await part.resolve(context)));
          }
          return texts.join('');
        };
      }
    }
  }

  // Refuses a value evaluated at instantiation whose expressions may read a
  // key that a partial config left out, as the whole `config`, or what the
  // engine can't tell, would.
  private checkAvailable(value: Marked): void {
    if (this.unavailable.size === 0) {
      return;
    }
    const kind = value[SERVICE_MODEL_VALUE_KEY];
    const expressions =
      kind === 'expression'
        ? [value]
        : kind === 'template'
          ? value.parts.filter((part): part is ServiceModelExpression => typeof part !== 'string')
          : [];
    for (const expression of expressions) {
      const { reads, readsComplete } = this.engineOf(expression).check(expression.source);
      const missing = [...this.unavailable].filter(
        (key) =>
          !readsComplete ||
          reads.some((read) => read === 'config' || read === `config.${key}` || read.startsWith(`config.${key}.`)),
      );
      if (missing.length > 0) {
        const where = expression.location === undefined ? '' : ` at ${placeOf(expression.location)}`;
        const keys = missing.map((key) => `config.${key}`).join(', ');
        throw new BuildError(`The expression${where} may read ${keys}, which can't be evaluated`);
      }
    }
  }

  private engineOf(expression: ServiceModelExpression): IExpressionEngine {
    const { engines } = this.locator.wiring;
    const engine = Object.hasOwn(engines.engines, expression.engine) ? engines.engines[expression.engine] : undefined;
    if (engine === undefined) {
      throw new Error(`There is no expression engine '${expression.engine}'`);
    }
    return engine;
  }

  private expression(expression: ServiceModelExpression, scope: readonly string[]): IResolver {
    const engine = this.engineOf(expression);
    const names = [...new Set(['config', ...scope])];
    try {
      return engine.compile(expression.source, names);
    } catch (error) {
      const where = expression.location === undefined ? '' : ` at ${placeOf(expression.location)}`;
      throw new Error(`Cannot compile the expression${where}: ${messageOf(error)}`, {
        cause: error,
      });
    }
  }

  // A placeholder's value: the environment variable, else its default, or
  // a file (DSL-052). A variable that is set but empty is a value, so it does
  // not take the default. Secrets are read from the environment for now, like
  // env placeholders.
  private async placeholder({ source, name, default: fallback, location }: ServiceModelPlaceholder): Promise<unknown> {
    if (source === 'file') {
      return this.file(name, location);
    }
    if (source === 'json' || source === 'yaml') {
      const text = await this.file(name, location);
      try {
        return parseData(source, text);
      } catch (error) {
        const read = location === undefined ? '' : `, read at ${placeOf(location)},`;
        throw new Error(`The file '${name}'${read} is not valid ${source.toUpperCase()}: ${messageOf(error)}`, {
          cause: error,
        });
      }
    }
    const value = this.env[name] ?? fallback;
    if (value === undefined) {
      const read = location === undefined ? '' : `, read at ${placeOf(location)},`;
      throw new Error(
        source === 'env'
          ? `The environment variable '${name}'${read} is not set`
          : `The secret '${name}'${read} is not set. Secrets are read from environment variables for now`,
      );
    }
    if (source === 'secret' && value !== '' && !this.secrets.includes(value)) {
      this.secrets.push(value);
    }
    return value;
  }

  // The text of a file that the script reads (DSL-052), or of a data URL
  // (DSL-124). The path is relative to the script that holds it, and must
  // stay inside the project root, or the script's directory without one
  // (DSL-123). The DSL has checked this; the builder checks again, since a
  // service model can be written by hand.
  private async file(path: string, location: SourceLocation | undefined): Promise<string> {
    const read = location === undefined ? '' : `, read at ${placeOf(location)},`;
    if (isDataUrl(path)) {
      try {
        return decodeDataUrl(path);
      } catch (error) {
        throw new Error(`The data URL${read} is not valid: ${messageOf(error)}`, { cause: error });
      }
    }
    const base = resolve(dirname(location?.file ?? join(process.cwd(), 'script')));
    const file = resolve(base, path);
    const boundary = this.root === undefined ? base : resolve(this.root);
    if (isAbsolute(path) || (file !== boundary && !file.startsWith(boundary + sep))) {
      const outside = this.root === undefined ? 'the directory of the script' : 'the project root';
      throw new Error(`The file '${path}'${read} is outside ${outside}`);
    }
    try {
      return await this.read(file);
    } catch (error) {
      throw new Error(`The file '${path}'${read} cannot be read: ${messageOf(error)}`, { cause: error });
    }
  }
}
