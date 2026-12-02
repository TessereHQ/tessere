import { GrpcError, statusOf } from './Errors';
import { grpc } from './Libraries';
import { STATUS_NAMES, isServerFault, isStatusName, statusCode, statusName } from './Status';

describe('status codes', () => {
  it('number the names as gRPC does', () => {
    for (const name of STATUS_NAMES) {
      expect(statusCode(name)).toBe(grpc.status[name]);
      expect(statusName(grpc.status[name])).toBe(name);
    }
  });

  it('read a number gRPC does not define as UNKNOWN', () => {
    expect(statusName(99)).toBe('UNKNOWN');
  });

  it('tell the names from other values', () => {
    expect(isStatusName('NOT_FOUND')).toBe(true);
    expect(isStatusName('not_found')).toBe(false);
    expect(isStatusName(5)).toBe(false);
  });

  it("tell a server's faults from its client's", () => {
    expect(STATUS_NAMES.filter(isServerFault)).toEqual([
      'UNKNOWN',
      'DEADLINE_EXCEEDED',
      'UNIMPLEMENTED',
      'INTERNAL',
      'UNAVAILABLE',
      'DATA_LOSS',
    ]);
  });
});

describe('statusOf', () => {
  it("reads the status and the server's message of a call's error", () => {
    expect(statusOf({ code: 5, details: 'No such order' })).toEqual({ status: 'NOT_FOUND', details: 'No such order' });
    expect(statusOf({ code: 14 })).toEqual({ status: 'UNAVAILABLE', details: '' });
  });

  it.each([[new Error('x')], ['x'], [null], [{ code: 'ECONNREFUSED' }]])('gives nothing for %j', (error) => {
    expect(statusOf(error)).toBeUndefined();
  });
});

describe('GrpcError', () => {
  it('has its code and status', () => {
    const error = new GrpcError('It failed', 'GRPC_NOT_FOUND', 'NOT_FOUND');
    expect(error).toMatchObject({ message: 'It failed', code: 'GRPC_NOT_FOUND', status: 'NOT_FOUND' });
  });
});
