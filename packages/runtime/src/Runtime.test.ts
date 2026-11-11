import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from '@jest/globals';
import { Runtime } from './Runtime';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const hello = join(root, 'examples/hello/index.tess');
// The Standard Distribution's service definition.
const services = join(root, 'packages/runtime/services.yaml');
// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// The example, on a port that is free, so the test can run anywhere. The
// example reads its port from PORT, which arrives as a string and reaches the
// listener as an integer (FW-003).
function helloOn(port: number): Promise<Runtime> {
  return Runtime.create(services, { env: { ...env, PORT: String(port) } });
}

// Runtimes whose service started, closed after each test.
const running: Runtime[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((runtime) => runtime.close()));
});

describe('examples/hello', () => {
  it('validates', async () => {
    const runtime = await Runtime.create(services, { env });
    const { diagnostics, model } = await runtime.validate(hello);
    await runtime.close();
    expect(diagnostics).toEqual([]);
    expect(model).not.toBeNull();
  });

  it('answers a request through its workflow and responder', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    running.push(runtime);
    const { diagnostics, project } = await runtime.start(hello);
    expect(diagnostics).toEqual([]);
    expect(project).not.toBeNull();

    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const ok = await post({ name: 'Ada' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ message: 'Hello, Ada!' });

    // The workflow rejects the missing parameter (LSN-009).
    expect((await post({})).status).toBe(400);
    expect((await post({ name: 42 })).status).toBe(400);
  });

  it('builds the project the script describes', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    running.push(runtime);
    const { project } = await runtime.start(hello);
    if (project === null) throw new Error('The service did not start');
    expect(project.getTitle()).toBe('Hello');
    expect(project.getConfig()).toEqual({
      port: String(port),
      greeting: 'Hello',
    });
    expect(project.getListeners().map((listener) => listener.getId())).toEqual(['api']);
    expect(project.getWorkflow('greet').getId()).toBe('greet');
  });
});

describe('Runtime.start', () => {
  it('does not start a script with errors', async () => {
    const runtime = await Runtime.create(services, {
      env,
      read: () => Promise.resolve('Project {\n}'),
    });
    const { diagnostics, project } = await runtime.start('broken.tess');
    await runtime.close();
    expect(project).toBeNull();
    expect(diagnostics.map(({ code }) => code)).toContain('DSL_MISSING_REQUIRED');
  });

  it('names an environment variable the config needs and that is not set, and where it is read', async () => {
    const runtime = await Runtime.create(services, {
      env,
      read: (path) =>
        path === hello
          ? readFile(hello, 'utf8').then((source) =>
              source.replace('greeting = "Hello"', 'greeting = %env(TESSERE_TEST_UNSET)%'),
            )
          : readFile(path, 'utf8'),
    });
    await expect(runtime.start(hello)).rejects.toThrow(
      /The environment variable 'TESSERE_TEST_UNSET', read at .*examples\/hello\/index\.tess:\d+:\d+, is not set/,
    );
    await runtime.close();
  });

  it("configures a listener from the project's config", async () => {
    const port = await freePort();
    const script = `Project {
  title = "Port"
  Config {
    port = %env(TESSERE_TEST_PORT)%
  }
  Listeners [
    HttpListener(api) {
      Config {
        port = {{ Number(config.port) }}
      }
      Routes [
        Route(ping) {
          method = "GET"
          path = "/ping"
          Handler {
            workflow = @ping
          }
          Responders [
            HttpResponder(pong) {
              body = "pong"
            }
          ]
        }
      ]
    }
  ]
  Workflows [
    Workflow(ping) {
      Steps [
        DataStep(pong) {
          source = {{ true }}
        }
      ]
    }
  ]
}`;
    const runtime = await Runtime.create(services, {
      env: { ...env, TESSERE_TEST_PORT: String(port) },
      read: () => Promise.resolve(script),
    });
    running.push(runtime);
    const { diagnostics, project } = await runtime.start('port.tess');
    expect(diagnostics).toEqual([]);
    expect(project).not.toBeNull();

    const response = await fetch(`http://127.0.0.1:${port}/ping`);
    expect(await response.text()).toBe('pong');
  });

  it('runs one service at a time', async () => {
    const runtime = await helloOn(await freePort());
    running.push(runtime);
    await runtime.start(hello);
    await expect(runtime.start(hello)).rejects.toThrow('The runtime is already running a service');
  });
});

describe('Runtime.close', () => {
  it('stops the service that started', async () => {
    const port = await freePort();
    const runtime = await helloOn(port);
    await runtime.start(hello);
    await runtime.close();
    await expect(fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST' })).rejects.toThrow();
  });
});
