import type {
  ExpressionEngines,
  IEventSubscriber,
  IProcessValues,
  ITelemetryProvider,
  SourceLocation,
} from '@tessere/core';
import type { Manifest, ManifestType } from '@tessere/manifest';

/** A class that implements a type, or a shared service. */
export type Implementation = new (...args: unknown[]) => unknown;

/** Environment variables by name, such as `process.env`. */
export type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The service wiring (FW-004): which types a distribution provides and how
 * they are built, as the DSL and editor tooling read it.
 */
export type ServiceWiring = {
  /** The type of a script's root block, such as `Service`. */
  readonly rootType: string;
  /**
   * The type of a test file's root block, such as `TestSuite`. Undefined for
   * a distribution without tests.
   */
  readonly testRootType?: string;
  /** The component manifests, which define the types (CORE-016). */
  readonly manifests: readonly Manifest[];
  /** The expression engines, by the indicator that selects them (DSL-098). */
  readonly engines: ExpressionEngines;
  /**
   * What a script's `Config` reads as `process` (CORE-045). Undefined for a
   * distribution that gives none, whose `process` has no values.
   */
  readonly process?: IProcessValues;
};

/** The values an instance is built from. */
export type InstanceValues = {
  /** The block's id. Undefined for a block without one. */
  id?: string | undefined;
  /**
   * For a block whose id is a reference, written `Type(@id)` (DSL-107): the
   * instance of the definition it refers to, which the type receives as
   * `$target`.
   */
  target?: unknown;
  /**
   * Where the block is written in the script, which the type receives as
   * `$source`, such as to name it in what it reports. Undefined for a block
   * written in code.
   */
  source?: SourceLocation | undefined;
  /**
   * The values of the type's properties, by name: attributes as data, child
   * blocks as instances, and run-time values as resolvers (CORE-037). A
   * property that is not given is absent or undefined.
   */
  properties: Readonly<Record<string, unknown>>;
  /**
   * The provider that gives the instance its telemetry handle, `$telemetry`,
   * in place of the distribution's, such as the one a test records with.
   * Undefined for the distribution's.
   */
  telemetry?: ITelemetryProvider | undefined;
  /**
   * Subscribers that receive the instance's events too, beside the
   * distribution's, whatever their level, such as a test's. Undefined for
   * none.
   */
  subscribers?: readonly IEventSubscriber[] | undefined;
};

/**
 * The service locator (FW-001): instantiates the types of a distribution by
 * name, with their dependencies injected. `ServiceLocator` implements it.
 */
export interface IServiceLocator {
  /** The service wiring the locator is configured with (FW-004, FW-011). */
  readonly wiring: ServiceWiring;

  /**
   * A type as its manifest declares it, with each `$ref` resolved.
   *
   * @param name A qualified type name, such as `HttpListener/Route` (DSL-073).
   * @throws Error if the distribution has no such type.
   */
  getType(name: string): ManifestType;

  /** @throws Error if the distribution declares no such shared service. */
  getService(name: string): unknown;

  /**
   * Instantiates a type (FW-001). The values are checked against the type's
   * schema first (FW-003), then passed to the class as the type's
   * `construct` says (CORE-020), with shared services injected.
   *
   * @param name A qualified type name, such as `HttpListener/Route`.
   * @throws Error naming each problem with the values, or the error the
   *   class throws.
   */
  instantiate(name: string, values: InstanceValues): Promise<unknown>;
}
