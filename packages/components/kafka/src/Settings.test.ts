import { generateKeyPairSync } from 'node:crypto';
import { getCACertificates } from 'node:tls';
import { describe, expect, it } from '@jest/globals';
import { kafkaConnection, parseBrokers } from './Settings';
import type { KafkaConnectionSettings } from './Settings';

const what = "KafkaConnector 'events'";

// A self-signed certificate of the tests' own, which no broker uses.
const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBhDCCASugAwIBAgIUKvw6oORIkESfabM99uImqqEIcKQwCgYIKoZIzj0EAwIw
FzEVMBMGA1UEAwwMdGVzc2VyZS10ZXN0MCAXDTI2MTEyOTIyMzkyOFoYDzIxMjYx
MTA1MjIzOTI4WjAXMRUwEwYDVQQDDAx0ZXNzZXJlLXRlc3QwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAAT32bH/KW6RMPXF2SFLodtP/aGtpPenA2KsfYL2UG67eVsE
ylkhapjOl0pQgb66c19tbetLd/KUzmBNkqYj19Weo1MwUTAdBgNVHQ4EFgQUIUXF
kFx/UWvlSbvWqmgnfpdU4McwHwYDVR0jBBgwFoAUIUXFkFx/UWvlSbvWqmgnfpdU
4McwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiBPli1rcpIIIesG
hxq81eefCqbVhwIdZLWuXS7r/y3CTAIgLv22MD494oRUFxJIo4pmzlEKdM47Jt7I
TMKpx3kmfJQ=
-----END CERTIFICATE-----`;

// A key made for the test, so that none is kept in the repository.
const KEY = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();

describe('parseBrokers', () => {
  it.each([
    [['kafka-1:9092'], ['kafka-1:9092']],
    ['kafka-1:9092', ['kafka-1:9092']],
    ['kafka-1:9092, kafka-2:9093 ,kafka-3:9094', ['kafka-1:9092', 'kafka-2:9093', 'kafka-3:9094']],
    [
      [' localhost:9092 ', '127.0.0.1:29092'],
      ['localhost:9092', '127.0.0.1:29092'],
    ],
    ['[::1]:9092', ['[::1]:9092']],
    ['broker.example.com:65535,', ['broker.example.com:65535']],
  ])('reads %j as %j', (brokers, expected) => {
    expect(parseBrokers(brokers, what)).toEqual(expected);
  });

  it.each([[''], [' , '], [[]], [['']]])('refuses %j, which names no broker', (brokers) => {
    expect(() => parseBrokers(brokers, what)).toThrow(
      "KafkaConnector 'events': brokers must name at least one broker, as host:port",
    );
  });

  it.each([
    'kafka',
    'kafka:',
    ':9092',
    'kafka:0',
    'kafka:65536',
    'kafka:90x2',
    'PLAINTEXT://kafka:9092',
    '-kafka:9092',
  ])("refuses '%s', which isn't a host and a port", (broker) => {
    expect(() => parseBrokers(`localhost:9092,${broker}`, what)).toThrow(
      `KafkaConnector 'events': each of brokers must be a host and a port, as kafka-1:9092, not '${broker}'`,
    );
  });
});

describe('kafkaConnection', () => {
  it('connects in plain text, and gives the brokers', () => {
    const connection = kafkaConnection({ brokers: 'kafka-1:9092,kafka-2:9092' }, what);
    expect(connection).toEqual({
      brokers: ['kafka-1:9092', 'kafka-2:9092'],
      properties: { 'bootstrap.servers': 'kafka-1:9092,kafka-2:9092', 'security.protocol': 'plaintext' },
      warnings: [],
    });
  });

  it('encrypts without checking the certificates with require', () => {
    expect(kafkaConnection({ brokers: ['kafka:9093'], ssl: 'require' }, what).properties).toEqual({
      'bootstrap.servers': 'kafka:9093',
      'security.protocol': 'ssl',
      'enable.ssl.certificate.verification': false,
      'ssl.endpoint.identification.algorithm': 'none',
    });
  });

  it('checks the certificates and host names with verify, against the authority it is given', () => {
    expect(kafkaConnection({ brokers: ['kafka:9093'], ssl: 'verify', sslCa: CERTIFICATE }, what).properties).toEqual({
      'bootstrap.servers': 'kafka:9093',
      'security.protocol': 'ssl',
      'enable.ssl.certificate.verification': true,
      'ssl.endpoint.identification.algorithm': 'https',
      'ssl.ca.pem': CERTIFICATE,
    });
  });

  it('trusts the authorities Node.js trusts with verify and no sslCa', () => {
    const pem = kafkaConnection({ brokers: ['kafka:9093'], ssl: 'verify' }, what).properties['ssl.ca.pem'];
    expect(pem).toBe(getCACertificates('default').join('\n'));
  });

  it("gives the client's certificate and key, for brokers that know their clients by certificate", () => {
    const { properties } = kafkaConnection(
      { brokers: ['kafka:9093'], ssl: 'require', sslCert: CERTIFICATE, sslKey: KEY },
      what,
    );
    expect(properties['ssl.certificate.pem']).toBe(CERTIFICATE);
    expect(properties['ssl.key.pem']).toBe(KEY);
  });

  it.each([
    ['plain', 'PLAIN', 'sasl_ssl', 'require'],
    ['scram-sha-256', 'SCRAM-SHA-256', 'sasl_ssl', 'verify'],
    ['scram-sha-512', 'SCRAM-SHA-512', 'sasl_plaintext', 'disable'],
  ] as const)('signs in with sasl = "%s" as %s over %s', (sasl, mechanism, protocol, ssl) => {
    const { properties } = kafkaConnection(
      { brokers: ['kafka:9093'], ssl, sasl, user: 'shop', password: 'secret' },
      what,
    );
    expect(properties).toMatchObject({
      'security.protocol': protocol,
      'sasl.mechanisms': mechanism,
      'sasl.username': 'shop',
      'sasl.password': 'secret',
    });
  });

  it('warns that sasl = "plain" without ssl sends the password unencrypted', () => {
    expect(
      kafkaConnection({ brokers: ['kafka:9092'], sasl: 'plain', user: 'shop', password: 'secret' }, what).warnings,
    ).toEqual(['KafkaConnector \'events\': sasl = "plain" without ssl sends the password unencrypted']);
    expect(
      kafkaConnection({ brokers: ['kafka:9092'], sasl: 'scram-sha-512', user: 'shop', password: 'secret' }, what)
        .warnings,
    ).toEqual([]);
  });

  it.each<[string, Partial<KafkaConnectionSettings>, string]>([
    ['an unknown ssl', { ssl: 'yes' as never }, 'ssl must be one of disable, require, verify'],
    ['sslCa without verify', { ssl: 'require', sslCa: CERTIFICATE }, 'sslCa is used only with ssl = "verify"'],
    ['sslCa that is no certificate', { ssl: 'verify', sslCa: 'nope' }, 'sslCa must hold a certificate in PEM'],
    ['sslCert without sslKey', { ssl: 'require', sslCert: CERTIFICATE }, 'sslCert and sslKey go together'],
    ['sslKey without sslCert', { ssl: 'require', sslKey: KEY }, 'sslCert and sslKey go together'],
    [
      'sslCert without ssl',
      { sslCert: CERTIFICATE, sslKey: KEY },
      'sslCert and sslKey need ssl = "require" or "verify"',
    ],
    [
      'sslCert that is no certificate',
      { ssl: 'require', sslCert: KEY, sslKey: KEY },
      'sslCert must hold a certificate in PEM',
    ],
    [
      'sslKey that is no key',
      { ssl: 'require', sslCert: CERTIFICATE, sslKey: CERTIFICATE },
      'sslKey must hold a private key in PEM, without a passphrase',
    ],
    [
      'an unknown sasl',
      { sasl: 'kerberos' as never, user: 'u', password: 'p' },
      'sasl must be one of plain, scram-sha-256, scram-sha-512',
    ],
    ['sasl without a user', { sasl: 'plain', password: 'p' }, 'sasl = "plain" needs user and password'],
    ['sasl without a password', { sasl: 'scram-sha-256', user: 'u' }, 'sasl = "scram-sha-256" needs user and password'],
    ['a user without sasl', { user: 'u' }, 'user and password are used only with sasl'],
    ['a password without sasl', { password: 'p' }, 'user and password are used only with sasl'],
  ])('refuses %s', (_case, settings, message) => {
    expect(() => kafkaConnection({ brokers: ['kafka:9092'], ...settings }, what)).toThrow(
      `KafkaConnector 'events': ${message}`,
    );
  });

  it('never names a password or a key in its errors', () => {
    expect(() =>
      kafkaConnection({ brokers: ['kafka:9092'], sslKey: 'not a key, secret', user: 'u', password: 's3cret' }, what),
    ).toThrow(expect.objectContaining({ message: expect.not.stringMatching(/s3cret|secret/) as unknown }));
  });
});
