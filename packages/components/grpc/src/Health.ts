import type { Grpc } from './Libraries';
import { grpc } from './Libraries';
import { loadProtos } from './Protos';
import type { GrpcService } from './Protos';

// gRPC's health service, as https://github.com/grpc/grpc/blob/master/doc/health-checking.md
// declares it.
const HEALTH_PROTO = `
syntax = "proto3";
package grpc.health.v1;

message HealthCheckRequest {
  string service = 1;
}

message HealthCheckResponse {
  enum ServingStatus {
    UNKNOWN = 0;
    SERVING = 1;
    NOT_SERVING = 2;
    SERVICE_UNKNOWN = 3;
  }
  ServingStatus status = 1;
}

service Health {
  rpc Check(HealthCheckRequest) returns (HealthCheckResponse);
  rpc Watch(HealthCheckRequest) returns (stream HealthCheckResponse);
}
`;

/** The name of the health service, as clients ask for it. */
export const HEALTH_SERVICE = 'grpc.health.v1.Health';

type Serving = 'SERVING' | 'NOT_SERVING';

let healthService: GrpcService | undefined;

function service(): GrpcService {
  healthService ??= loadProtos(HEALTH_PROTO, 'The health service').service(HEALTH_SERVICE, 'The health service');
  return healthService;
}

/**
 * gRPC's health service, `grpc.health.v1.Health`, for the services a server
 * serves and for the server as a whole, the service `""`. Its calls are
 * answered here, without an execution: a probe logs nothing.
 */
export class Health {
  private serving: Serving = 'NOT_SERVING';
  private readonly watchers = new Set<(status: Serving) => void>();
  private readonly ends = new Set<() => void>();

  /** @param services The services it reports on, beside `""`. */
  constructor(private readonly services: readonly string[]) {}

  /** Says that every service is serving, or no longer is, to `Check` and to each `Watch`. */
  set(serving: boolean): void {
    this.serving = serving ? 'SERVING' : 'NOT_SERVING';
    for (const watcher of this.watchers) {
      watcher(this.serving);
    }
  }

  /** Ends each `Watch` stream, when the server shuts down. */
  end(): void {
    for (const end of this.ends) {
      end();
    }
    this.ends.clear();
    this.watchers.clear();
  }

  /** @internal Adds the health service to a grpc-js server. */
  addTo(server: Grpc.Server): void {
    const { methods } = service();
    const check = methods.get('Check');
    const watch = methods.get('Watch');
    if (check === undefined || watch === undefined) {
      throw new Error('The health service has no Check or Watch');
    }
    const passBytes = {
      requestDeserialize: (bytes: Buffer) => bytes,
      responseSerialize: (bytes: Uint8Array) => Buffer.from(bytes),
      requestSerialize: (bytes: Uint8Array) => Buffer.from(bytes),
      responseDeserialize: (bytes: Buffer) => bytes,
    };
    const definition: Grpc.ServiceDefinition = {
      Check: { path: check.path, requestStream: false, responseStream: false, ...passBytes },
      Watch: { path: watch.path, requestStream: false, responseStream: true, ...passBytes },
    };
    const known = (name: string): boolean => name === '' || this.services.includes(name);
    const answer = (status: Serving | 'SERVICE_UNKNOWN'): Uint8Array => check.responseType.encode({ status });
    server.addService(definition, {
      Check: (call: Grpc.ServerUnaryCall<Buffer, Uint8Array>, callback: Grpc.sendUnaryData<Uint8Array>) => {
        const name = readService(check.requestType.decode.bind(check.requestType), call.request);
        if (name === undefined || !known(name)) {
          callback({ code: grpc.status.NOT_FOUND, details: 'Unknown service' });
          return;
        }
        callback(null, answer(this.serving));
      },
      Watch: (call: Grpc.ServerWritableStream<Buffer, Uint8Array>) => {
        // A stream stays open until the client cancels it or the server
        // shuts down, also for a service it doesn't know, as the protocol says.
        const end = (): void => {
          call.end();
        };
        this.ends.add(end);
        call.on('cancelled', () => {
          this.watchers.delete(watcher);
          this.ends.delete(end);
        });
        const name = readService(watch.requestType.decode.bind(watch.requestType), call.request);
        if (name === undefined || !known(name)) {
          call.write(answer('SERVICE_UNKNOWN'));
          return;
        }
        this.watchers.add(watcher);
        watcher(this.serving);
        function watcher(status: Serving): void {
          call.write(answer(status));
        }
      },
    });
  }
}

function readService(decode: (bytes: Uint8Array) => unknown, bytes: Buffer): string | undefined {
  try {
    const { service: name } = decode(bytes) as { service?: unknown };
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}
