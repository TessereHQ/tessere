import { isIP } from 'node:net';
import type { TypeMapping } from '@redis/client';
import { createClient } from '@redis/client';
import type { Settings } from './Settings';

/** How a command is sent: the options of `@redis/client` the connector gives. */
export type SendOptions = {
  readonly timeout?: number;
  readonly rejectInFlight?: boolean;
  readonly typeMapping?: TypeMapping;
};

/** What the connector uses of a client of `@redis/client`. */
export type RedisClient = {
  readonly isOpen: boolean;
  readonly isReady: boolean;
  connect(): Promise<unknown>;
  sendCommand<T>(args: readonly string[], options?: SendOptions): Promise<T>;
  close(): Promise<void>;
  destroy(): void;
  on(event: 'error' | 'ready', listener: (error?: unknown) => void): unknown;
};

/**
 * Whether a connection that failed is made again, and when: the
 * milliseconds to wait, or false to give up, which closes the client.
 */
export type Reconnect = (retries: number) => number | false;

/**
 * The client of a connector: one connection, which it makes when `connect`
 * is called, and makes again as `reconnect` says. It speaks RESP2, which
 * every server that speaks Redis's protocol knows, waits for a connection for
 * no longer than `timeout`, and names itself `node-redis(tessere)`.
 */
export function createRedisClient(settings: Settings, reconnect: Reconnect): RedisClient {
  const { host, port, tls, tlsCa, user, password, database, timeout } = settings;
  const socket = {
    host,
    port,
    connectTimeout: timeout,
    reconnectStrategy: (retries: number) => reconnect(retries),
  };
  return createClient({
    socket: tls
      ? {
          ...socket,
          tls: true,
          ...(tlsCa === undefined ? {} : { ca: tlsCa }),
          // The name the server's certificate is checked against, which an
          // address can't be.
          ...(isIP(host) === 0 ? { servername: host } : {}),
        }
      : socket,
    ...(user === undefined ? {} : { username: user }),
    ...(password === undefined ? {} : { password }),
    database,
    RESP: 2,
    clientInfoTag: 'tessere',
    // Redis Enterprise's notices of maintenance, which a connector doesn't follow.
    maintNotifications: 'disabled',
  });
}
