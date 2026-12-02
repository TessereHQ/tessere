import { GrpcError } from './Errors';
import { loadProtos } from './Protos';

const ORDERS = `
syntax = "proto3";
package shop.v1;

import "google/protobuf/timestamp.proto";
import "items.proto";

message PlaceOrderRequest {
  repeated Item items = 1;
  google.protobuf.Timestamp at = 2;
}

message PlaceOrderReply {
  string order_id = 1;
}

service Orders {
  rpc PlaceOrder(PlaceOrderRequest) returns (PlaceOrderReply);
  rpc GetOrder(PlaceOrderReply) returns (PlaceOrderRequest) {
    option idempotency_level = NO_SIDE_EFFECTS;
  }
  rpc CancelOrder(PlaceOrderReply) returns (PlaceOrderReply) {
    option idempotency_level = IDEMPOTENT;
  }
  rpc Watch(PlaceOrderReply) returns (stream PlaceOrderRequest);
  rpc Upload(stream PlaceOrderRequest) returns (PlaceOrderReply);
  rpc Chat(stream PlaceOrderRequest) returns (stream PlaceOrderReply);
}
`;

const ITEMS = `
syntax = "proto3";
package shop.v1;

message Item {
  string sku = 1;
}

service Stock {
  rpc Count(Item) returns (Item);
}
`;

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof GrpcError ? error.code : 'not a GrpcError';
  }
  return undefined;
}

describe('loadProtos', () => {
  const schema = loadProtos([ORDERS, ITEMS], 'The test');

  it('reads the services of every file, by their names with their packages', () => {
    expect([...schema.services.keys()]).toEqual(['shop.v1.Orders', 'shop.v1.Stock']);
  });

  it('gives each method its full name, its path, its kind and its types', () => {
    const method = schema.method('shop.v1.Orders/PlaceOrder', 'The test');
    expect(method).toMatchObject({
      service: 'shop.v1.Orders',
      name: 'PlaceOrder',
      fullName: 'shop.v1.Orders/PlaceOrder',
      path: '/shop.v1.Orders/PlaceOrder',
      kind: 'unary',
      idempotent: false,
    });
    expect(method.requestType.name).toBe('shop.v1.PlaceOrderRequest');
    expect(method.responseType.name).toBe('shop.v1.PlaceOrderReply');
  });

  it.each([
    ['Watch', 'server-streaming'],
    ['Upload', 'client-streaming'],
    ['Chat', 'bidi-streaming'],
  ])('gives %s the kind %s', (name, kind) => {
    expect(schema.method(`shop.v1.Orders/${name}`, 'The test').kind).toBe(kind);
  });

  it('marks the methods that their .proto says are safe to repeat', () => {
    expect(schema.method('shop.v1.Orders/GetOrder', 'The test').idempotent).toBe(true);
    expect(schema.method('shop.v1.Orders/CancelOrder', 'The test').idempotent).toBe(true);
  });

  it("resolves a type of another file of the list, and Protocol Buffers' own", () => {
    const type = schema.method('shop.v1.Orders/PlaceOrder', 'The test').requestType;
    expect(type.decode(type.encode({ items: [{ sku: 'a' }], at: '2026-01-01T00:00:00Z' }))).toEqual({
      items: [{ sku: 'a' }],
      at: '2026-01-01T00:00:00Z',
    });
  });

  it('takes the method with a leading /, as its path', () => {
    expect(schema.method('/shop.v1.Stock/Count', 'The test').name).toBe('Count');
  });

  it('names the methods it has when asked for one it has not', () => {
    expect(() => schema.method('shop.v1.Stock/Nope', 'The test')).toThrow(
      "The test: the .proto files declare no method 'shop.v1.Stock/Nope'. They declare 'shop.v1.Orders/PlaceOrder'",
    );
    expect(codeOf(() => schema.method('Nope', 'The test'))).toBe('GRPC_INVALID_PROTO');
  });

  it('names the services it has when asked for one it has not', () => {
    expect(schema.service('shop.v1.Stock', 'The test').methods.size).toBe(1);
    expect(() => schema.service('Stock', 'The test')).toThrow(
      "The test: the .proto files declare no service 'Stock'. They declare 'shop.v1.Orders', 'shop.v1.Stock'",
    );
  });

  it('refuses a type that none of the files declares, saying to give the files it imports', () => {
    expect(() => loadProtos(ORDERS, 'The test')).toThrow(
      /resolves to none of their types: .*Item.*Give every file it imports/,
    );
  });

  it('refuses a file it cannot parse, saying which of the list', () => {
    expect(() => loadProtos([ITEMS, 'message {'], 'The test')).toThrow(
      /^The test: The \.proto file 2 of the list can't be read: /,
    );
    expect(codeOf(() => loadProtos('syntax = ', 'The test'))).toBe('GRPC_INVALID_PROTO');
  });

  it.each([[undefined], [42], [[]], [['a', 1]]])('refuses %j, which is not the text of .proto files', (texts) => {
    expect(() => loadProtos(texts, 'The test')).toThrow(
      'The test: proto must be the text of a .proto file, or a list of them, as %file("service.proto")% reads it',
    );
  });

  it('reads a file without services', () => {
    expect(loadProtos('syntax = "proto3"; message A {}', 'The test').services.size).toBe(0);
  });
});
