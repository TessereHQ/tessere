import type {
  Config,
  ICounter,
  IConnector,
  IEventEmitter,
  IHistogram,
  ILogger,
  ITelemetry,
  TelemetryAttributes,
} from '@tessere/core';
import { errorType, NOOP_TELEMETRY } from '@tessere/core';
import type {
  KafkaCompression,
  KafkaConnectionSettings,
  KafkaFormat,
  KafkaProducer,
  ProducedRecord,
  RecordPosition,
} from '@tessere/kafka';
import { FormatError, KAFKA_FORMATS, KafkaError, kafkaConnection, writeBytes, writeHeaders } from '@tessere/kafka';
import { createProducer } from './Client';

/** A `KafkaConnector`'s `Config`. */
export type KafkaConnectorConfig = Config &
  KafkaConnectionSettings & {
    /** The name it gives Kafka. The connector's id if not given. */
    clientId?: string;
    /** How it compresses what it sends: `none` if not given. */
    compression?: KafkaCompression;
    /** Milliseconds a step's send may take, the client's own retries included: 30000 if not given. */
    timeout?: number;
    /** Whether it connects and signs in when the service starts: true if not given. */
    verify?: boolean;
  };

/** One of several messages a step sends. */
export type KafkaConnectorMessage = {
  /** Written as the step's `keyFormat` says. Without it, the message has none. */
  readonly key?: unknown;
  /** Written as the step's `format` says: `null` for none, a tombstone. */
  readonly value: unknown;
  /** Names and texts, numbers or booleans, or lists of them. */
  readonly headers?: unknown;
  readonly partition?: number;
};

/**
 * What a `ConnectorStep` gives the connector in its `options`: the topic, and
 * one message, or several as `messages`.
 */
export type KafkaConnectorRequest = {
  readonly topic: string;
  readonly key?: unknown;
  readonly value?: unknown;
  readonly headers?: unknown;
  readonly partition?: number;
  /** How a value is written: `json` if not given. */
  readonly format?: KafkaFormat;
  /** How a key is written: `text` if not given. */
  readonly keyFormat?: KafkaFormat;
  readonly messages?: readonly KafkaConnectorMessage[];
};

/** What a step stores: the same for one message and several. */
export type KafkaConnectorResponse = {
  readonly topic: string;
  /** Where the first message, or the only one, was written. */
  readonly partition: number;
  readonly offset: number;
  /** Where each message was written, in order. */
  readonly messages: readonly RecordPosition[];
};

/** The events a Kafka connector emits. */
export type KafkaConnectorEvent = 'call.completed' | 'call.failed';

/** What a `KafkaConnector` may be made without. */
export type KafkaConnectorOptions = {
  readonly description?: string | undefined;
  /** A producer span for each send, and its duration and messages (OBS-003, OBS-004). Undefined to record nothing. */
  readonly telemetry?: ITelemetry | undefined;
};

const TYPE = 'KafkaConnector';
// The headers that carry the trace on: the connector's own, whatever a step
// gives.
const TRACE_HEADERS: ReadonlySet<string> = new Set(['traceparent', 'tracestate']);

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Sends messages to Kafka topics: the script type `KafkaConnector`. Each step
 * names the topic and gives the message, or several, in its options. Kafka
 * writes each message once, in order, and the step stores where. A topic that
 * doesn't exist fails the step: the connector never has Kafka create one.
 */
export class KafkaConnector implements IConnector<KafkaConnectorRequest, KafkaConnectorResponse> {
  private readonly what: string;
  private readonly producer: KafkaProducer;
  private readonly description: string | undefined;
  private readonly telemetry: ITelemetry;
  private readonly durations: IHistogram;
  private readonly sent: ICounter;

  /**
   * @param logger The system log, for what the client reports beside a send.
   * @throws Error if a setting is missing, holds what it can't, or doesn't go with another.
   */
  constructor(
    private readonly id: string,
    private readonly config: KafkaConnectorConfig,
    logger: ILogger,
    private readonly events: IEventEmitter<KafkaConnectorEvent>,
    options: KafkaConnectorOptions = {},
  ) {
    this.what = `KafkaConnector '${id}'`;
    const connection = kafkaConnection(config, this.what);
    for (const warning of connection.warnings) {
      logger.warn(warning, { connector: id });
    }
    this.description = options.description;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.producer = createProducer({
      connection,
      clientId: config.clientId ?? id,
      compression: config.compression,
      timeout: config.timeout,
      logger,
      what: this.what,
      logFields: { connector: id },
    });
    this.durations = this.telemetry.histogram('messaging.client.operation.duration', {
      description: 'How long sending messages to Kafka takes',
      duration: true,
    });
    this.sent = this.telemetry.counter('messaging.client.sent.messages', {
      description: 'Messages sent to Kafka',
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

  getConfig(): KafkaConnectorConfig {
    return this.config;
  }

  /**
   * Connects and signs in when the service starts, unless `verify` is false,
   * so that a broker that can't be reached, or credentials that are refused,
   * stop the start.
   *
   * @throws KafkaError naming the connector.
   */
  async connect(): Promise<void> {
    if (this.config.verify === false) {
      return;
    }
    await this.producer.connect();
  }

  /**
   * Sends the step's message, or messages, to its topic.
   *
   * @throws KafkaError with the code of what went wrong: `KAFKA_INVALID_REQUEST`
   *   for a request that isn't one, before anything is sent.
   */
  async do(request: KafkaConnectorRequest): Promise<KafkaConnectorResponse> {
    const start = performance.now();
    const topic = typeof request.topic === 'string' ? request.topic : '';
    let records: ProducedRecord[];
    try {
      records = this.records(request);
    } catch (error) {
      throw this.failed(topic, start, error);
    }
    // While telemetry is off, nothing is built for it (OBS-006).
    const on = this.telemetry.enabled;
    const attributes: TelemetryAttributes = on
      ? {
          'messaging.system': 'kafka',
          'messaging.operation.name': 'send',
          'messaging.destination.name': topic,
          'tessere.component.id': this.id,
        }
      : {};
    try {
      const positions = on
        ? await this.telemetry.span(
            `send ${topic}`,
            {
              kind: 'producer',
              attributes: {
                ...attributes,
                'messaging.operation.type': 'send',
                'messaging.batch.message_count': records.length > 1 ? records.length : undefined,
              },
            },
            async (span) => {
              // The trace of the send goes on with each message, to whoever reads it.
              const carrier: Record<string, string> = {};
              this.telemetry.inject(carrier);
              const traced =
                Object.keys(carrier).length === 0 ? records : records.map((record) => withTrace(record, carrier));
              const written = await this.producer.send(topic, traced);
              span.setAttributes({ 'messaging.destination.partition.id': String(written[0]?.partition) });
              return written;
            },
          )
        : await this.producer.send(topic, records);
      if (on) {
        this.durations.record(since(start), attributes);
        this.sent.add(positions.length, attributes);
      }
      const [first] = positions;
      if (first === undefined) {
        throw new Error('Kafka gave no position for the messages');
      }
      this.events.emit('call.completed', {
        topic,
        partition: first.partition,
        offset: first.offset,
        count: positions.length,
        duration: since(start),
      });
      return { topic, partition: first.partition, offset: first.offset, messages: positions };
    } catch (error) {
      const failure = this.failed(topic, start, error);
      if (on) {
        this.durations.record(since(start), { ...attributes, 'error.type': errorType(failure) });
      }
      throw failure;
    }
  }

  /** Waits for the messages being sent, and disconnects (CONN-005). */
  async close(): Promise<void> {
    await this.producer.close();
  }

  // The records of a request, checked and written as their formats say.
  private records(request: KafkaConnectorRequest): ProducedRecord[] {
    if (typeof request.topic !== 'string' || request.topic === '') {
      throw new FormatError('the request has no topic');
    }
    const format = request.format ?? 'json';
    const keyFormat = request.keyFormat ?? 'text';
    for (const [name, value] of [
      ['format', format],
      ['keyFormat', keyFormat],
    ] as const) {
      if (!KAFKA_FORMATS.includes(value)) {
        throw new FormatError(`${name} must be one of ${KAFKA_FORMATS.join(', ')}`);
      }
    }
    const hasValue = Object.hasOwn(request, 'value');
    if (hasValue === (request.messages !== undefined)) {
      throw new FormatError('the request must give exactly one of value and messages');
    }
    if (request.messages === undefined) {
      return [record(request, format, keyFormat, '')];
    }
    const messages: unknown = request.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new FormatError('messages must be a list of at least one message');
    }
    for (const field of ['key', 'headers', 'partition'] as const) {
      if (request[field] !== undefined) {
        throw new FormatError(`with messages, each message gives its own ${field}, not the request`);
      }
    }
    return (messages as readonly unknown[]).map((message, index) => {
      if (typeof message !== 'object' || message === null || !Object.hasOwn(message, 'value')) {
        throw new FormatError(`messages.${String(index)} must be an object with a value`);
      }
      return record(message, format, keyFormat, `messages.${String(index)}.`);
    });
  }

  // Reports a send that failed, and gives the error to throw for it.
  private failed(topic: string, start: number, error: unknown): KafkaError {
    const failure =
      error instanceof KafkaError
        ? error
        : error instanceof FormatError
          ? new KafkaError(`${this.what} can't send the request: ${error.message}`, 'KAFKA_INVALID_REQUEST')
          : new KafkaError(
              `${this.what} could not send to the topic '${topic}': ${messageOf(error)}`,
              'KAFKA_ERROR',
              undefined,
              {
                cause: error,
              },
            );
    this.events.emit('call.failed', {
      topic,
      code: failure.code,
      kafkaError: failure.kafkaError,
      error: failure.message,
      duration: since(start),
    });
    return failure;
  }
}

// One record, from what a step or one of its messages gives.
function record(
  message: {
    readonly key?: unknown;
    readonly value?: unknown;
    readonly headers?: unknown;
    readonly partition?: number;
  },
  format: KafkaFormat,
  keyFormat: KafkaFormat,
  prefix: string,
): ProducedRecord {
  const { partition } = message;
  if (partition !== undefined && (!Number.isInteger(partition) || partition < 0)) {
    throw new FormatError(`${prefix}partition must be a whole number, 0 or more`);
  }
  return {
    key: message.key === undefined ? null : writeBytes(message.key, keyFormat, `${prefix}key`),
    value: writeBytes(message.value, format, `${prefix}value`),
    headers: writeHeaders(message.headers, `${prefix}headers`),
    ...(partition === undefined ? {} : { partition }),
  };
}

// A record with the trace of the code running now, in place of any trace
// headers it gives.
function withTrace(record: ProducedRecord, carrier: Readonly<Record<string, string>>): ProducedRecord {
  return {
    ...record,
    headers: [...record.headers.filter(([name]) => !TRACE_HEADERS.has(name)), ...Object.entries(carrier)],
  };
}
