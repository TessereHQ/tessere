import { X509Certificate, createPrivateKey } from 'node:crypto';

/** How a connection is encrypted: not; without checking the broker's certificate; or checking it and its host name. */
export type AmqpSsl = 'disable' | 'require' | 'verify';

/** How a client signs in: with a user and a password, as nobody, or by its certificate. */
export type AmqpSasl = 'plain' | 'anonymous' | 'external';

/**
 * How an AMQP listener or connector reaches its broker and signs in: the
 * settings both components share, as a script gives them.
 */
export type AmqpConnectionSettings = {
  /** The brokers, as `host:port`: a list, or one text with commas between them. */
  readonly brokers: readonly string[] | string;
  /** `disable` if not given. */
  readonly ssl?: AmqpSsl | undefined;
  /** The certificate of the authority to trust for `verify`, in PEM. Without it, those Node.js trusts. */
  readonly sslCa?: string | undefined;
  /** The client's certificate, in PEM, for brokers that know their clients by certificate. */
  readonly sslCert?: string | undefined;
  /** The key of `sslCert`, in PEM, without a passphrase. */
  readonly sslKey?: string | undefined;
  /** `plain` if `user` is given, `anonymous` otherwise. */
  readonly sasl?: AmqpSasl | undefined;
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  /** RabbitMQ's virtual host. Without it, the broker's default. */
  readonly vhost?: string | undefined;
};

/** A broker to connect to. */
export type AmqpBroker = { readonly host: string; readonly port: number };

/** A connection's settings, checked. */
export type AmqpConnectionOptions = {
  readonly brokers: readonly AmqpBroker[];
  readonly ssl: AmqpSsl;
  /** The authority to trust for `verify`. Without it, those Node.js trusts. */
  readonly ca?: string | undefined;
  readonly cert?: string | undefined;
  readonly key?: string | undefined;
  readonly sasl: AmqpSasl;
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  readonly vhost?: string | undefined;
  /** What the settings allow but an operator should know of, such as a password sent unencrypted. */
  readonly warnings: readonly string[];
};

const SSL: readonly string[] = ['disable', 'require', 'verify'];
const SASL: readonly string[] = ['plain', 'anonymous', 'external'];
// A broker: a host name, an IPv4 address or an IPv6 one in brackets, and,
// if it isn't AMQP's own, a port.
const BROKER = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/;
// AMQP's ports, without and with TLS.
const PORT = 5672;
const TLS_PORT = 5671;

/**
 * The brokers of a setting: from a list, or from one text with commas between
 * them. A broker without a port is at AMQP's own, 5672, or 5671 with TLS.
 *
 * @param what The component, as errors name it, such as `AmqpConnector 'events'`.
 * @throws Error if there is none, or one is not a host with a port.
 */
export function parseBrokers(brokers: readonly string[] | string, what: string, tls = false): AmqpBroker[] {
  const list = (typeof brokers === 'string' ? brokers.split(',') : brokers).map((broker) => broker.trim());
  const named = list.filter((broker) => broker !== '');
  if (named.length === 0) {
    throw new Error(`${what}: brokers must name at least one broker, as host:port`);
  }
  return named.map((broker) => {
    const match = BROKER.exec(broker);
    const port = match?.[2] === undefined ? (tls ? TLS_PORT : PORT) : Number(match[2]);
    if (match?.[1] === undefined || port < 1 || port > 65_535) {
      throw new Error(
        `${what}: each of brokers must be a host, or a host and a port, as rabbitmq-1:5672, not '${broker}'`,
      );
    }
    const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
    return { host, port };
  });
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
 * Checks a connection's settings.
 *
 * @param what The component, as errors and warnings name it, such as `AmqpConnector 'events'`.
 * @throws Error if a setting is missing, holds what it can't, or doesn't go with another.
 */
export function amqpConnection(settings: AmqpConnectionSettings, what: string): AmqpConnectionOptions {
  const ssl = settings.ssl ?? 'disable';
  if (!SSL.includes(ssl)) {
    throw new Error(`${what}: ssl must be one of disable, require, verify`);
  }
  const brokers = parseBrokers(settings.brokers, what, ssl !== 'disable');
  const { sslCa, sslCert, sslKey, user, password, vhost } = settings;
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
  const sasl = settings.sasl ?? (user === undefined ? 'anonymous' : 'plain');
  if (!SASL.includes(sasl)) {
    throw new Error(`${what}: sasl must be one of plain, anonymous, external`);
  }
  if (sasl === 'plain' && (user === undefined || password === undefined)) {
    throw new Error(`${what}: sasl = "plain" needs user and password`);
  }
  if (sasl !== 'plain' && (user !== undefined || password !== undefined)) {
    throw new Error(`${what}: user and password are used only with sasl = "plain"`);
  }
  if (sasl === 'external' && sslCert === undefined) {
    throw new Error(`${what}: sasl = "external" signs in by the client's certificate, which needs sslCert and sslKey`);
  }
  if (vhost !== undefined && (typeof vhost !== 'string' || vhost === '')) {
    throw new Error(`${what}: vhost must be the name of a virtual host`);
  }
  const warnings =
    sasl === 'plain' && ssl === 'disable' ? [`${what}: sasl = "plain" without ssl sends the password unencrypted`] : [];
  return { brokers, ssl, ca: sslCa, cert: sslCert, key: sslKey, sasl, user, password, vhost, warnings };
}
