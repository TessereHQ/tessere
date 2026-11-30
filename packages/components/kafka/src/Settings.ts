import { X509Certificate, createPrivateKey } from 'node:crypto';
import { getCACertificates } from 'node:tls';

/** How a connection is encrypted: not; without checking the brokers' certificates; or checking them and their host names. */
export type KafkaSsl = 'disable' | 'require' | 'verify';

/** How a client signs in, with a user and a password. */
export type KafkaSasl = 'plain' | 'scram-sha-256' | 'scram-sha-512';

/**
 * How a Kafka listener or connector reaches its cluster and signs in: the
 * settings both components share, as a script gives them.
 */
export type KafkaConnectionSettings = {
  /** The brokers to start from, as `host:port`: a list, or one text with commas between them. */
  readonly brokers: readonly string[] | string;
  /** `disable` if not given. */
  readonly ssl?: KafkaSsl | undefined;
  /** The certificate of the authority to trust for `verify`, in PEM. Without it, those Node.js trusts. */
  readonly sslCa?: string | undefined;
  /** The client's certificate, in PEM, for brokers that know their clients by certificate. */
  readonly sslCert?: string | undefined;
  /** The key of `sslCert`, in PEM, without a passphrase. */
  readonly sslKey?: string | undefined;
  /** How it signs in, with `user` and `password`. Without it, it doesn't sign in. */
  readonly sasl?: KafkaSasl | undefined;
  readonly user?: string | undefined;
  readonly password?: string | undefined;
};

/** Properties of the client, librdkafka's, by name. */
export type ClientProperties = Readonly<Record<string, string | number | boolean>>;

/** A connection's settings, checked, as the client takes them. */
export type KafkaConnection = {
  /** The brokers, as `host:port`. */
  readonly brokers: readonly string[];
  /** The client's properties for the connection, its credentials included. */
  readonly properties: ClientProperties;
  /** What the settings allow but an operator should know of, such as a password sent unencrypted. */
  readonly warnings: readonly string[];
};

const SSL: readonly string[] = ['disable', 'require', 'verify'];
const SASL: Readonly<Record<string, string>> = {
  plain: 'PLAIN',
  'scram-sha-256': 'SCRAM-SHA-256',
  'scram-sha-512': 'SCRAM-SHA-512',
};
// A broker: a host name, an IPv4 address or an IPv6 one in brackets, and a
// port.
const BROKER = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/;

let nodeAuthorities: string | undefined;

// The certificate authorities Node.js trusts by default, in PEM: those it
// bundles, and those NODE_EXTRA_CA_CERTS or --use-system-ca add. librdkafka
// has a TLS of its own, which would otherwise look for the system's
// certificates, which an image may not have.
function authorities(): string {
  nodeAuthorities ??= getCACertificates('default').join('\n');
  return nodeAuthorities;
}

/**
 * The brokers of a setting, as `host:port`: from a list, or from one text
 * with commas between them.
 *
 * @param what The component, as errors name it, such as `KafkaConnector 'events'`.
 * @throws Error if there is none, or one is not a host and a port.
 */
export function parseBrokers(brokers: readonly string[] | string, what: string): string[] {
  const list = (typeof brokers === 'string' ? brokers.split(',') : brokers).map((broker) => broker.trim());
  const named = list.filter((broker) => broker !== '');
  if (named.length === 0) {
    throw new Error(`${what}: brokers must name at least one broker, as host:port`);
  }
  for (const broker of named) {
    const port = BROKER.exec(broker)?.[1];
    if (port === undefined || Number(port) < 1 || Number(port) > 65_535) {
      throw new Error(`${what}: each of brokers must be a host and a port, as kafka-1:9092, not '${broker}'`);
    }
  }
  return named;
}

// Whether a text holds a certificate in PEM that Node.js can read.
function isCertificate(pem: string): boolean {
  try {
    new X509Certificate(pem);
    return true;
  } catch {
    return false;
  }
}

function isPrivateKey(pem: string): boolean {
  try {
    createPrivateKey(pem);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks a connection's settings, and turns them into the client's
 * properties.
 *
 * @param what The component, as errors and warnings name it, such as `KafkaConnector 'events'`.
 * @throws Error if a setting is missing, holds what it can't, or doesn't go with another.
 */
export function kafkaConnection(settings: KafkaConnectionSettings, what: string): KafkaConnection {
  const brokers = parseBrokers(settings.brokers, what);
  const ssl = settings.ssl ?? 'disable';
  if (!SSL.includes(ssl)) {
    throw new Error(`${what}: ssl must be one of disable, require, verify`);
  }
  const { sslCa, sslCert, sslKey, sasl, user, password } = settings;
  if (sslCa !== undefined && ssl !== 'verify') {
    throw new Error(`${what}: sslCa is used only with ssl = "verify"`);
  }
  if (sslCa !== undefined && !isCertificate(sslCa)) {
    throw new Error(`${what}: sslCa must hold a certificate in PEM`);
  }
  if ((sslCert === undefined) !== (sslKey === undefined)) {
    throw new Error(`${what}: sslCert and sslKey go together`);
  }
  if (sslCert !== undefined && ssl === 'disable') {
    throw new Error(`${what}: sslCert and sslKey need ssl = "require" or "verify"`);
  }
  if (sslCert !== undefined && !isCertificate(sslCert)) {
    throw new Error(`${what}: sslCert must hold a certificate in PEM`);
  }
  if (sslKey !== undefined && !isPrivateKey(sslKey)) {
    throw new Error(`${what}: sslKey must hold a private key in PEM, without a passphrase`);
  }
  const mechanism = sasl === undefined ? undefined : SASL[sasl];
  if (sasl !== undefined && mechanism === undefined) {
    throw new Error(`${what}: sasl must be one of plain, scram-sha-256, scram-sha-512`);
  }
  if (sasl !== undefined && (user === undefined || password === undefined)) {
    throw new Error(`${what}: sasl = "${sasl}" needs user and password`);
  }
  if (sasl === undefined && (user !== undefined || password !== undefined)) {
    throw new Error(`${what}: user and password are used only with sasl`);
  }

  const properties: Record<string, string | number | boolean> = {
    'bootstrap.servers': brokers.join(','),
    'security.protocol': `${sasl === undefined ? '' : 'sasl_'}${ssl === 'disable' ? 'plaintext' : 'ssl'}`,
  };
  if (ssl === 'require') {
    properties['enable.ssl.certificate.verification'] = false;
    properties['ssl.endpoint.identification.algorithm'] = 'none';
  }
  if (ssl === 'verify') {
    properties['enable.ssl.certificate.verification'] = true;
    properties['ssl.endpoint.identification.algorithm'] = 'https';
    properties['ssl.ca.pem'] = sslCa ?? authorities();
  }
  if (sslCert !== undefined && sslKey !== undefined) {
    properties['ssl.certificate.pem'] = sslCert;
    properties['ssl.key.pem'] = sslKey;
  }
  if (mechanism !== undefined && user !== undefined && password !== undefined) {
    properties['sasl.mechanisms'] = mechanism;
    properties['sasl.username'] = user;
    properties['sasl.password'] = password;
  }
  const warnings =
    sasl === 'plain' && ssl === 'disable' ? [`${what}: sasl = "plain" without ssl sends the password unencrypted`] : [];
  return { brokers, properties, warnings };
}
