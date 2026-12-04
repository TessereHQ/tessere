// The Debug Adapter Protocol's messages, as far as the session uses them, and
// their framing on a socket: each is JSON, after a `Content-Length` header
// that gives its length in bytes, and a blank line.
// https://microsoft.github.io/debug-adapter-protocol/overview#base-protocol

/** A request of a debugger, such as `setBreakpoints`. */
export type Request = {
  readonly seq: number;
  readonly type: 'request';
  readonly command: string;
  readonly arguments?: unknown;
};

/** The session's answer to a request. */
export type Response = {
  readonly seq: number;
  readonly type: 'response';
  readonly request_seq: number;
  readonly success: boolean;
  readonly command: string;
  readonly message?: string;
  readonly body?: unknown;
};

/** What the session tells a debugger by itself, such as that a thread stopped. */
export type Event = {
  readonly seq: number;
  readonly type: 'event';
  readonly event: string;
  readonly body?: unknown;
};

export type Message = Request | Response | Event;

/** The largest message the session reads: a request is small, so a larger one isn't a debugger's. */
export const MAX_MESSAGE = 16 * 1024 * 1024;

const SEPARATOR = Buffer.from('\r\n\r\n');

/** A stream of bytes isn't the protocol's messages. */
export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}

/** Writes a message as the protocol frames it. */
export function encode(message: Message): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${String(body.length)}\r\n\r\n`, 'ascii'), body]);
}

/** Reads messages from the chunks of a socket, as they arrive. */
export class MessageReader {
  private buffer = Buffer.alloc(0);

  /**
   * The messages that the chunks read so far complete.
   *
   * @throws ProtocolError if the bytes aren't framed as the protocol frames
   *   messages, or a message isn't a JSON object.
   */
  push(chunk: Buffer): Message[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: Message[] = [];
    for (;;) {
      const end = this.buffer.indexOf(SEPARATOR);
      if (end < 0) {
        if (this.buffer.length > 1024) {
          throw new ProtocolError('The header of a message is too long');
        }
        return messages;
      }
      const length = contentLength(this.buffer.subarray(0, end).toString('ascii'));
      const start = end + SEPARATOR.length;
      if (this.buffer.length < start + length) {
        return messages;
      }
      const body = this.buffer.subarray(start, start + length).toString('utf8');
      this.buffer = this.buffer.subarray(start + length);
      messages.push(parse(body));
    }
  }
}

function contentLength(header: string): number {
  let length: number | undefined;
  for (const line of header.split('\r\n')) {
    const match = /^content-length:\s*(\d+)\s*$/i.exec(line);
    if (match !== null) {
      length = Number(match[1]);
    }
  }
  if (length === undefined) {
    throw new ProtocolError('A message has no Content-Length');
  }
  if (length > MAX_MESSAGE) {
    throw new ProtocolError(`A message of ${String(length)} bytes is too long`);
  }
  return length;
}

function parse(body: string): Message {
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    throw new ProtocolError('A message is not JSON');
  }
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    throw new ProtocolError('A message is not a JSON object');
  }
  const { type } = message as { type?: unknown };
  if (type !== 'request' && type !== 'response' && type !== 'event') {
    throw new ProtocolError('A message is neither a request, a response nor an event');
  }
  return message as Message;
}
