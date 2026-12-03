import { BlockList, isIP, isIPv6 } from 'node:net';
import { localhostAllowedHostnames, validateHostHeader, validateOriginHeader } from '@modelcontextprotocol/server';

/**
 * The names of the loopback address, which only this machine reaches:
 * `localhost`, `127.0.0.1` and `[::1]`. A listener allows them as origins,
 * and as hosts while it listens on a loopback address, unless the script
 * names others (LMCP-010).
 */
export const LOOPBACK_NAMES: readonly string[] = Object.freeze(localhostAllowedHostnames());

// The loopback addresses, 127.0.0.0/8 and ::1. A BlockList also matches an
// IPv4 address written as IPv6, such as ::ffff:127.0.0.1.
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

/**
 * The hosts a listener allows while it listens on an address (LMCP-010):
 * those the script names; without them, on a loopback address, the names of
 * the loopback address; and on another, such as `0.0.0.0`, every host, since
 * DNS or a gateway gives it names it can't know.
 *
 * @param address The address it listens on, such as `127.0.0.1`.
 * @param named The hosts of `allowedHosts`, if the script gives it.
 * @returns The hosts it allows, or undefined for every host.
 */
export function hostsAllowed(address: string, named: readonly string[] | undefined): readonly string[] | undefined {
  if (named !== undefined) {
    return named;
  }
  const family = isIP(address);
  return family !== 0 && LOOPBACK.check(address, family === 6 ? 'ipv6' : 'ipv4') ? LOOPBACK_NAMES : undefined;
}

// What a URL makes of a host name: letters in lower case, and an
// internationalized name in punycode. The SDK reads the headers this way.
const NAME = /^[a-z0-9._-]+$/;

// What makes an entry more than a host name, which a URL would drop rather
// than refuse, such as the port of `localhost:8080` or the path of `a/b`.
const NOT_A_NAME = /[\s/\\:?#@[\]%]/;

// An entry of allowedOrigins for every origin of a scheme, as moz-extension://*.
const SCHEME = /^([a-z][a-z0-9+.-]*):\/\/\*$/i;

function urlHostOf(host: string): string | undefined {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return undefined;
  }
}

// The host name an entry gives, as a URL gives it, or undefined for an entry
// that is not a host name or an IP address, such as one with a scheme, a port
// or a path. An IPv6 address may leave out its brackets.
function hostNameOf(entry: string): string | undefined {
  const address = /^\[(.*)\]$/.exec(entry)?.[1] ?? entry;
  if (isIPv6(address)) {
    return urlHostOf(`[${address}]`);
  }
  const name = NOT_A_NAME.test(entry) ? undefined : urlHostOf(entry);
  return name !== undefined && NAME.test(name) ? name : undefined;
}

// An entry of allowedOrigins: a host name, or every origin of a scheme other
// than http and https, which would allow every web page.
function originOf(entry: string): string | undefined {
  const scheme = SCHEME.exec(entry)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    return hostNameOf(entry);
  }
  return scheme === 'http' || scheme === 'https' ? undefined : `${scheme}://*`;
}

function parse(
  value: readonly string[] | string,
  what: string,
  setting: string,
  noun: string,
  read: (entry: string) => string | undefined,
  expected: string,
): string[] {
  const entries = (typeof value === 'string' ? value.split(',') : value)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0) {
    throw new Error(`${what}: ${setting} must name at least one ${noun}`);
  }
  return entries.map((entry) => {
    const name = read(entry);
    if (name === undefined) {
      throw new Error(`${what}: each of ${setting} must be ${expected}, not '${entry}'`);
    }
    return name;
  });
}

/**
 * The hosts of `allowedHosts`, as a URL gives their names (LMCP-010).
 *
 * @param value A list, or one text with commas between them.
 * @param what The listener, as errors name it, such as `The MCP listener 'tools'`.
 * @throws Error if it names none, or an entry is not a host name or an IP address.
 */
export function parseHosts(value: readonly string[] | string, what: string): string[] {
  return parse(
    value,
    what,
    'allowedHosts',
    'host',
    hostNameOf,
    'a host name or an IP address, such as mcp.example.com, without a scheme or a port',
  );
}

/**
 * The origins of `allowedOrigins`, as a URL gives their host names, or as
 * `<scheme>://*` for every origin of a scheme (LMCP-010).
 *
 * @param value A list, or one text with commas between them.
 * @param what The listener, as errors name it, such as `The MCP listener 'tools'`.
 * @throws Error if it names none, or an entry is neither.
 */
export function parseOrigins(value: readonly string[] | string, what: string): string[] {
  return parse(
    value,
    what,
    'allowedOrigins',
    'origin',
    originOf,
    'the host name of an origin, such as app.example.com, without its scheme or port, ' +
      'or a scheme other than http and https, as moz-extension://*',
  );
}

/** Why a listener refuses a request (LMCP-009). */
export type Refusal = {
  /** The header it refuses the request for. */
  reason: 'host' | 'origin';
  /** What the client is told, as the SDK says it, such as `Invalid Origin: evil.example`. */
  message: string;
};

/**
 * Why a listener refuses a request, as one that a web page could send it
 * through DNS rebinding (LMCP-009): its `Host` header names a host that it
 * doesn't allow, or its `Origin` header an origin. A request without an
 * `Origin` header, which only browsers send, passes that check.
 *
 * @param headers The request's headers.
 * @param hosts The hosts the listener allows, or undefined for every host.
 * @param origins The origins it allows: host names, or `<scheme>://*`.
 * @returns Why it refuses the request, or undefined when it doesn't.
 */
export function refusalOf(
  headers: { readonly host?: string | undefined; readonly origin?: string | undefined },
  hosts: readonly string[] | undefined,
  origins: readonly string[],
): Refusal | undefined {
  if (hosts !== undefined) {
    const host = validateHostHeader(headers.host, [...hosts]);
    if (!host.ok) {
      return { reason: 'host', message: host.message };
    }
  }
  const origin = validateOriginHeader(headers.origin, [...origins]);
  return origin.ok ? undefined : { reason: 'origin', message: origin.message };
}
