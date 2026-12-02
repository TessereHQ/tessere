import { Health } from './Health';
import type { Grpc } from './Libraries';
import { grpc, protoLoader, reflection } from './Libraries';
import type { MetadataEntries, MetadataValues } from './Metadata';
import { readMetadata, toGrpcMetadata } from './Metadata';
import type { GrpcMethod, ProtoSchema } from './Protos';
import type { StatusName } from './Status';
import { statusCode } from './Status';

/** The TLS a server serves: none without `tlsCert` and `tlsKey`. Each in PEM. */
export type ServerTlsSettings = {
  readonly tlsCert?: string | undefined;
  readonly tlsKey?: string | undefined;
  /** The authority whose client certificates it takes, with `requireClientCert`. */
  readonly tlsCa?: string | undefined;
  /** Whether a client must show a certificate that `tlsCa` signed. */
  readonly requireClientCert?: boolean | undefined;
};

/** One call a server received, as its handler sees it. */
export type ServerCall = {
  /** The method called. */
  readonly method: GrpcMethod;
  /** The request message, not yet decoded. Empty for a streaming method, whose messages aren't read. */
  readonly bytes: Uint8Array;
  readonly metadata: MetadataValues;
  /** Aborted when the client goes away, or the call's deadline passes, before it is answered. */
  readonly signal: AbortSignal;
  /** When it arrived, in milliseconds since the epoch. */
  readonly arrivedAt: number;
};

/** How a handler answers a call. */
export type ServerAnswer = {
  readonly status: StatusName;
  /** The status message, for a status that isn't `OK`. */
  readonly message?: string | undefined;
  /** The response message, encoded, for `OK`. Empty if not given. */
  readonly body?: Uint8Array | undefined;
  /** Sent as the response's headers with `OK`, and as its trailers with another status. */
  readonly metadata?: MetadataEntries | undefined;
};

export type ServerHandler = (call: ServerCall) => Promise<ServerAnswer>;

/** What a `GrpcServer` is made with. */
export type GrpcServerOptions = {
  /** Names the server's owner in errors, such as `GrpcListener 'orders'`. */
  readonly what: string;
  readonly tls?: ServerTlsSettings | undefined;
  /** The largest request message it takes, in bytes: 4 MiB if not given. */
  readonly maxMessageSize?: number | undefined;
};

/**
 * Checks a server's TLS settings, before it is made, so that they fail when
 * the service is built rather than when it starts.
 *
 * @throws Error if they don't go together, naming who has them.
 */
export function checkServerTls(tls: ServerTlsSettings | undefined, what: string): void {
  const { tlsCert, tlsKey, tlsCa, requireClientCert } = tls ?? {};
  if ((tlsCert === undefined) !== (tlsKey === undefined)) {
    throw new Error(`${what}: tlsCert and tlsKey go together, to serve TLS`);
  }
  if (tlsCert === undefined && (tlsCa !== undefined || requireClientCert === true)) {
    throw new Error(`${what}: tlsCa and requireClientCert need tlsCert and tlsKey, since client certificates need TLS`);
  }
  if (requireClientCert === true && tlsCa === undefined) {
    throw new Error(`${what}: requireClientCert needs tlsCa, the authority whose client certificates it takes`);
  }
}

function credentialsOf(tls: ServerTlsSettings | undefined): Grpc.ServerCredentials {
  const { tlsCert, tlsKey, tlsCa, requireClientCert } = tls ?? {};
  if (tlsCert === undefined || tlsKey === undefined) {
    return grpc.ServerCredentials.createInsecure();
  }
  return grpc.ServerCredentials.createSsl(
    tlsCa === undefined ? null : Buffer.from(tlsCa),
    [{ private_key: Buffer.from(tlsKey), cert_chain: Buffer.from(tlsCert) }],
    requireClientCert === true,
  );
}

const PASS_BYTES = {
  requestSerialize: (bytes: Uint8Array) => Buffer.from(bytes),
  requestDeserialize: (bytes: Buffer) => bytes,
  responseSerialize: (bytes: Uint8Array) => Buffer.from(bytes),
  responseDeserialize: (bytes: Buffer) => bytes,
};

type GrpcFailure = { code: number; details: string; metadata?: Grpc.Metadata };

/**
 * A gRPC server, on grpc-js, whose calls a handler answers with bytes: the
 * owner encodes and decodes the messages, so that a message that can't be
 * read is its to answer.
 */
export class GrpcServer {
  private readonly server: Grpc.Server;
  private health: Health | undefined;

  constructor(private readonly options: GrpcServerOptions) {
    checkServerTls(options.tls, options.what);
    this.server = new grpc.Server({
      'grpc.max_receive_message_length': options.maxMessageSize ?? 4 * 1024 * 1024,
    });
  }

  /**
   * Serves every method of a service, each with the handler `handlerOf`
   * gives it. A streaming method is answered with the status its handler
   * gives, without reading its messages: it can't be `OK`.
   */
  serve(methods: readonly GrpcMethod[], handlerOf: (method: GrpcMethod) => ServerHandler): void {
    const definition: Record<string, Grpc.MethodDefinition<Uint8Array, Uint8Array>> = {};
    const implementation: Grpc.UntypedServiceImplementation = {};
    for (const method of methods) {
      definition[method.name] = {
        path: method.path,
        requestStream: method.kind === 'client-streaming' || method.kind === 'bidi-streaming',
        responseStream: method.kind === 'server-streaming' || method.kind === 'bidi-streaming',
        ...PASS_BYTES,
      };
      implementation[method.name] = this.implement(method, handlerOf(method));
    }
    this.server.addService(definition, implementation);
  }

  /**
   * Serves gRPC's health service for these services, which say
   * `NOT_SERVING` until the health it gives says otherwise.
   */
  serveHealth(services: readonly string[]): Health {
    const health = new Health(services);
    health.addTo(this.server);
    this.health = health;
    return health;
  }

  /** Serves server reflection, v1 and v1alpha, describing these services of the schema. */
  serveReflection(schema: ProtoSchema, services: readonly string[]): void {
    const definition = protoLoader.fromJSON(schema.root.toJSON(), { keepCase: true });
    new reflection.ReflectionService(definition, { services: [...services] }).addToServer(this.server);
  }

  /**
   * Listens on a host and port, and gives the port, which is the one given
   * unless that is 0.
   *
   * @throws Error if it can't listen, naming the address.
   */
  async listen(host: string, port: number): Promise<number> {
    const address = `${host.includes(':') ? `[${host}]` : host}:${String(port)}`;
    return new Promise((resolve, reject) => {
      this.server.bindAsync(address, credentialsOf(this.options.tls), (error, bound) => {
        if (error !== null) {
          reject(new Error(`${this.options.what} can't listen on ${address}: ${error.message}`, { cause: error }));
          return;
        }
        resolve(bound);
      });
    });
  }

  /**
   * Takes no more calls, and waits for those in progress, for up to the drain
   * timeout, after which it cancels them.
   *
   * @returns Whether the calls in progress finished in time.
   */
  async shutdown(drainTimeout: number): Promise<boolean> {
    this.health?.set(false);
    this.health?.end();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.server.forceShutdown();
        resolve(false);
      }, drainTimeout);
      this.server.tryShutdown(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  // How grpc-js calls a method's handler, for each kind of method.
  private implement(method: GrpcMethod, handler: ServerHandler): Grpc.UntypedHandleCall {
    const run = (
      call: { metadata: Grpc.Metadata; on(event: 'cancelled', listener: () => void): unknown },
      bytes: Uint8Array,
      answered: (failure: GrpcFailure | null, answer?: ServerAnswer) => void,
    ): void => {
      // grpc-js says a call is cancelled also once it is answered: only one
      // that isn't yet is aborted.
      const controller = new AbortController();
      let done = false;
      call.on('cancelled', () => {
        if (!done) {
          controller.abort();
        }
      });
      handler({
        method,
        bytes,
        metadata: readMetadata(call.metadata),
        signal: controller.signal,
        arrivedAt: Date.now(),
      })
        .then(
          (answer) => {
            if (controller.signal.aborted) {
              return;
            }
            done = true;
            if (answer.status === 'OK') {
              answered(null, answer);
              return;
            }
            answered({
              code: statusCode(answer.status),
              details: answer.message ?? '',
              metadata: toGrpcMetadata(answer.metadata),
            });
          },
          // The handler's own faults are its to report: this is the last guard.
          () => {
            if (!controller.signal.aborted) {
              done = true;
              answered({ code: grpc.status.INTERNAL, details: 'Internal error' });
            }
          },
        )
        .catch(() => undefined);
    };
    const empty = new Uint8Array();
    switch (method.kind) {
      case 'unary':
        return (call: Grpc.ServerUnaryCall<Buffer, Uint8Array>, callback: Grpc.sendUnaryData<Uint8Array>) => {
          run(call, call.request, (failure, answer) => {
            if (failure !== null) {
              callback(failure);
              return;
            }
            if (answer?.metadata !== undefined && answer.metadata.length > 0) {
              call.sendMetadata(toGrpcMetadata(answer.metadata));
            }
            callback(null, answer?.body ?? empty);
          });
        };
      case 'client-streaming':
        return (call: Grpc.ServerReadableStream<Buffer, Uint8Array>, callback: Grpc.sendUnaryData<Uint8Array>) => {
          run(call, empty, (failure) => {
            callback(failure ?? { code: grpc.status.UNIMPLEMENTED, details: 'Method not implemented' });
          });
        };
      case 'server-streaming':
      case 'bidi-streaming':
        return (call: Grpc.ServerWritableStream<Buffer, Uint8Array> | Grpc.ServerDuplexStream<Buffer, Uint8Array>) => {
          run(call, empty, (failure) => {
            call.emit('error', failure ?? { code: grpc.status.UNIMPLEMENTED, details: 'Method not implemented' });
          });
        };
    }
  }
}
