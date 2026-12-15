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
  kafka: { user: 'tester', password: 'systems-test' },
  rabbitmq: { user: 'tester', password: 'systems-test' },
  activemq: { user: 'tester', password: 'systems-test' },
} as const;

/** The database of MySQL, Postgres and MongoDB that the tests use. */
export const DATABASE = 'systems';

/** The name of a service of compose.yaml: one with a user, or the collector, which has none. */
export type SystemName = keyof typeof USERS | 'collector';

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
  /**
   * Calls the API, with a body sent as JSON, and the headers given, and gives the status and the JSON of the
   * answer, if it has any.
   */
  call(
    method: string,
    path: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ): Promise<{ status: number; body?: unknown }>;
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
  const deleteDir = () => rm(dir, { recursive: true, force: true });
  const file = join(dir, 'index.tess');
  await writeFile(file, script);
  let started: [number, Runtime];
  try {
    started = await onFreePort((port) => startRuntime(file, { ...env, PORT: String(port) }));
  } catch (error) {
    await deleteDir();
    throw error;
  }
  const [port, runtime] = started;
  return {
    async call(method, path, body, headers = {}) {
      const response = await fetch(`http://${HOST}:${String(port)}${path}`, {
        method,
        headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, ...(text === '' ? {} : { body: JSON.parse(text) as unknown }) };
    },
    async close() {
      await runtime.close();
      await deleteDir();
    },
  };
}

/**
 * Waits for what a system does in its own time.
 *
 * @throws Error if it isn't done within `timeout` milliseconds.
 */
export async function until(done: () => boolean | Promise<boolean>, timeout = 10_000): Promise<void> {
  const end = Date.now() + timeout;
  while (!(await done())) {
    if (Date.now() > end) {
      throw new Error(`It did not happen within ${String(timeout / 1000)} seconds`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Starts a script on a runtime, which is closed again if the script doesn't start.
async function startRuntime(file: string, env: Readonly<Record<string, string>>): Promise<Runtime> {
  const runtime = await Runtime.create(distribution, { env: { LOG_LEVEL: 'fatal', ...env } });
  try {
    const { diagnostics } = await runtime.start(file);
    if (diagnostics.length > 0) {
      throw new Error(diagnostics.map(({ message }) => message).join('\n'));
    }
  } catch (error) {
    await runtime.close();
    throw error;
  }
  return runtime;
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

// Calls `start` with a port that is free, and again with another, up to
// three times in all, while what it starts can't listen on the port because
// it was taken: freePort() lets the port go before then, and another process
// can take it in between (EADDRINUSE). Gives the port, and what `start` gave.
async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<[number, T]> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    try {
      return [port, await start(port)];
    } catch (error) {
      if (attempt === 3 || !portTaken(error)) {
        throw error;
      }
    }
  }
}

// Whether an error, or one that caused it, says that a port was taken.
function portTaken(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('EADDRINUSE') || portTaken(error.cause));
}
