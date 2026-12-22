import { randomUUID } from 'node:crypto';
import type {
  BlockSpan,
  Config,
  ICounter,
  IConnector,
  IEventEmitter,
  IHistogram,
  ILogger,
  ISpan,
  ITelemetry,
  SourceLocation,
  TelemetryAttributes,
} from '@tessere/core';
import {
  blockSpan,
  capture,
  capturedBody,
  captures,
  errorCauses,
  errorType,
  headerAttributes,
  NOOP_TELEMETRY,
} from '@tessere/core';
import type { AmqpConnectionSettings, AmqpFormat, AmqpProducer, AmqpSimpleValue, OutgoingMessage } from '@tessere/amqp';
import { AMQP_FORMATS, AmqpError, FormatError, amqpConnection, writeBody, writeSimpleValues } from '@tessere/amqp';
import { createProducer } from './Client';

/** An `AmqpConnector`'s `Config`. */
export type AmqpConnectorConfig = Config &
  AmqpConnectionSettings & {
    /** Milliseconds that connecting, and each send, may take: 30000 if not given. */
    timeout?: number;
    /** Whether it connects and signs in when the service starts: true if not given. */
    verify?: boolean;
  };

/** One of several messages a step sends. */
export type AmqpConnectorMessage = {
  /** Written as the step's `format` says. */
  readonly value: unknown;
  /** A new UUID if not given. */
  readonly messageId?: string;
  readonly correlationId?: string;
  readonly subject?: string;
  /** Names and texts, numbers or booleans. */
  readonly properties?: unknown;
};

/**
 * What a `ConnectorStep` gives the connector in its `options`: the address,
 * and one message, or several as `messages`.
 */
export type AmqpConnectorRequest = {
  readonly address: string;
  readonly value?: unknown;
  /** How a body is written: `json` if not given. */
  readonly format?: AmqpFormat;
  /** The content type to give, in place of the format's. */
  readonly contentType?: string;
  readonly messageId?: string;
  readonly correlationId?: string;
  readonly subject?: string;
  readonly replyTo?: string;
  readonly properties?: unknown;
  /** Message annotations, each named `x-…`. */
  readonly annotations?: unknown;
  /** True if not given. */
  readonly durable?: boolean;
  readonly priority?: number;
  /** Milliseconds a message lives. */
  readonly ttl?: number;
  readonly messages?: readonly AmqpConnectorMessage[];
};

/** What a step stores: the same for one message and several. */
export type AmqpConnectorResponse = {
  readonly address: string;
  /** The message id of the first message, or the only one. */
  readonly messageId: string;
  /** The message id of each message, in order. */
  readonly messages: readonly { readonly messageId: string }[];
};

/** The events an AMQP connector emits. */
export type AmqpConnectorEvent = 'call.completed' | 'call.failed';

/** What an `AmqpConnector` may be made without. */
export type AmqpConnectorOptions = {
  readonly description?: string | undefined;
  /** A producer span for each send, and its duration and messages (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

const TYPE = 'AmqpConnector';
// The application properties that carry the trace on: the connector's own,
// whatever a step gives.
const TRACE_PROPERTIES: ReadonlySet<string> = new Set(['traceparent', 'tracestate']);

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A field that is a text when it is given.
function optionalText(value: unknown, what: string, nonEmpty = false): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || (nonEmpty && value === '')) {
    throw new FormatError(`${what} must be a text${nonEmpty ? ' that is not empty' : ''}`);
  }
  return value;
}

// A field that is a whole number in a range when it is given.
function optionalWhole(value: unknown, what: string, least: number, most: number): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least || value > most) {
    throw new FormatError(`${what} must be a whole number from ${String(least)} to ${String(most)}`);
  }
  return value;
}

/**
 * Sends messages to a broker that speaks AMQP 1.0, such as RabbitMQ or
 * ActiveMQ: the script type `AmqpConnector`. Each step names the address and
 * gives the message, or several, in its options. A step completes once the
 * broker has accepted each message, and stores their message ids.
 */
export class AmqpConnector implements IConnector<AmqpConnectorRequest, AmqpConnectorResponse> {
  private readonly what: string;
  private readonly producer: AmqpProducer;
  private readonly description: string | undefined;
  private readonly telemetry: ITelemetry;
  private readonly durations: IHistogram;
  private readonly sent: ICounter;
  private readonly source: SourceLocation | undefined;
  // The name and attributes of each send's span, built the first time
  // telemetry is on, and kept, since they are the same for every send.
  private named: BlockSpan | undefined;

  /**
   * @param logger The system log, for connections lost and restored.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go with another.
   */
  constructor(
    private readonly id: string,
    private readonly config: AmqpConnectorConfig,
    logger: ILogger,
    private readonly events: IEventEmitter<AmqpConnectorEvent>,
    options: AmqpConnectorOptions = {},
  ) {
    this.what = `AmqpConnector '${id}'`;
    const connection = amqpConnection(config, this.what);
    const { timeout } = config;
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1)) {
      throw new Error(`${this.what}: timeout must be a whole number, 1 or more`);
    }
    for (const warning of connection.warnings) {
      logger.warn(warning, { connector: id });
    }
    this.description = options.description;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.source = options.source;
    this.producer = createProducer({
      connection,
      name: id,
      what: this.what,
      logger,
      logFields: { connector: id },
      timeout,
    });
    this.durations = this.telemetry.histogram('messaging.client.operation.duration', {
      description: 'How long sending messages to an AMQP broker takes',
      duration: true,
    });
    this.sent = this.telemetry.counter('messaging.client.sent.messages', {
      description: 'Messages sent to an AMQP broker',
      unit: '{message}',
    });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return TYPE;
  }

  getConfig(): AmqpConnectorConfig {
    return this.config;
  }

  /**
   * Connects and signs in when the service starts, unless `verify` is false,
   * so that a broker that can't be reached, or a user it refuses, stop the
   * start.
   *
   * @throws AmqpError naming the connector.
   */
  async connect(): Promise<void> {
    if (this.config.verify === false) {
      return;
    }
    await this.producer.connect();
  }

  /**
   * Sends the step's message, or messages, to its address.
   *
   * @throws AmqpError with the code of what went wrong: `AMQP_INVALID_REQUEST`
   *   for a request that isn't one, before anything is sent.
   */
  async do(request: AmqpConnectorRequest): Promise<AmqpConnectorResponse> {
    const start = performance.now();
    const address = typeof request.address === 'string' ? request.address : '';
    let messages: OutgoingMessage[];
    try {
      messages = this.messages(request);
    } catch (error) {
      throw this.failed(address, start, error);
    }
    // While telemetry is off, nothing is built for it (OBS-006).
    const on = this.telemetry.enabled;
    const attributes: TelemetryAttributes = on
      ? {
          'messaging.system': 'amqp',
          'messaging.operation.name': 'send',
          'messaging.destination.name': address,
          'tessere.component.id': this.id,
        }
      : {};
    try {
      if (on) {
        await this.traced(address, messages, attributes, request);
        this.durations.record(since(start), attributes);
        this.sent.add(messages.length, attributes);
      } else {
        await this.producer.send(address, messages);
      }
      const ids = messages.map(({ messageId }) => ({ messageId }));
      const messageId = ids[0]?.messageId ?? '';
      this.events.emit('call.completed', { address, messageId, count: messages.length, duration: since(start) });
      return { address, messageId, messages: ids };
    } catch (error) {
      const failure = this.failed(address, start, error);
      if (on) {
        this.durations.record(since(start), { ...attributes, 'error.type': errorType(failure) });
      }
      throw failure;
    }
  }

  /** Waits for the outcomes of the messages being sent, and closes the connection (CONN-005). */
  async close(): Promise<void> {
    await this.producer.close();
  }

  // A send in a producer span of its own, the innermost of the call, a child of
  // the span of the code that makes it, such as the `ConnectorStep`'s. It is
  // named for the connector as the script reaches it, through a reference,
  // `AmqpConnector(@bus)` (OBS-011), with the attributes that the
  // conventions' name is made of, the operation and the address. The span's
  // own trace goes on with each message, to whoever reads it. While the
  // operator captures `calls`, the span captures what the send sent.
  private traced(
    address: string,
    messages: readonly OutgoingMessage[],
    attributes: TelemetryAttributes,
    request: AmqpConnectorRequest,
  ): Promise<void> {
    const named = this.block();
    const [first] = messages;
    return this.telemetry.span(
      named.name,
      {
        kind: 'producer',
        attributes: {
          ...named.attributes,
          ...attributes,
          'messaging.operation.type': 'send',
          'messaging.batch.message_count': messages.length > 1 ? messages.length : undefined,
          'messaging.message.id': messages.length === 1 ? first?.messageId : undefined,
          'messaging.message.conversation_id': messages.length === 1 ? first?.correlationId : undefined,
        },
      },
      async (span) => {
        const carrier: Record<string, string> = {};
        this.telemetry.inject(carrier);
        const traced =
          Object.keys(carrier).length === 0 ? messages : messages.map((message) => withTrace(message, carrier));
        const exchange = this.capturing(span, request, traced);
        try {
          await this.producer.send(address, traced);
        } catch (error) {
          if (exchange !== undefined) {
            exchange.error = error;
          }
          throw error;
        }
      },
    );
  }

  // Gives a send's span what it sent, which it captures when it ends, if it
  // qualifies (OBS-014): each message's body, as the step gave its value, or,
  // in Base64, as its content type and the size of its bytes; the
  // application properties the operator names, of the messages as they were
  // sent, the trace's among them, never a header of OBS-012; and the causes
  // of the error the send failed with. For several messages, the body lists
  // each message's, in order. Nothing is kept, nor any function made, unless
  // the operator captures `calls` and the span is recording.
  private capturing(
    span: ISpan,
    request: AmqpConnectorRequest,
    messages: readonly OutgoingMessage[],
  ): { error?: unknown } | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const exchange: { error?: unknown } = {};
    capture(span, 'calls', () => {
      const binary = request.format === 'base64';
      const given: readonly { readonly value?: unknown }[] = request.messages ?? [request];
      const bodies = given.map(({ value }, index) => {
        const sent = messages[index];
        return binary ? capturedBody(sent?.body, sent?.contentType) : capturedBody(value);
      });
      return {
        'tessere.error.causes': errorCauses(exchange.error),
        'tessere.messaging.message.body': given.length > 1 ? bodies : bodies[0],
        ...headerAttributes(
          this.telemetry,
          'tessere.messaging.header.',
          messages.flatMap(({ properties }) => properties),
        ),
      };
    });
    return exchange;
  }

  // The name and attributes of each send's span: the connector as the script
  // reaches it, through a reference, `AmqpConnector(@bus)` (OBS-011). The
  // same for every send, so built once, while telemetry is on (OBS-006).
  private block(): BlockSpan {
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.source });
    return this.named;
  }

  // The messages of a request, checked and written as its format says.
  private messages(request: AmqpConnectorRequest): OutgoingMessage[] {
    if (typeof request.address !== 'string' || request.address === '') {
      throw new FormatError('the request has no address');
    }
    const format = request.format ?? 'json';
    if (!AMQP_FORMATS.includes(format)) {
      throw new FormatError(`format must be one of ${AMQP_FORMATS.join(', ')}`);
    }
    const contentType = optionalText(request.contentType, 'contentType', true);
    const replyTo = optionalText(request.replyTo, 'replyTo');
    const durable = request.durable ?? true;
    if (typeof durable !== 'boolean') {
      throw new FormatError('durable must be true or false');
    }
    const priority = optionalWhole(request.priority, 'priority', 0, 255);
    const ttl = optionalWhole(request.ttl, 'ttl', 1, Number.MAX_SAFE_INTEGER);
    const annotations = writeSimpleValues(request.annotations, 'annotations', 'x-');
    const shared = { format, contentType, replyTo, durable, priority, ttl, annotations };
    const hasValue = Object.hasOwn(request, 'value');
    if (hasValue === (request.messages !== undefined)) {
      throw new FormatError('the request must give exactly one of value and messages');
    }
    if (request.messages === undefined) {
      return [message(request, shared, '')];
    }
    const messages: unknown = request.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new FormatError('messages must be a list of at least one message');
    }
    for (const field of ['messageId', 'correlationId', 'subject', 'properties'] as const) {
      if (request[field] !== undefined) {
        throw new FormatError(`with messages, each message gives its own ${field}, not the request`);
      }
    }
    return (messages as readonly unknown[]).map((item, index) => {
      if (typeof item !== 'object' || item === null || !Object.hasOwn(item, 'value')) {
        throw new FormatError(`messages.${String(index)} must be an object with a value`);
      }
      return message(item, shared, `messages.${String(index)}.`);
    });
  }

  // Reports a send that failed, and gives the error to throw for it.
  private failed(address: string, start: number, error: unknown): AmqpError {
    const failure =
      error instanceof AmqpError
        ? error
        : error instanceof FormatError
          ? new AmqpError(`${this.what} can't send the request: ${error.message}`, 'AMQP_INVALID_REQUEST')
          : new AmqpError(`${this.what} could not send to '${address}': ${messageOf(error)}`, 'AMQP_ERROR', undefined, {
              cause: error,
            });
    this.events.emit('call.failed', {
      address,
      code: failure.code,
      condition: failure.condition,
      error: failure.message,
      duration: since(start),
    });
    return failure;
  }
}

type Shared = {
  readonly format: AmqpFormat;
  readonly contentType: string | undefined;
  readonly replyTo: string | undefined;
  readonly durable: boolean;
  readonly priority: number | undefined;
  readonly ttl: number | undefined;
  readonly annotations: readonly (readonly [string, AmqpSimpleValue])[];
};

// One message, from what a step or one of its messages gives, and what the
// step gives all its messages.
function message(
  given: {
    readonly value?: unknown;
    readonly messageId?: unknown;
    readonly correlationId?: unknown;
    readonly subject?: unknown;
    readonly properties?: unknown;
  },
  shared: Shared,
  prefix: string,
): OutgoingMessage {
  const { bytes, contentType } = writeBody(given.value, shared.format, `${prefix}value`);
  return {
    body: bytes,
    contentType: shared.contentType ?? contentType,
    messageId: optionalText(given.messageId, `${prefix}messageId`, true) ?? randomUUID(),
    correlationId: optionalText(given.correlationId, `${prefix}correlationId`),
    subject: optionalText(given.subject, `${prefix}subject`),
    replyTo: shared.replyTo,
    properties: writeSimpleValues(given.properties, `${prefix}properties`),
    annotations: shared.annotations,
    durable: shared.durable,
    priority: shared.priority,
    ttl: shared.ttl,
  };
}

// A message with the trace of the code running now, in place of any trace
// properties it gives.
function withTrace(message: OutgoingMessage, carrier: Readonly<Record<string, string>>): OutgoingMessage {
  return {
    ...message,
    properties: [...message.properties.filter(([name]) => !TRACE_PROPERTIES.has(name)), ...Object.entries(carrier)],
  };
}
