import type { Config } from '@tessere/core';
import { RedisConnectorConfigError } from './Errors';

/** A `RedisConnector`'s `Config`. */
export type RedisConnectorConfig = Config & {
  /** Where Redis is: `redis://host:6379`, or `rediss://host:6380` for TLS, with a database as `/2`. */
  url?: string;
  /** The user it signs in as, for Redis's ACLs, when the url doesn't say. */
  user?: string;
  /** Its password, or Redis's `requirepass` alone, when the url doesn't say. */
  password?: string;
  /** The number of the database, when the url doesn't say. 0 if not given. */
  database?: number;
  /** The certificate, in PEM, of the authority to trust, for a `rediss://` url. */
  tlsCa?: string;
  /** A text before every key, such as `shop:`. */
  keyPrefix?: string;
  /** Whether the connector refuses every command that writes. False if not given. */
  readOnly?: boolean;
  /** Milliseconds an attempt of a command may take. 30000 if not given. */
  timeout?: number;
  /** Items a step may get, in a list or an object. 1000 if not given. */
  maxItems?: number;
  /** How many times a command that failed in a way that is safe to repeat is tried again. 0 if not given. */
  retryCount?: number;
  /** Milliseconds to wait before each retry. 0 if not given. */
  retryDelay?: number;
  /** Whether it connects when the service starts. True if not given. */
  verify?: boolean;
};

/** The settings of a connector, checked, with their defaults. */
export type Settings = {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  readonly tlsCa: string | undefined;
  readonly user: string | undefined;
  readonly password: string | undefined;
  readonly database: number;
  readonly keyPrefix: string;
  readonly readOnly: boolean;
  readonly timeout: number;
  readonly maxItems: number;
  readonly retryCount: number;
  readonly retryDelay: number;
  readonly verify: boolean;
};

const DEFAULT_PORT = 6379;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_MAX_ITEMS = 1000;

/**
 * The settings of a connector's `Config`, checked. The url is never named in
 * an error, since it can hold a password, and neither is the password.
 *
 * @throws RedisConnectorConfigError for a setting that is missing, holds what
 *   it can't, or doesn't go with another.
 */
export function readSettings(id: string, config: RedisConnectorConfig): Settings {
  const what = `RedisConnector '${id}'`;
  const fail = (message: string, field: string, value: unknown, cause?: unknown): never => {
    throw new RedisConnectorConfigError(
      `${what} ${message}`,
      id,
      field,
      value,
      cause === undefined ? undefined : { cause },
    );
  };
  const text = (field: 'user' | 'password' | 'tlsCa' | 'keyPrefix', shown: unknown): string | undefined => {
    const value = config[field];
    if (value !== undefined && typeof value !== 'string') {
      fail(`${field} must be a text`, field, shown);
    }
    return value;
  };
  const flag = (field: 'readOnly' | 'verify', fallback: boolean): boolean => {
    const value = config[field];
    if (value !== undefined && typeof value !== 'boolean') {
      fail(`${field} must be true or false`, field, value);
    }
    return value ?? fallback;
  };
  const whole = (
    field: 'database' | 'timeout' | 'maxItems' | 'retryCount' | 'retryDelay',
    fallback: number,
    minimum: number,
  ): number => {
    const value = config[field];
    if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)) {
      fail(`${field} must be a whole number of ${String(minimum)} or more`, field, value);
    }
    return value ?? fallback;
  };

  const { url } = config;
  if (typeof url !== 'string' || !/^rediss?:\/\/[^/?#]/i.test(url)) {
    return fail('url must be redis://host:6379, or rediss://host:6380 for TLS', 'url', '(url)');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    return fail("url can't be read", 'url', '(url)', error);
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    fail('url has options after ? or #, which it takes as settings of their own', 'url', '(url)');
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  if (host === '') {
    fail('url names no host', 'url', '(url)');
  }
  const path = parsed.pathname.replace(/^\//, '');
  if (path !== '' && (!/^\d+$/.test(path) || !Number.isSafeInteger(Number(path)))) {
    fail('url can only name a database, by its number, such as /2', 'url', '(url)');
  }
  let urlUser: string | undefined;
  let urlPassword: string | undefined;
  try {
    urlUser = parsed.username === '' ? undefined : decodeURIComponent(parsed.username);
    urlPassword = parsed.password === '' ? undefined : decodeURIComponent(parsed.password);
  } catch (error) {
    fail("url's user or password can't be read", 'url', '(url)', error);
  }

  const user = text('user', config.user);
  const password = text('password', '(password)');
  if ((urlUser !== undefined || urlPassword !== undefined) && (user !== undefined || password !== undefined)) {
    fail(
      'takes a user and password in its url or as settings, not both',
      user === undefined ? 'password' : 'user',
      user ?? '(password)',
    );
  }
  const database = whole('database', 0, 0);
  if (path !== '' && config.database !== undefined) {
    fail('names its database in its url and as database: give one of them', 'database', config.database);
  }
  const tls = parsed.protocol.toLowerCase() === 'rediss:';
  const tlsCa = text('tlsCa', '(tlsCa)');
  if (tlsCa !== undefined && !tls) {
    fail('has a tlsCa, which needs a rediss:// url, the url of TLS', 'tlsCa', '(tlsCa)');
  }
  return {
    host,
    port: parsed.port === '' ? DEFAULT_PORT : Number(parsed.port),
    tls,
    tlsCa,
    user: urlUser ?? user,
    password: urlPassword ?? password,
    database: path === '' ? database : Number(path),
    keyPrefix: text('keyPrefix', config.keyPrefix) ?? '',
    readOnly: flag('readOnly', false),
    timeout: whole('timeout', DEFAULT_TIMEOUT, 1),
    maxItems: whole('maxItems', DEFAULT_MAX_ITEMS, 1),
    retryCount: whole('retryCount', 0, 0),
    retryDelay: whole('retryDelay', 0, 0),
    verify: flag('verify', true),
  };
}
