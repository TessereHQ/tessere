import type { Schema } from './Schema';

/**
 * What a script's `Config` reads as `process` (CORE-045): facts about the
 * process that runs the service, such as how many CPUs it may use, which the
 * distribution chooses. A distribution names the shared service that gives
 * them under `process` in its service definition.
 */
export interface IProcessValues {
  /**
   * The shape of the values: an object schema whose properties are the names
   * on `process`. It is read when a script is validated, without the service
   * being started, so that an expression that reads a name the distribution
   * doesn't give is reported then (DSL-130).
   */
  readonly schema: Schema;

  /**
   * The values, as plain JSON data. The runtime reads them once, when the
   * service starts and before it evaluates the `Config`, and checks them
   * against the schema.
   */
  getValues(): Readonly<Record<string, unknown>> | Promise<Readonly<Record<string, unknown>>>;
}
