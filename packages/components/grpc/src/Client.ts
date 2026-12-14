import { GrpcError, statusOf } from './Errors';
import type { Grpc } from './Libraries';
import { grpc } from './Libraries';
import type { MetadataEntries, MetadataValues } from './Metadata';
import { readMetadata, toGrpcMetadata } from './Metadata';
import type { GrpcMethod } from './Protos';

/** How a client connects: with TLS by default. Each certificate and key in PEM. */
export type ClientTlsSettings = {
  /** Whether it connects with TLS: true if not given. */
  readonly tls?: boolean | undefined;
  /** The authority to trust. Without it, those Node.js trusts. */
  readonly tlsCa?: string | undefined;
  /** The client's certificate and key, for a server that asks for one. */
  readonly tlsCert?: string | undefined;
  readonly tlsKey?: string | undefined;
  /** The name to check the server's certificate against, in place of the address's host. */
  readonly serverName?: string | undefined;
};

/** What a `GrpcClient` is made with. */
export type GrpcClientOptions = {
  /** The server, as `host:port`, or any target gRPC takes, such as `dns:///orders.internal:443`. */
  readonly address: string;
  /** Names the client's owner in errors, such as `GrpcConnector 'inventory'`. */
  readonly what: string;
  readonly tls?: ClientTlsSettings | undefined;
  /** The largest response message it takes, in bytes: 4 MiB if not given. */
  readonly maxMessageSize?: number | undefined;
};

// How long the channel waits, in milliseconds, after a connection it couldn't
// make, before it tries again. Until one is made, every call fails at once.
// Each wait is 1.6 times the one before, give or take 20%. Other clients of
// gRPC wait 1 second at first, longer than the connector's retries take, and
// up to 120, so that calls go on failing long after the server is back. With
// these, they work again within seconds, and a server that is down is still
// tried only every 2 seconds or so.
const FIRST_RECONNECT_WAIT = 150;
const LONGEST_RECONNECT_WAIT = 2_000;

/** What a call gave back. */
export type ClientReply = {
  /** The response message, not yet decoded. */
  readonly bytes: Uint8Array;
  /** The response's headers and trailers, together, the trailers taking the place of headers of the same names. */
  readonly metadata: MetadataValues;
};

/**
 * Checks a client's TLS settings, before it is made.
 *
 * @throws Error if they don't go together, naming who has them.
 */
export function checkClientTls(tls: ClientTlsSettings | undefined, what: string): void {
  const { tls: on, tlsCa, tlsCert, tlsKey, serverName } = tls ?? {};
  if (on === false && [tlsCa, tlsCert, tlsKey, serverName].some((value) => value !== undefined)) {
    throw new Error(`${what}: tlsCa, tlsCert, tlsKey and serverName are for TLS, which tls = false turns off`);
  }
  if ((tlsCert === undefined) !== (tlsKey === undefined)) {
    throw new Error(`${what}: tlsCert and tlsKey go together, for a server that asks for a client certificate`);
  }
}

/**
 * A channel to one gRPC server, on grpc-js, whose calls take and give bytes:
 * the owner encodes and decodes the messages. The channel connects when it is
 * first used, and again when it loses the server.
 */
export class GrpcClient {
  private readonly client: Grpc.Client;
  // The calls going on, which closing cancels: grpc-js lets them go on.
  private readonly active = new Set<Grpc.ClientUnaryCall>();

  constructor(private readonly options: GrpcClientOptions) {
    checkClientTls(options.tls, options.what);
    const { tls, tlsCa, tlsCert, tlsKey, serverName } = options.tls ?? {};
    const credentials =
      tls === false
        ? grpc.credentials.createInsecure()
        : grpc.credentials.createSsl(
            tlsCa === undefined ? null : Buffer.from(tlsCa),
            tlsKey === undefined ? null : Buffer.from(tlsKey),
            tlsCert === undefined ? null : Buffer.from(tlsCert),
          );
    this.client = new grpc.Client(options.address, credentials, {
      'grpc.max_receive_message_length': options.maxMessageSize ?? 4 * 1024 * 1024,
      'grpc.initial_reconnect_backoff_ms': FIRST_RECONNECT_WAIT,
      'grpc.max_reconnect_backoff_ms': LONGEST_RECONNECT_WAIT,
      ...(serverName === undefined
        ? {}
        : { 'grpc.ssl_target_name_override': serverName, 'grpc.default_authority': serverName }),
    });
  }

  /**
   * Waits until the channel is connected, for up to `timeout` milliseconds.
   *
   * @throws GrpcError `GRPC_UNAVAILABLE` if it isn't by then, or once the
   *   client is closed.
   */
  async waitForReady(timeout: number): Promise<void> {
    const channel = this.client.getChannel();
    const deadline = Date.now() + timeout;
    await new Promise<void>((resolve, reject) => {
      // grpc-js's own wait connects a channel again that is closed meanwhile,
      // so this one asks a channel to connect only while it is open.
      const check = (late?: Error): void => {
        const state = channel.getConnectivityState(false);
        const closed = state === grpc.connectivityState.SHUTDOWN;
        if (state === grpc.connectivityState.READY) {
          resolve();
        } else if (late === undefined && !closed) {
          channel.getConnectivityState(true);
          channel.watchConnectivityState(state, deadline, check);
        } else {
          reject(
            new GrpcError(
              `${this.options.what} can't connect to ${this.options.address} within ${String(timeout)} ms: ${closed ? 'The channel has been closed' : 'Failed to connect before the deadline'}`,
              'GRPC_UNAVAILABLE',
              'UNAVAILABLE',
              { cause: late },
            ),
          );
        }
      };
      check();
    });
  }

  /**
   * Calls a unary method, within `timeout` milliseconds, the call's deadline.
   *
   * @throws GrpcError `GRPC_<status>` for a call that ended with a status
   *   other than `OK`, with the status's message as `details`, and the
   *   call's headers and trailers as `metadata`: `GRPC_DEADLINE_EXCEEDED` for
   *   one that took too long.
   */
  async call(method: GrpcMethod, bytes: Uint8Array, metadata: MetadataEntries, timeout: number): Promise<ClientReply> {
    return new Promise((resolve, reject) => {
      let headers: MetadataValues = {};
      const call = this.client.makeUnaryRequest<Uint8Array, Buffer>(
        method.path,
        (value) => Buffer.from(value),
        (value) => value,
        bytes,
        toGrpcMetadata(metadata),
        { deadline: Date.now() + timeout },
        (error, response) => {
          this.active.delete(call);
          if (error !== null) {
            reject(this.failure(method, error, headers));
            return;
          }
          const finish = (trailers: MetadataValues): void => {
            resolve({ bytes: response ?? new Uint8Array(), metadata: { ...headers, ...trailers } });
          };
          // The status, with its trailers, may come after the response.
          if (status !== undefined) {
            finish(status);
          } else {
            pending = finish;
          }
        },
      );
      this.active.add(call);
      let status: MetadataValues | undefined;
      let pending: ((trailers: MetadataValues) => void) | undefined;
      call.on('metadata', (received: Grpc.Metadata) => {
        headers = readMetadata(received);
      });
      call.on('status', (received: Grpc.StatusObject) => {
        status = readMetadata(received.metadata);
        pending?.(status);
      });
    });
  }

  /** Closes the channel, and cancels the calls still going, which fail with `GRPC_CANCELLED`. */
  close(): void {
    for (const call of this.active) {
      call.cancel();
    }
    this.active.clear();
    this.client.close();
  }

  // The error of a call that failed: with the status it ended with, its
  // message and the call's metadata, which grpc-js's error has as the
  // trailers. An error without a status has none of them.
  private failure(method: GrpcMethod, error: unknown, headers: MetadataValues): GrpcError {
    const ended = statusOf(error);
    if (ended === undefined || ended.status === 'OK') {
      return new GrpcError(
        `${this.options.what}: ${method.fullName} failed: ${error instanceof Error ? error.message : String(error)}`,
        'GRPC_UNKNOWN',
        undefined,
        { cause: error },
      );
    }
    const { status, details } = ended;
    return new GrpcError(
      `${this.options.what}: ${method.fullName} ended with ${status}${details === '' ? '' : `: ${details}`}`,
      `GRPC_${status}`,
      status,
      { cause: error, details, metadata: { ...headers, ...trailersOf(error) } },
    );
  }
}

// The trailers of a call's error, which grpc-js gives it as its metadata,
// read by their shape, since the error can come from another realm.
function trailersOf(error: unknown): MetadataValues {
  const { metadata } = error as { metadata?: unknown };
  const readable =
    typeof metadata === 'object' &&
    metadata !== null &&
    typeof (metadata as { toJSON?: unknown }).toJSON === 'function';
  return readable ? readMetadata(metadata as Grpc.Metadata) : {};
}
