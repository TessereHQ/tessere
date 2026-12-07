import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Runtime } from '@tessere/runtime';
import { distribution } from './index';

// The file's first test loads the whole distribution, which takes seconds, and longer on a busy machine.
jest.setTimeout(30_000);

// What a script's Config reads as process (CORE-045), from @tessere/config's
// ProcessValues, on the distribution of the end-to-end tests (NFR-019): what
// the machine gives, and what a test pins in its place. The project is
// written to a directory of its own (NFR-018).

// Keeps the system log out of the test output.
const env = { LOG_LEVEL: 'fatal' };

const SCRIPT = `Project
  title = "Workers"

  Config
    workers = {{ process.cpus * 2 }}
    instance = {{ \`\${process.hostname}-\${process.pid}\` }}
    platform = {{ process.platform }}
    memory = {{ process.memory }}

  HttpListener(web)
    Config
      port = 8080
    Routes
      Route(about)
        method = "GET"
        path = "/about"
        Handlers
          Handler
            Workflow(@about)
            Responders
              Responder
                body = {{ workflow }}

  Workflow(about)
    Result
      workers: integer
      instance: string
      platform: string
      memory: integer
      resolver = {{ ({ workers: config.workers, instance: config.instance, platform: config.platform, memory: config.memory }) }}
    Steps
      DataStep(nothing)
        resolver = {{ null }}
`;

const TESTS = `TestSuite
  Test(machine)
    Workflow(@about)
    Expect
      result
        workers = ${availableParallelism() * 2}
        instance = "${hostname()}-${process.pid}"
        platform = "${process.platform}"
      that = {{ result.memory > 0 }}

  Test(pinned)
    process
      cpus = 3
      hostname = "shop"
      pid = 7
    Workflow(@about)
    Expect
      result
        workers = 6
        instance = "shop-7"
`;

const runtimes: Runtime[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('process in Config', () => {
  it("reads the machine's values, and those a test pins in their place", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tessere-qa-process-'));
    dirs.push(dir);
    await writeFile(join(dir, 'index.tess'), SCRIPT);
    await writeFile(join(dir, 'index.test.tess'), TESTS);
    const runtime = await Runtime.create(distribution, { env });
    runtimes.push(runtime);

    const result = await runtime.test(join(dir, 'index.test.tess'));
    expect(result.diagnostics.map(String)).toEqual([]);
    expect(
      result.files.flatMap(({ tests }) =>
        tests.map(({ id, failures }) => [id, failures.map(({ message }) => message)]),
      ),
    ).toEqual([
      ['machine', []],
      ['pinned', []],
    ]);
  });
});
