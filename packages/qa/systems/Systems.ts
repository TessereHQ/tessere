import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '@tessere/runtime';
import { distribution } from '../src/index';

// What the tests of this folder share: where the real systems of
// compose.yaml are, and a script run as a service against them.

export const HOST = '127.0.0.1';

/** The user of each system that the tests sign in as, as compose.yaml and the files beside it make them. */
export const USERS = {
  mysql: { user: 'tester', password: 'systems-test' },
  postgres: { user: 'tester', password: 'systems-test' },
  mongodb: { user: 'tester', password: 'systems-test' },
  neo4j: { user: 'neo4j', password: 'systems-test' },
  redis: { user: 'default', password: 'systems-test' },
} as const;

/** The database of MySQL, Postgres and MongoDB that the tests use. */
export const DATABASE = 'systems';

/** The name of a service of compose.yaml. */
export type SystemName = keyof typeof USERS;

/**
 * The port on HOST at which a system of compose.yaml listens, which
 * scripts/test-systems.mjs gives as TESSERE_SYSTEMS, the ports by name as JSON.
 *
 * @throws Error if it isn't given. These tests are never skipped (NFR-017).
 */
export function portOf(system: SystemName): number {
  const given = JSON.parse(process.env.TESSERE_SYSTEMS ?? '{}') as Partial<Record<SystemName, number>>;
  const port = given[system];
  if (port === undefined) {
    throw new Error(`${system} isn't running: run these tests with "npm run test:systems ${system}", which starts it`);
  }
  return port;
}

/** A service that runs, and its HTTP API. */
export type Service = {
  /** Calls the API, with a body sent as JSON, and gives the status and the JSON of the answer, if it has any. */
  call(method: string, path: string, body?: unknown): Promise<{ status: number; body?: unknown }>;
  close(): Promise<void>;
};

/**
 * Starts a script, whose HttpListener listens on HOST, at the port its Config
 * reads as `%env(PORT)%`, with the environment variables `env`.
 *
 * @throws Error if the script isn't valid or doesn't start.
 */
export async function startService(script: string, env: Readonly<Record<string, string>>): Promise<Service> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-systems-'));
  const file = join(dir, 'index.tess');
  await writeFile(file, script);
  const port = await freePort();
  const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', ...env, PORT: String(port) } });
  const close = async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  };
  try {
    const { diagnostics } = await runtime.start(file);
    if (diagnostics.length > 0) {
      throw new Error(diagnostics.map(({ message }) => message).join('\n'));
    }
  } catch (error) {
    await close();
    throw error;
  }
  return {
    async call(method, path, body) {
      const response = await fetch(`http://${HOST}:${String(port)}${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, ...(text === '' ? {} : { body: JSON.parse(text) as unknown }) };
    },
    close,
  };
}

function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve) => {
    server.listen(0, HOST, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}
