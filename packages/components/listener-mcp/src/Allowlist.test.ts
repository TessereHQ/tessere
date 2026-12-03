import { describe, expect, it } from '@jest/globals';
import { hostsAllowed, LOOPBACK_NAMES, parseHosts, parseOrigins, refusalOf } from './Allowlist';

const what = "The MCP listener 'tools'";

describe('parseHosts', () => {
  it.each([
    [['localhost'], ['localhost']],
    ['mcp.example.com', ['mcp.example.com']],
    ['mcp.example.com, localhost ,127.0.0.1', ['mcp.example.com', 'localhost', '127.0.0.1']],
    // As a URL gives them, as the SDK reads the Host header: in lower case,
    // in punycode, and an IPv4 or IPv6 address in its shortest form.
    ['MCP.Example.COM', ['mcp.example.com']],
    ['bücher.example', ['xn--bcher-kva.example']],
    ['127.1', ['127.0.0.1']],
    ['[::1]', ['[::1]']],
    ['::1', ['[::1]']],
    ['[0:0:0:0:0:0:0:1]', ['[::1]']],
    [
      ['fd00::1', 'my_service'],
      ['[fd00::1]', 'my_service'],
    ],
    // Commas only separate the entries of a text.
    ['a.example,,b.example,', ['a.example', 'b.example']],
  ])('reads %j as %j', (value, expected) => {
    expect(parseHosts(value, what)).toEqual(expected);
  });

  it.each([[''], [' , '], [[]], [[' ']]])('refuses %j, which names no host', (value) => {
    expect(() => parseHosts(value, what)).toThrow("The MCP listener 'tools': allowedHosts must name at least one host");
  });

  it.each([
    'localhost:8080',
    'https://mcp.example.com',
    'mcp.example.com/mcp',
    'user@mcp.example.com',
    'mcp.example.com?x',
    'a%41',
    '*',
    '*.example.com',
    'localhost.*',
    'fe80::1%eth0',
    '[::1]:8080',
    'moz-extension://*',
  ])('refuses %j, which is not a host name or an IP address', (entry) => {
    expect(() => parseHosts(['localhost', entry], what)).toThrow(
      "The MCP listener 'tools': each of allowedHosts must be a host name or an IP address, such as " +
        `mcp.example.com, without a scheme or a port, not '${entry}'`,
    );
  });
});

describe('parseOrigins', () => {
  it.each([
    ['app.example.com', ['app.example.com']],
    ['App.Example.com, localhost', ['app.example.com', 'localhost']],
    [
      ['moz-extension://*', 'Chrome-Extension://*'],
      ['moz-extension://*', 'chrome-extension://*'],
    ],
    // A Chrome extension, by its id.
    ['abcdefghijklmnopabcdefghijklmnop', ['abcdefghijklmnopabcdefghijklmnop']],
    ['::1', ['[::1]']],
  ])('reads %j as %j', (value, expected) => {
    expect(parseOrigins(value, what)).toEqual(expected);
  });

  it.each([[''], [[]]])('refuses %j, which names no origin', (value) => {
    expect(() => parseOrigins(value, what)).toThrow(
      "The MCP listener 'tools': allowedOrigins must name at least one origin",
    );
  });

  it.each([
    'https://app.example.com',
    'app.example.com:443',
    // Every web page.
    'http://*',
    'HTTPS://*',
    '*',
    'moz-extension://abc',
    'moz-extension://*.example',
  ])('refuses %j, which is not the host name of an origin or every origin of a scheme', (entry) => {
    expect(() => parseOrigins(entry, what)).toThrow(
      "The MCP listener 'tools': each of allowedOrigins must be the host name of an origin, such as " +
        'app.example.com, without its scheme or port, or a scheme other than http and https, as ' +
        `moz-extension://*, not '${entry}'`,
    );
  });
});

describe('hostsAllowed', () => {
  it.each([
    ['127.0.0.1', LOOPBACK_NAMES],
    ['127.0.1.1', LOOPBACK_NAMES],
    ['::1', LOOPBACK_NAMES],
    ['::ffff:127.0.0.1', LOOPBACK_NAMES],
    // Any other address is reached by names the listener can't know.
    ['0.0.0.0', undefined],
    ['::', undefined],
    ['192.168.1.10', undefined],
    ['::ffff:10.0.0.1', undefined],
    ['fd00::1', undefined],
    ['localhost', undefined],
  ])('allows on %s the hosts %j, when the script names none', (address, expected) => {
    expect(hostsAllowed(address, undefined)).toEqual(expected);
  });

  it('allows the hosts the script names, on any address', () => {
    expect(hostsAllowed('127.0.0.1', ['mcp.example.com'])).toEqual(['mcp.example.com']);
    expect(hostsAllowed('0.0.0.0', ['mcp.example.com'])).toEqual(['mcp.example.com']);
  });

  it('allows the names of the loopback address only', () => {
    expect(LOOPBACK_NAMES).toEqual(['localhost', '127.0.0.1', '[::1]']);
  });
});

describe('refusalOf', () => {
  const extensions = [...LOOPBACK_NAMES, 'moz-extension://*', 'abcdefghijklmnop'];

  it.each([
    [{ host: 'localhost:8090' }, LOOPBACK_NAMES],
    [{ host: 'LOCALHOST:8090' }, LOOPBACK_NAMES],
    [{ host: '127.0.0.1' }, LOOPBACK_NAMES],
    [{ host: '[::1]:8090' }, LOOPBACK_NAMES],
    // Every host, and none, when the listener doesn't check them.
    [{ host: 'evil.example:8090' }, undefined],
    [{}, undefined],
    // A request without an Origin header comes from no web page.
    [{ host: 'localhost:8090', origin: '' }, LOOPBACK_NAMES],
    [{ host: 'localhost:8090', origin: 'http://localhost:6274' }, LOOPBACK_NAMES],
    [{ host: 'localhost:8090', origin: 'https://127.0.0.1' }, LOOPBACK_NAMES],
    [{ host: 'localhost:8090', origin: 'moz-extension://8f2d0c35-5b9f-4d7e-9a1c-3b1f6a0e2c7d' }, LOOPBACK_NAMES],
    [{ host: 'localhost:8090', origin: 'chrome-extension://abcdefghijklmnop' }, LOOPBACK_NAMES],
  ])('handles a request with %j, while it allows the hosts %j', (headers, hosts) => {
    expect(refusalOf(headers, hosts, extensions)).toBeUndefined();
  });

  it.each([
    [{ host: 'evil.example:8090' }, LOOPBACK_NAMES, { reason: 'host', message: 'Invalid Host: evil.example' }],
    [{}, LOOPBACK_NAMES, { reason: 'host', message: 'Missing Host header' }],
    [{ host: 'localhost:8090' }, ['mcp.example.com'], { reason: 'host', message: 'Invalid Host: localhost' }],
    // A page that reaches the listener through DNS rebinding names its own
    // host, and sends its own origin.
    [
      { host: 'evil.example:8090', origin: 'http://evil.example:8090' },
      LOOPBACK_NAMES,
      { reason: 'host', message: 'Invalid Host: evil.example' },
    ],
    [
      { host: 'evil.example:8090', origin: 'http://evil.example:8090' },
      undefined,
      { reason: 'origin', message: 'Invalid Origin: evil.example' },
    ],
    [
      { host: 'localhost:8090', origin: 'https://evil.example' },
      LOOPBACK_NAMES,
      { reason: 'origin', message: 'Invalid Origin: evil.example' },
    ],
    // A page of an opaque origin, such as a sandboxed frame.
    [
      { host: 'localhost:8090', origin: 'null' },
      LOOPBACK_NAMES,
      { reason: 'origin', message: 'Invalid Origin header: null' },
    ],
    [
      { host: 'localhost:8090', origin: 'chrome-extension://ponmlkjihgfedcba' },
      LOOPBACK_NAMES,
      { reason: 'origin', message: 'Invalid Origin: ponmlkjihgfedcba' },
    ],
  ])('refuses a request with %j, while it allows the hosts %j', (headers, hosts, refusal) => {
    expect(refusalOf(headers, hosts, extensions)).toEqual(refusal);
  });
});
