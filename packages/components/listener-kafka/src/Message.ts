import type { ConsumedMessage, KafkaFormat } from '@tessere/kafka';
import { FormatError, readBytes } from '@tessere/kafka';

/** A message as expressions read it, as `message`. */
export type MessageValue = {
  readonly topic: string;
  readonly partition: number;
  readonly offset: number;
  /** Read as its route's `keyFormat` says; `null` for none. */
  readonly key: unknown;
  /** Read as its route's `format` says; `null` for none. */
  readonly value: unknown;
  /** Each name with its text, or its texts when it comes more than once. */
  readonly headers: Readonly<Record<string, string | readonly string[]>>;
  /** ISO 8601 in UTC: when its producer made it, or when Kafka appended it. */
  readonly timestamp: string;
};

/** A message read in its topic's formats, as `readMessage` gives it. */
export type ReadMessage = {
  readonly value: MessageValue;
  /** Why it can't be read, if it can't. */
  readonly problem?: string;
  /** What of it can't be read, if anything. */
  readonly unread?: readonly ('key' | 'value')[];
};

/**
 * A message read in its topic's formats: as expressions read it, and why it
 * can't be read, if it can't. A key or a value that can't be read is `null`.
 */
export function readMessage(message: ConsumedMessage, format: KafkaFormat, keyFormat: KafkaFormat): ReadMessage {
  const problems: string[] = [];
  const unread: ('key' | 'value')[] = [];
  const read = (bytes: Uint8Array | null, as: KafkaFormat, what: 'key' | 'value'): unknown => {
    try {
      return readBytes(bytes, as);
    } catch (error) {
      if (!(error instanceof FormatError)) {
        throw error;
      }
      problems.push(`its ${what} can't be read as ${as}: ${error.message}`);
      unread.push(what);
      return null;
    }
  };
  const value: MessageValue = {
    topic: message.topic,
    partition: message.partition,
    offset: message.offset,
    key: read(message.key, keyFormat, 'key'),
    value: read(message.value, format, 'value'),
    headers: message.headers,
    timestamp: new Date(message.timestamp).toISOString(),
  };
  return problems.length === 0 ? { value } : { value, problem: problems.join('; '), unread };
}

const encoder = new TextEncoder();
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function base64(text: unknown, what: string): Uint8Array {
  if (typeof text !== 'string' || !BASE64.test(text)) {
    throw new Error(`${what} must be bytes in Base64`);
  }
  return new Uint8Array(Buffer.from(text, 'base64'));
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

/**
 * The message a test sends a listener (`inject`), as the consumer would give
 * it, and which attempt of it this is.
 *
 * @param topics The topics of the listener's routes.
 * @throws Error if the event is not one the listener can handle.
 */
export function injectedMessage(
  event: unknown,
  topics: readonly string[],
  what: string,
  now: number = Date.now(),
): { message: ConsumedMessage; attempt: number } {
  const given = (typeof event === 'object' && event !== null ? event : {}) as Record<string, unknown>;
  const { topic } = given;
  if (typeof topic !== 'string' || !topics.includes(topic)) {
    throw new Error(
      `${what} has no route for the topic ${typeof topic === 'string' ? `'${topic}'` : String(topic)}. Its topics: ${topics.join(', ')}`,
    );
  }
  if (given.key !== undefined && given.keyBytes !== undefined) {
    throw new Error('A message to send a Kafka listener gives key or keyBytes, not both');
  }
  if (given.value !== undefined && given.bytes !== undefined) {
    throw new Error('A message to send a Kafka listener gives value or bytes, not both');
  }
  const key =
    given.keyBytes !== undefined
      ? base64(given.keyBytes, 'keyBytes')
      : typeof given.key === 'string'
        ? encoder.encode(given.key)
        : null;
  // A text is sent as its UTF-8 bytes, and anything else as its JSON.
  const value =
    given.bytes !== undefined
      ? base64(given.bytes, 'bytes')
      : given.value === undefined
        ? null
        : encoder.encode(typeof given.value === 'string' ? given.value : JSON.stringify(given.value));
  const headers: Record<string, string | string[]> = {};
  for (const [name, header] of Object.entries((given.headers ?? {}) as Record<string, unknown>)) {
    headers[name] = Array.isArray(header) ? header.map(String) : String(header);
  }
  const timestamp =
    given.timestamp === undefined
      ? now
      : typeof given.timestamp === 'string'
        ? Date.parse(given.timestamp)
        : Number.NaN;
  if (Number.isNaN(timestamp)) {
    throw new Error(`timestamp must be a time in ISO 8601, not ${JSON.stringify(given.timestamp)}`);
  }
  return {
    message: {
      topic,
      partition: wholeNumber(given.partition, 'partition', 0, 0),
      offset: wholeNumber(given.offset, 'offset', 0, 0),
      key,
      value,
      headers,
      timestamp,
    },
    attempt: wholeNumber(given.attempt, 'attempt', 1, 1),
  };
}
