import { describe, expect, it } from '@jest/globals';
import { RedisConnectorConfigError } from './Errors';
import type { RedisConnectorConfig } from './Settings';
import { readSettings } from './Settings';

// The settings of a connector's Config, and the checks of each.

function refusal(config: RedisConnectorConfig): { message: string; field: string; value: unknown } {
  try {
    readSettings('cache', config);
  } catch (error) {
    if (error instanceof RedisConnectorConfigError) {
      expect(error.id).toBe('cache');
      return { message: error.message, field: error.field, value: error.value };
    }
    throw error;
  }
  throw new Error('the settings were accepted');
}

describe('readSettings', () => {
  it('reads a url with its defaults', () => {
    expect(readSettings('cache', { url: 'redis://cache.internal' })).toEqual({
      host: 'cache.internal',
      port: 6379,
      tls: false,
      tlsCa: undefined,
      user: undefined,
      password: undefined,
      database: 0,
      keyPrefix: '',
      readOnly: false,
      timeout: 30_000,
      maxItems: 1000,
      retryCount: 0,
      retryDelay: 0,
      verify: true,
    });
  });

  it('reads the port, the database, the user and the password of a url, and TLS from rediss', () => {
    expect(readSettings('cache', { url: 'rediss://ann:p%40ss@cache.internal:6380/2' })).toMatchObject({
      host: 'cache.internal',
      port: 6380,
      tls: true,
      user: 'ann',
      password: 'p@ss',
      database: 2,
    });
    expect(readSettings('cache', { url: 'REDIS://:secret@[::1]/' })).toMatchObject({
      host: '::1',
      user: undefined,
      password: 'secret',
      database: 0,
    });
  });

  it('takes every setting of its own', () => {
    expect(
      readSettings('cache', {
        url: 'rediss://cache.internal',
        user: 'shop',
        password: 'secret',
        database: 3,
        tlsCa: '-----BEGIN CERTIFICATE-----',
        keyPrefix: 'shop:',
        readOnly: true,
        timeout: 500,
        maxItems: 10,
        retryCount: 2,
        retryDelay: 100,
        verify: false,
      }),
    ).toEqual({
      host: 'cache.internal',
      port: 6379,
      tls: true,
      tlsCa: '-----BEGIN CERTIFICATE-----',
      user: 'shop',
      password: 'secret',
      database: 3,
      keyPrefix: 'shop:',
      readOnly: true,
      timeout: 500,
      maxItems: 10,
      retryCount: 2,
      retryDelay: 100,
      verify: false,
    });
  });

  it('refuses a url that is missing, of another scheme, or that cannot be read, without naming it', () => {
    for (const url of [undefined, 42, 'http://cache:6379', 'redis://', 'redis:///2']) {
      expect(refusal({ url } as RedisConnectorConfig)).toEqual({
        message: "RedisConnector 'cache' url must be redis://host:6379, or rediss://host:6380 for TLS",
        field: 'url',
        value: '(url)',
      });
    }
    expect(refusal({ url: 'redis://cache:99999' }).message).toBe("RedisConnector 'cache' url can't be read");
    expect(refusal({ url: 'redis://:p%ZZ@cache' }).message).toBe(
      "RedisConnector 'cache' url's user or password can't be read",
    );
  });

  it('refuses a url with options, or a path that is not the number of a database', () => {
    expect(refusal({ url: 'redis://cache?protocol=3' })).toEqual({
      message: "RedisConnector 'cache' url has options after ? or #, which it takes as settings of their own",
      field: 'url',
      value: '(url)',
    });
    expect(refusal({ url: 'redis://cache#x' }).field).toBe('url');
    for (const url of ['redis://cache/shop', 'redis://cache/2/3', 'redis://cache/99999999999999999999']) {
      expect(refusal({ url }).message).toBe(
        "RedisConnector 'cache' url can only name a database, by its number, such as /2",
      );
    }
  });

  it('refuses credentials in the url and as settings, and a database in both, never naming the password', () => {
    expect(refusal({ url: 'redis://ann:secret@cache', user: 'bob' })).toEqual({
      message: "RedisConnector 'cache' takes a user and password in its url or as settings, not both",
      field: 'user',
      value: 'bob',
    });
    expect(refusal({ url: 'redis://:secret@cache', password: 'other' })).toEqual({
      message: "RedisConnector 'cache' takes a user and password in its url or as settings, not both",
      field: 'password',
      value: '(password)',
    });
    expect(refusal({ url: 'redis://cache/1', database: 2 })).toEqual({
      message: "RedisConnector 'cache' names its database in its url and as database: give one of them",
      field: 'database',
      value: 2,
    });
  });

  it('refuses a tlsCa without TLS', () => {
    expect(refusal({ url: 'redis://cache', tlsCa: 'pem' })).toEqual({
      message: "RedisConnector 'cache' has a tlsCa, which needs a rediss:// url, the url of TLS",
      field: 'tlsCa',
      value: '(tlsCa)',
    });
  });

  it('refuses a setting of the wrong kind, never naming a password', () => {
    expect(refusal({ url: 'redis://cache', user: 7 } as unknown as RedisConnectorConfig)).toEqual({
      message: "RedisConnector 'cache' user must be a text",
      field: 'user',
      value: 7,
    });
    expect(refusal({ url: 'redis://cache', password: 7 } as unknown as RedisConnectorConfig)).toEqual({
      message: "RedisConnector 'cache' password must be a text",
      field: 'password',
      value: '(password)',
    });
    expect(refusal({ url: 'redis://cache', keyPrefix: 1 } as unknown as RedisConnectorConfig).field).toBe('keyPrefix');
    expect(refusal({ url: 'redis://cache', readOnly: 'yes' } as unknown as RedisConnectorConfig)).toEqual({
      message: "RedisConnector 'cache' readOnly must be true or false",
      field: 'readOnly',
      value: 'yes',
    });
    expect(refusal({ url: 'redis://cache', timeout: 0 })).toEqual({
      message: "RedisConnector 'cache' timeout must be a whole number of 1 or more",
      field: 'timeout',
      value: 0,
    });
    expect(refusal({ url: 'redis://cache', retryCount: 1.5 }).field).toBe('retryCount');
    expect(refusal({ url: 'redis://cache', database: -1 }).field).toBe('database');
    expect(refusal({ url: 'redis://cache', maxItems: '10' } as unknown as RedisConnectorConfig).field).toBe('maxItems');
  });
});
