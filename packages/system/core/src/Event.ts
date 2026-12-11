import type { LogInput, LogLevel } from './Logger';

/**
 * One occurrence of an event that a component's type declares in its manifest
 * (CORE-039, CORE-040). The emitter fills in everything but the data from the
 * declaration and the instance, and the message too, unless the component
 * gives it.
 */
export type ComponentEvent = {
  /** The event's name, such as `request.completed` (LOG-023). */
  readonly name: string;
  /** The type that declares the event, such as `HttpListener`. */
  readonly type: string;
  /** The id of the instance that emitted it. Undefined for a block without one. */
  readonly component: string | undefined;
  /** The level the declaration gives the event (LOG-022). */
  readonly level: LogLevel;
  /**
   * The message the declaration gives the event, or the one the component
   * gave when it emitted it, for an event whose message is a run-time value,
   * as a log step's is (CORE-039).
   */
  readonly message: string;
  /**
   * The event's data. Data emitted as a `LogFactory` is built when a subscriber
   * first reads it, and only once (LOG-025). If the factory returns a promise,
   * this is that promise.
   */
  readonly data: unknown;
};

/**
 * What a component emits its events through (CORE-040). It belongs to one
 * instance, and accepts only the events the instance's type declares.
 *
 * `Name` lets a component list the events it emits, so that the compiler
 * checks the names it passes.
 */
export interface IEventEmitter<Name extends string = string> {
  /**
   * Emits an event to every subscriber, and returns without waiting for them
   * (LOG-024).
   *
   * @param data Plain data that can be written as JSON, or a `LogFactory` that
   *   builds it (LOG-025).
   * @param message The event's message, as the component evaluated it, for an
   *   event whose type declares its message as a run-time value, as a log
   *   step's is (CORE-039). Left out for any other event, whose message the
   *   declaration gives.
   * @throws Error if the instance's type does not declare the event, or if
   *   the message is left out for an event whose message is a run-time value,
   *   or given for any other.
   */
  emit(name: Name, data?: LogInput, message?: string): void;
}

/**
 * What receives the events components emit, such as the logger (CORE-041). It
 * is called synchronously, in the async context of the code that emitted the
 * event, so that it can read the session context.
 */
export interface IEventSubscriber {
  receive(event: ComponentEvent): void;
}
