import { describe, expect, it } from '@jest/globals';
import { encode, MAX_MESSAGE, MessageReader, ProtocolError } from './Protocol';
import type { Message } from './Protocol';

const request: Message = { seq: 1, type: 'request', command: 'initialize', arguments: { adapterID: 'tessere' } };
const event: Message = { seq: 2, type: 'event', event: 'output', body: { output: 'héllo ‹secret›\n' } };

describe('the framing of messages', () => {
  it('writes a message after its length in bytes, as UTF-8', () => {
    const body = JSON.stringify(event);
    expect(encode(event).toString('utf8')).toBe(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  });

  it('reads messages whatever the chunks they arrive in', () => {
    const bytes = Buffer.concat([encode(request), encode(event)]);
    for (const size of [1, 3, 17, bytes.length]) {
      const reader = new MessageReader();
      const read: Message[] = [];
      for (let start = 0; start < bytes.length; start += size) {
        read.push(...reader.push(bytes.subarray(start, start + size)));
      }
      expect([size, read]).toEqual([size, [request, event]]);
    }
  });

  it('reads a header in any case, beside headers of its own', () => {
    const body = JSON.stringify(request);
    const reader = new MessageReader();
    expect(reader.push(Buffer.from(`X-Other: 1\r\ncontent-length:${Buffer.byteLength(body)}\r\n\r\n${body}`))).toEqual([
      request,
    ]);
  });

  it.each([
    ['a header without a length', 'X-Other: 1\r\n\r\n{}', 'A message has no Content-Length'],
    ['a length too large', `Content-Length: ${MAX_MESSAGE + 1}\r\n\r\n`, 'is too long'],
    ['a body that is not JSON', 'Content-Length: 3\r\n\r\n{x}', 'A message is not JSON'],
    ['a body that is not an object', 'Content-Length: 2\r\n\r\n[]', 'A message is not a JSON object'],
    ['a message of no kind', 'Content-Length: 13\r\n\r\n{"type":"x"} ', 'neither a request, a response nor an event'],
    ['a header that never ends', 'x'.repeat(2000), 'The header of a message is too long'],
  ])('refuses %s', (_, bytes, message) => {
    const reader = new MessageReader();
    expect(() => reader.push(Buffer.from(bytes))).toThrow(ProtocolError);
    expect(() => new MessageReader().push(Buffer.from(bytes))).toThrow(message);
  });
});
