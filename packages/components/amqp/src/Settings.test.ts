import { describe, expect, it } from '@jest/globals';
import { amqpConnection, parseBrokers } from './Settings';

// A certificate of a test's own, for localhost and 127.0.0.1, with its key:
// it guards nothing.
const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBmzCCAUGgAwIBAgIUBAo9EUnJi7WzSmPTM6JRFdCJi0swCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTEzMDAwNDA1OVoYDzIxMjYxMTA2
MDA0MDU5WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAATXgkWrtsRBUnVPwPMwiTFBZHEnO+QU/wi/+4pjj2ftAtfpXSYWYmzC
RwNdgpkPDR+dh2NABenhLV9ZyMBFdbKlo28wbTAdBgNVHQ4EFgQU2TsXtCLkiq8K
2gmf0V/RUTgaCa4wHwYDVR0jBBgwFoAU2TsXtCLkiq8K2gmf0V/RUTgaCa4wDwYD
VR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwCgYIKoZI
zj0EAwIDSAAwRQIhAKUt0pbkX58u5g2GhXv4hHFkdMtIEsVtU8AAAkDOsKvMAiBQ
g8YViuTwXmv44kTCm0flBVyiC0ZO971Gbk9sIOYenQ==
-----END CERTIFICATE-----
`;

const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgAAYsbY/xZsH+rRgq
WxNSHLztUOIcEX07R5D2UbFBQ+ChRANCAATXgkWrtsRBUnVPwPMwiTFBZHEnO+QU
/wi/+4pjj2ftAtfpXSYWYmzCRwNdgpkPDR+dh2NABenhLV9ZyMBFdbKl
-----END PRIVATE KEY-----
`;

const what = "AmqpConnector 'events'";

describe('parseBrokers', () => {
  it('reads a list, or a text with commas, of hosts with ports, and AMQP ports for those without', () => {
    expect(parseBrokers(' rabbit-1:5673, rabbit-2 ,', what)).toEqual([
      { host: 'rabbit-1', port: 5673 },
      { host: 'rabbit-2', port: 5672 },
    ]);
    expect(parseBrokers(['10.0.0.1', '[::1]:5671'], what, true)).toEqual([
      { host: '10.0.0.1', port: 5671 },
      { host: '::1', port: 5671 },
    ]);
  });

  it.each([[''], [' , '], [[]]])('refuses %j, which names no broker', (brokers) => {
    expect(() => parseBrokers(brokers, what)).toThrow(`${what}: brokers must name at least one broker, as host:port`);
  });

  it.each([['rabbit:0'], ['rabbit:70000'], ['amqp://rabbit'], ['-rabbit:5672']])('refuses %s', (broker) => {
    expect(() => parseBrokers(broker, what)).toThrow(
      `${what}: each of brokers must be a host, or a host and a port, as rabbitmq-1:5672, not '${broker}'`,
    );
  });
});

describe('amqpConnection', () => {
  it('signs in as nobody without a user, unencrypted, by default', () => {
    expect(amqpConnection({ brokers: 'rabbit' }, what)).toEqual({
      brokers: [{ host: 'rabbit', port: 5672 }],
      ssl: 'disable',
      ca: undefined,
      cert: undefined,
      key: undefined,
      sasl: 'anonymous',
      user: undefined,
      password: undefined,
      vhost: undefined,
      warnings: [],
    });
  });

  it('signs in with a user and a password, and warns when they go unencrypted', () => {
    const connection = amqpConnection({ brokers: 'rabbit', user: 'shop', password: 'secret', vhost: 'shop' }, what);
    expect(connection).toMatchObject({ sasl: 'plain', user: 'shop', password: 'secret', vhost: 'shop' });
    expect(connection.warnings).toEqual([`${what}: sasl = "plain" without ssl sends the password unencrypted`]);
    expect(
      amqpConnection({ brokers: 'rabbit', ssl: 'require', user: 'shop', password: 'secret' }, what).warnings,
    ).toEqual([]);
  });

  it("uses TLS's port, a CA and a client's certificate, and signs in by the certificate", () => {
    expect(
      amqpConnection(
        { brokers: 'rabbit', ssl: 'verify', sslCa: CERTIFICATE, sslCert: CERTIFICATE, sslKey: KEY, sasl: 'external' },
        what,
      ),
    ).toMatchObject({
      brokers: [{ host: 'rabbit', port: 5671 }],
      ssl: 'verify',
      ca: CERTIFICATE,
      cert: CERTIFICATE,
      key: KEY,
      sasl: 'external',
    });
  });

  it.each([
    [{ ssl: 'sometimes' }, 'ssl must be one of disable, require, verify'],
    [{ ssl: 'require', sslCa: CERTIFICATE }, 'sslCa is used only with ssl = "verify"'],
    [{ ssl: 'verify', sslCa: 'not a certificate' }, 'sslCa must hold a certificate in PEM'],
    [{ ssl: 'verify', sslCert: CERTIFICATE }, 'sslCert and sslKey go together'],
    [{ sslCert: CERTIFICATE, sslKey: KEY }, 'sslCert and sslKey need ssl = "require" or "verify"'],
    [{ ssl: 'require', sslCert: 'not a certificate', sslKey: KEY }, 'sslCert must hold a certificate in PEM'],
    [
      { ssl: 'require', sslCert: CERTIFICATE, sslKey: 'not a key' },
      'sslKey must hold a private key in PEM, without a passphrase',
    ],
    [{ sasl: 'scram-sha-256' }, 'sasl must be one of plain, anonymous, external'],
    [{ sasl: 'plain', user: 'shop' }, 'sasl = "plain" needs user and password'],
    [{ sasl: 'anonymous', password: 'secret' }, 'user and password are used only with sasl = "plain"'],
    [{ sasl: 'external' }, `sasl = "external" signs in by the client's certificate, which needs sslCert and sslKey`],
    [{ vhost: '' }, 'vhost must be the name of a virtual host'],
  ])('refuses %j', (settings, message) => {
    expect(() => amqpConnection({ brokers: 'rabbit', ...settings } as never, what)).toThrow(`${what}: ${message}`);
  });
});
