import type { AmqpBody, AmqpFormat, ConsumedMessage } from '@tessere/amqp';
import { FormatError, readBody } from '@tessere/amqp';

/** A message as expressions read it, as `message`. */
export type MessageValue = {
  /** The address its route reads. */
  readonly address: string;
  /** Its body, read as its route's `format` says; `null` for none. */
  readonly value: unknown;
  readonly messageId: string | null;
  readonly correlationId: string | null;
  readonly subject: string | null;
  readonly replyTo: string | null;
  readonly to: string | null;
  readonly contentType: string | null;
  /** Its application properties. */
  readonly properties: Readonly<Record<string, unknown>>;
  /** Its message annotations, such as RabbitMQ's `x-routing-key`. */
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly durable: boolean;
  readonly priority: number;
  /** How many of its deliveries failed before, as the broker counts them. */
  readonly deliveryCount: number;
  /** ISO 8601 in UTC: when its publisher made it. */
  readonly creationTime: string | null;
};

/**
 * A message read in its address's format: as expressions read it, and why
 * its body can't be read, if it can't. A body that can't be read is `null`.
 */
export function readMessage(message: ConsumedMessage, format: AmqpFormat): { value: MessageValue; problem?: string } {
  let body: unknown = null;
  let problem: string | undefined;
  try {
    body = readBody(message.body, format);
  } catch (error) {
    if (!(error instanceof FormatError)) {
      throw error;
    }
    problem = `${error.message}, as ${format} reads it`;
  }
  const value: MessageValue = {
    address: message.address,
    value: body,
    messageId: message.messageId,
    correlationId: message.correlationId,
    subject: message.subject,
    replyTo: message.replyTo,
    to: message.to,
    contentType: message.contentType,
    properties: message.properties,
    annotations: message.annotations,
    durable: message.durable,
    priority: message.priority,
    deliveryCount: message.deliveryCount,
    creationTime: message.creationTime === null ? null : new Date(message.creationTime).toISOString(),
  };
  return problem === undefined ? { value } : { value, problem };
}

const encoder = new TextEncoder();
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function text(value: unknown, what: string): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`${what} must be a text`);
  }
  return value;
}

function wholeNumber(value: unknown, what: string, least: number, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least) {
    throw new Error(`${what} must be a whole number, ${String(least)} or more`);
  }
  return value;
}

function object(value: unknown, what: string): Readonly<Record<string, unknown>> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

/**
 * The message a test sends a listener (`inject`), as the consumer would give
 * it, and which attempt of it this is.
 *
 * @param addresses The addresses of the listener's routes.
 * @throws Error if the event is not one the listener can handle.
 */
export function injectedMessage(
  event: unknown,
  addresses: readonly string[],
  what: string,
  now: number = Date.now(),
): { message: ConsumedMessage; attempt: number } {
  const given = (typeof event === 'object' && event !== null ? event : {}) as Record<string, unknown>;
  const { address } = given;
  if (typeof address !== 'string' || !addresses.includes(address)) {
    throw new Error(
      `${what} has no route for the address ${typeof address === 'string' ? `'${address}'` : String(address)}. Its addresses: ${addresses.join(', ')}`,
    );
  }
  if (given.value !== undefined && given.bytes !== undefined) {
    throw new Error('A message to send an AMQP listener gives value or bytes, not both');
  }
  let body: AmqpBody = { kind: 'none' };
  if (given.bytes !== undefined) {
    if (typeof given.bytes !== 'string' || !BASE64.test(given.bytes)) {
      throw new Error('bytes must be bytes in Base64');
    }
    body = { kind: 'data', bytes: new Uint8Array(Buffer.from(given.bytes, 'base64')) };
  } else if (given.value !== undefined) {
    // A text is sent as its UTF-8 bytes, and anything else as its JSON.
    body = {
      kind: 'data',
      bytes: encoder.encode(typeof given.value === 'string' ? given.value : JSON.stringify(given.value)),
    };
  }
  const creationTime =
    given.creationTime === undefined
      ? now
      : typeof given.creationTime === 'string'
        ? Date.parse(given.creationTime)
        : Number.NaN;
  if (Number.isNaN(creationTime)) {
    throw new Error(`creationTime must be a time in ISO 8601, not ${JSON.stringify(given.creationTime)}`);
  }
  if (given.durable !== undefined && typeof given.durable !== 'boolean') {
    throw new Error('durable must be true or false');
  }
  return {
    message: {
      address,
      body,
      messageId: text(given.messageId, 'messageId'),
      correlationId: text(given.correlationId, 'correlationId'),
      subject: text(given.subject, 'subject'),
      replyTo: text(given.replyTo, 'replyTo'),
      to: text(given.to, 'to'),
      contentType: text(given.contentType, 'contentType'),
      creationTime,
      properties: object(given.properties, 'properties'),
      annotations: object(given.annotations, 'annotations'),
      durable: given.durable ?? true,
      priority: wholeNumber(given.priority, 'priority', 0, 4),
      deliveryCount: wholeNumber(given.deliveryCount, 'deliveryCount', 0, 0),
      size: body.kind === 'data' ? body.bytes.byteLength : undefined,
    },
    attempt: wholeNumber(given.attempt, 'attempt', 1, 1),
  };
}
