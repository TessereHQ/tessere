import type {
  ComponentEvent,
  IEventEmitter,
  IEventSubscriber,
  IExecutionContext,
  LogInput,
  LogLevel,
} from '@tessere/core';
import { LOG_LEVEL_NAMES, parseLogLevel, PROGRESS } from '@tessere/core';
import type { ManifestAttributeValue, ManifestEvent, ManifestSchema, ManifestType } from '@tessere/manifest';
import { argumentNames, publicPart } from '@tessere/manifest';

/** An event's level and message, as they are for one instance, and the schema of its data. */
export type EventDeclaration = {
  level: LogLevel;
  /**
   * Undefined for a message that is a run-time value, which the component
   * evaluates and gives each time it emits the event (CORE-039).
   */
  message: string | undefined;
  /** Which fields of its data are safe to show to clients (`x-tessere.public`). */
  data?: ManifestSchema | undefined;
};

export function isSubscriber(value: unknown): value is IEventSubscriber {
  return (
    typeof value === 'object' && value !== null && typeof (value as Partial<IEventSubscriber>).receive === 'function'
  );
}

function isAttribute(value: unknown): value is ManifestAttributeValue {
  return (
    typeof value === 'object' && value !== null && typeof (value as { attribute?: unknown }).attribute === 'string'
  );
}

// Whether an event's message is an attribute that is a run-time value, which
// the component evaluates, and gives each time it emits the event (CORE-039).
function isRuntimeMessage(type: ManifestType, message: string | ManifestAttributeValue): boolean {
  return isAttribute(message) && type.schema.properties?.[message.attribute]?.['x-tessere']?.expression === 'runtime';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The problems with the events a type declares (CORE-039), for a distribution
 * to fail on before any script is built: each level and message is a value or
 * an attribute that can give one, and the type names `$events` if and only if
 * it declares events.
 */
export function eventProblems(type: ManifestType): string[] {
  const problems: string[] = [];
  const events = Object.entries(type.events ?? {});
  const named = argumentNames(type.construct).includes('$events');
  if (events.length > 0 && !named) {
    problems.push('it declares events, but its construct does not name $events');
  }
  if (events.length === 0 && named) {
    problems.push('its construct names $events, but it declares no events');
  }

  // An attribute that gives an event's level must be a property of the type
  // that takes neither expressions nor placeholders, so that the level is
  // fixed for the block (LOG-022), and an enum of levels. One that gives its
  // message must be a property that takes neither too, so that the message is
  // the block's, or else a run-time value, which the component evaluates and
  // gives each time it emits the event.
  const checkAttribute = (event: string, field: 'level' | 'message', { attribute }: ManifestAttributeValue): void => {
    const property = type.schema.properties?.[attribute];
    if (property === undefined) {
      problems.push(
        `the ${field} of the event '${event}' is the attribute '${attribute}', which the type does not have`,
      );
      return;
    }
    const options = property['x-tessere'];
    const evaluated = options?.expression !== undefined || options?.placeholders === true;
    const runtime = options?.expression === 'runtime';
    if (field === 'level' && evaluated) {
      problems.push(`the level of the event '${event}' is the attribute '${attribute}', which can be an expression`);
    }
    if (field === 'message' && evaluated && !runtime) {
      problems.push(
        `the message of the event '${event}' is the attribute '${attribute}', which can be an expression or a placeholder, but is not a run-time value`,
      );
    }
    const levels: readonly unknown[] = LOG_LEVEL_NAMES;
    const enumOfLevels = property.enum?.every((value) => levels.includes(value)) === true;
    if (field === 'level' && !enumOfLevels) {
      problems.push(
        `the level of the event '${event}' is the attribute '${attribute}', which is not an enum of levels`,
      );
    }
  };

  for (const [name, event] of events) {
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(name)) {
      problems.push(`the event name '${name}' is not lower-case words separated by dots, such as 'request.completed'`);
    }
    if (isAttribute(event.level)) {
      checkAttribute(name, 'level', event.level);
    } else if (!(LOG_LEVEL_NAMES as readonly unknown[]).includes(event.level)) {
      problems.push(`the event '${name}' has the level '${event.level}', which is not a level`);
    }
    if (isAttribute(event.message)) {
      checkAttribute(name, 'message', event.message);
    } else if (typeof event.message !== 'string' || event.message === '') {
      problems.push(`the event '${name}' has no message`);
    }
  }
  return problems;
}

/**
 * The level and message of each event a type declares, for one instance: an
 * `{ attribute }` is replaced by the value the block gives for it (CORE-039).
 * A message that is a run-time value is left undefined: the component gives
 * it each time it emits the event.
 *
 * @throws Error if the block does not give an attribute an event needs.
 */
export function declarationsOf(
  type: ManifestType,
  properties: Readonly<Record<string, unknown>>,
): Map<string, EventDeclaration> {
  const valueOf = (event: string, field: string, value: string | ManifestAttributeValue): string => {
    if (!isAttribute(value)) {
      return value;
    }
    const given = properties[value.attribute];
    if (typeof given !== 'string') {
      throw new Error(`The ${field} of the event '${event}' is the attribute '${value.attribute}', which is not given`);
    }
    return given;
  };
  const declarations = new Map<string, EventDeclaration>();
  for (const [name, event] of Object.entries<ManifestEvent>(type.events ?? {})) {
    declarations.set(name, {
      level: parseLogLevel(valueOf(name, 'level', event.level)),
      message: isRuntimeMessage(type, event.message) ? undefined : valueOf(name, 'message', event.message),
      data: event.data,
    });
  }
  return declarations;
}

// A copy of data, so that what a progress channel sends later is the data as
// it was emitted. Data that cannot be copied, such as a function, is kept.
function copyOf(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/**
 * The emitter of one instance (FW-012). It accepts the events the instance's
 * type declares, and delivers each one to every subscriber, synchronously and
 * in the async context of the code that emitted it, so that a subscriber can
 * read the session context. It also offers each one to the progress channel
 * of the code that emitted it, if that code has one (`PROGRESS`).
 */
export class EventEmitter implements IEventEmitter {
  /**
   * @param type The type that declares the events, such as `HttpListener`.
   * @param component The instance's id. Undefined for a block without one.
   */
  constructor(
    private readonly type: string,
    private readonly component: string | undefined,
    private readonly declarations: ReadonlyMap<string, EventDeclaration>,
    private readonly subscribers: readonly IEventSubscriber[],
    private readonly context?: IExecutionContext,
  ) {}

  emit(name: string, data?: LogInput, message?: string): void {
    const declaration = this.declarations.get(name);
    if (declaration === undefined) {
      // A programming error in the component, for its tests to find (LOG-024).
      throw new Error(`The type '${this.type}' does not declare the event '${name}'`);
    }
    // So is a message given for an event whose message the type declares, or
    // one left out for an event whose message is a run-time value (CORE-039).
    if (declaration.message !== undefined && message !== undefined) {
      throw new Error(
        `The event '${name}' was emitted with a message, but the type '${this.type}' declares its message`,
      );
    }
    const text = declaration.message ?? message;
    if (text === undefined) {
      throw new Error(
        `The event '${name}' was emitted without a message, which the type '${this.type}' declares as a run-time value`,
      );
    }
    const progress = this.context?.get(PROGRESS);
    const scope = progress === undefined ? undefined : this.context?.scope();
    const offered = progress !== undefined && scope !== undefined && progress.accepts(name, scope);
    if (this.subscribers.length === 0 && !offered) {
      return;
    }

    // Data given as a factory is built when a subscriber first reads it, and
    // only once (LOG-025). A factory that throws gives the error as the data,
    // so that the event is still delivered.
    let built = false;
    let value: unknown;
    const event: ComponentEvent = {
      name,
      type: this.type,
      component: this.component,
      level: declaration.level,
      message: text,
      get data(): unknown {
        if (!built) {
          built = true;
          try {
            value = typeof data === 'function' ? (data as () => unknown)() : data;
          } catch (error) {
            value = { logEventFailed: messageOf(error) };
          }
        }
        return value;
      },
    };

    // A subscriber that fails must not affect the component or the other
    // subscribers (LOG-024). It may be the logger itself, so the failure is
    // reported on stderr.
    for (const subscriber of this.subscribers) {
      try {
        // `receive` is synchronous, but a subscriber written as an async
        // function returns a promise, whose rejection is caught too.
        const receive: (event: ComponentEvent) => unknown = subscriber.receive.bind(subscriber);
        const result = receive(event);
        if (result instanceof Promise) {
          result.catch((error: unknown) => {
            console.error(`An event subscriber failed on '${name}':`, error);
          });
        }
      } catch (error) {
        console.error(`An event subscriber failed on '${name}':`, error);
      }
    }

    // The channel decides what reaches its client; a channel that fails must
    // not affect the component, as a subscriber must not.
    if (offered) {
      try {
        progress.event({
          name,
          type: this.type,
          component: this.component,
          message: text,
          workflow: scope.workflowId,
          step: scope.stepId,
          data: copyOf(event.data),
          public: publicPart(declaration.data, event.data),
        });
      } catch (error) {
        console.error(`A progress channel failed on '${name}':`, error);
      }
    }
  }
}
