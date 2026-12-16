import { ValueError } from './Errors';
import { grpc } from './Libraries';
import { mergeMetadata, readMetadata, toGrpcMetadata, writeMetadata } from './Metadata';

function problemsOf(value: unknown): readonly string[] {
  try {
    writeMetadata(value, 'metadata');
  } catch (error) {
    if (error instanceof ValueError) {
      return error.problems;
    }
    throw error;
  }
  return [];
}

describe('readMetadata', () => {
  it("reads names in lower case, bytes as Base64, and leaves out gRPC's own", () => {
    const metadata = new grpc.Metadata();
    metadata.add('X-Request-Id', 'r1');
    metadata.add('trace-bin', Buffer.from([1, 2, 3]));
    metadata.add('content-type', 'application/grpc');
    metadata.add('user-agent', 'grpc-node-js');
    metadata.add('grpc-timeout', '1S');
    expect(readMetadata(metadata)).toEqual({ 'x-request-id': 'r1', 'trace-bin': 'AQID' });
  });

  // As a call gives them: Node's HTTP/2 joins a text name's values, and
  // grpc-js splits a binary name's.
  it('joins the values of a text name given twice with ", ", and keeps those of a binary name a list', () => {
    const metadata = new grpc.Metadata();
    metadata.add('tag', 'a');
    metadata.add('tag', 'b, c');
    metadata.add('trace-bin', Buffer.from([1]));
    metadata.add('trace-bin', Buffer.from([2]));
    expect(readMetadata(metadata)).toEqual({ tag: 'a, b, c', 'trace-bin': ['AQ==', 'Ag=='] });
  });

  it('joins the values of a repeated cookie with "; ", as Node\'s HTTP/2 does', () => {
    const metadata = new grpc.Metadata();
    metadata.add('cookie', 'a=1');
    metadata.add('cookie', 'b=2');
    expect(readMetadata(metadata)).toEqual({ cookie: 'a=1; b=2' });
  });

  it('reads no metadata as none', () => {
    expect(readMetadata(undefined)).toEqual({});
  });
});

describe('writeMetadata', () => {
  it('takes texts, numbers, booleans and lists of them, bytes for a name ending in -bin, and lower-cases names', () => {
    const entries = writeMetadata(
      { 'X-Tenant': 'acme', retries: 2, debug: true, tag: ['a', 'b'], 'key-bin': 'AQID', gone: null, none: undefined },
      'metadata',
    );
    expect(entries).toEqual([
      ['x-tenant', 'acme'],
      ['retries', '2'],
      ['debug', 'true'],
      ['tag', 'a'],
      ['tag', 'b'],
      ['key-bin', Buffer.from([1, 2, 3])],
    ]);
    expect(readMetadata(toGrpcMetadata(entries))).toEqual({
      'x-tenant': 'acme',
      retries: '2',
      debug: 'true',
      tag: 'a, b',
      'key-bin': 'AQID',
    });
  });

  it('takes no metadata as none', () => {
    expect(writeMetadata(undefined, 'metadata')).toEqual([]);
    expect(writeMetadata(null, 'metadata')).toEqual([]);
  });

  it.each([
    ['x', ['metadata must be an object of names and values']],
    [['a'], ['metadata must be an object of names and values']],
    [{ 'a b': 'x' }, ['metadata.a b: a name of metadata is letters, digits, -, _ and .']],
    [{ 'grpc-status': '0' }, ["metadata.grpc-status: grpc-status is gRPC's own, which it sets itself"]],
    [{ 'Content-Type': 'x' }, ["metadata.Content-Type: content-type is gRPC's own, which it sets itself"]],
    [{ a: { b: 1 } }, ['metadata.a must be a text']],
    [{ a: ['x', {}] }, ['metadata.a[1] must be a text']],
    [{ a: 'é' }, ['metadata.a must be printable ASCII; send other bytes under a name that ends in -bin']],
    [{ 'a-bin': 'not base64!' }, ['metadata.a-bin must be bytes in Base64, as its name ends in -bin']],
  ])('refuses %j', (value, problems) => {
    expect(problemsOf(value)).toEqual(problems);
  });
});

describe('mergeMetadata', () => {
  it('replaces every value of a name the later metadata gives', () => {
    expect(
      mergeMetadata(
        [
          ['a', '1'],
          ['b', '1'],
          ['b', '2'],
        ],
        [
          ['b', '3'],
          ['c', '1'],
        ],
      ),
    ).toEqual([
      ['a', '1'],
      ['b', '3'],
      ['c', '1'],
    ]);
  });
});
