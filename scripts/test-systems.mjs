/**
 * Runs the end-to-end tests against real systems, such as databases, which it starts for the run
 * and deletes after it (NFR-024).
 *
 * Usage:
 *   npm run test:systems [<system> ...] [-- <jest-option> ...]
 *
 * The systems are the services of `packages/qa/systems/compose.yaml`, such as `mysql`; with none
 * named, all of them. Each has a test file named after it in that folder, such as `Mysql.test.ts`.
 * The first argument that starts with a dash, and those after it, are passed to Jest.
 *
 * Examples:
 *   npm run test:systems
 *   npm run test:systems mysql redis
 *   npm run test:systems neo4j -- -t 'signs in'
 *
 * It builds `packages/qa` and the packages it depends on, starts the systems with Docker Compose,
 * as a project of this process's own, so that runs don't get in each other's way, and waits until
 * they are ready. The tests get the ports of the host, by system, as JSON in `TESSERE_SYSTEMS`:
 * those that Docker picked, and Kafka's, which this script picks, since Kafka has to know it when
 * it starts. The collector writes what it decodes to a folder that this script makes for the run,
 * which the tests get as `COLLECTOR_OUTPUT`, and read. Then it deletes the systems with what they
 * hold, and that folder, also when a test fails, a system doesn't start, or a signal such as that
 * of Ctrl+C ends the run. Each run needs empty systems, so Jest's `--watch` and `--watchAll`, which
 * run the tests again on the same ones, are refused.
 *
 * Nothing is skipped: it fails when Docker isn't there, when a system doesn't start, whose logs it
 * then ends with, and when a system has no test file. Otherwise its exit status is Jest's. It needs
 * Docker with Compose, and network access the first time, to fetch the images.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { constants } from 'node:os';
import { basename, join, relative } from 'node:path';
import { parse } from 'yaml';
import { build, packages, root } from './workspace.mjs';

const folder = join(root, 'packages/qa/systems');
const composeFile = join(folder, 'compose.yaml');
const { services } = parse(readFileSync(composeFile, 'utf8'));
const project = `tessere-systems-${process.pid}`;
// The run's own folder, for the collector to write to. In the repository's .tmp/, which Git
// ignores, and not in the system's temporary folder: Docker installed as a snap has a /tmp of its
// own, and would mount another folder of that name.
const runFolder = join(root, '.tmp', project);
const collectorOutput = join(runFolder, 'collector');
// How long the systems have to be ready once their images are there, in seconds.
const READY_TIMEOUT = 300;
// How long a program has to end once a signal came, in milliseconds.
const KILL_TIMEOUT = 10_000;

const args = process.argv.slice(2);
const firstOption = args.findIndex((arg) => arg.startsWith('-'));
const names = [...new Set(firstOption === -1 ? args : args.slice(0, firstOption))];
// npm takes the `--` away; it is there when the script is run without npm.
const jestOptions = firstOption === -1 ? [] : args.slice(firstOption).filter((arg, i) => i > 0 || arg !== '--');
const systems = names.length ? names : Object.keys(services);
// How many ports of the host to try for Kafka, as another program can take one before Docker does.
const PORT_ATTEMPTS = 3;
// Docker's environment, for compose.yaml: the collector's folder, and the user it writes as, this
// process's, so that what it writes can be deleted; and the port of the host for Kafka, which
// `start` gives it.
const env = { ...process.env, COLLECTOR_OUTPUT: collectorOutput };
if (process.getuid && process.getgid) {
  env.COLLECTOR_USER = `${process.getuid()}:${process.getgid()}`;
}

// The program that runs, which a signal ends; the signal, if one came; and whether the systems are
// being deleted, which a signal doesn't end.
let running;
let signalled;
let deleting = false;

function step(message) {
  process.stderr.write(`${message}\n`);
}

function exit(message) {
  step(message);
  process.exit(1);
}

// Runs a program, and gives its exit status and what it wrote to pipes, which `show` also prints as
// it comes.
function run(command, commandArgs, options, { show = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, options);
    running = child;
    const written = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      child[name]?.setEncoding('utf8').on('data', (text) => {
        written[name] += text;
        if (show) {
          process.stderr.write(text);
        }
      });
    }
    child.once('error', reject);
    child.once('close', (status) => {
      running = undefined;
      resolve({ status: status ?? 1, ...written });
    });
  });
}

// Runs docker. It writes to pipes, since Docker installed as a snap writes nothing to a file it
// inherits. In a process group of its own, so that Ctrl+C reaches only this script, which then
// ends it, or lets it finish deleting. In the folder of the Compose file, since Compose reads the
// `.env` of the folder it runs in, and the root's isn't for it.
function docker(dockerArgs, output) {
  return run('docker', dockerArgs, { cwd: folder, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }, output);
}

function compose(composeArgs, output) {
  return docker(['compose', '-p', project, '-f', composeFile, ...composeArgs], output);
}

function freePort() {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// The test file of a system, named after it: that of mysql is Mysql.test.ts.
function testFile(system) {
  return join(folder, `${system[0].toUpperCase()}${system.slice(1)}.test.ts`);
}

// Fails unless Docker and Compose are there, and Docker's daemon answers.
async function checkDocker() {
  for (const command of [
    ['compose', 'version'],
    ['version', '--format', '{{.Server.Version}}'],
  ]) {
    const { status, stdout, stderr } = await docker(command).catch((error) => {
      if (error.code === 'ENOENT') {
        exit("These tests need Docker, with Compose: docker isn't installed, or isn't on the PATH.");
      }
      throw error;
    });
    if (status !== 0) {
      exit(`These tests need Docker, with Compose: docker ${command[0]} failed:\n${stdout}${stderr}`.trim());
    }
  }
}

// Starts the systems, and waits until they are ready. Gives whether they are.
async function start() {
  const missing = [];
  for (const system of systems) {
    const { image } = services[system];
    if ((await docker(['image', 'inspect', '--format', '{{.Id}}', image])).status !== 0) {
      missing.push(image);
    }
  }
  if (signalled) {
    return false;
  }
  step(`Starting ${systems.map((system) => `${system} (${services[system].image})`).join(', ')}`);
  if (missing.length) {
    step(`Fetching ${missing.join(', ')} first, which can take minutes`);
  }
  // Before Docker would make it, as root.
  mkdirSync(collectorOutput, { recursive: true });
  for (let attempt = 1; ; attempt += 1) {
    env.KAFKA_PORT = String(await freePort());
    const { status, stderr } = await compose(
      ['up', '-d', '--wait', '--wait-timeout', String(READY_TIMEOUT), '--quiet-pull', ...systems],
      { show: true },
    );
    if (status === 0 || signalled) {
      return status === 0;
    }
    if (attempt === PORT_ATTEMPTS || !/port is already allocated|address already in use/.test(stderr)) {
      step("The systems didn't start.");
      await printLogs();
      return false;
    }
    // Compose makes Kafka's container again, as its port is another, and goes on with the others.
    step('Another program took the port picked for Kafka, so trying another one');
  }
}

// Prints the end of the logs of the systems that aren't ready, and their last health check: of those
// that failed, or else those whose health check still runs, and not those without one, such as the
// collector, which are ready once they run; of all of them when Compose doesn't say.
async function printLogs() {
  const { status, stdout } = await compose(['ps', '--all', '--format', '{{.Service}} {{.State}} {{.Health}}']);
  const lines = status === 0 ? stdout.split('\n').filter(Boolean) : systems;
  const states = lines.map((line) => line.split(' '));
  const failed = states.filter(([, state, health]) => state !== 'running' || health === 'unhealthy');
  const waiting = states.filter(([, , health]) => health === 'starting');
  for (const [system] of failed.length ? failed : waiting) {
    const logs = await compose(['logs', '--no-color', '--no-log-prefix', '--tail', '40', system]);
    step(`\nThe end of the logs of ${system}:\n${logs.stdout}${logs.stderr}`.trimEnd());
    const check = await lastHealthCheck(system);
    if (check) {
      step(`\nThe last health check of ${system}:\n${check}`);
    }
  }
}

// What the last health check of a system wrote, which its logs don't hold.
async function lastHealthCheck(system) {
  const id = (await compose(['ps', '--all', '--quiet', system])).stdout.trim();
  const { status, stdout } = await docker(['inspect', '--format', '{{json .State.Health}}', id]);
  return status === 0 ? JSON.parse(stdout)?.Log?.at(-1)?.Output.trim() : undefined;
}

// The ports of the host at which the systems are, by system.
async function findPorts() {
  const ports = {};
  for (const system of systems) {
    // Such as 127.0.0.1::3306, whose last part is the port in the container.
    const inside = services[system].ports[0].split(':').at(-1);
    const { status, stdout, stderr } = await compose(['port', system, inside]);
    const port = Number(stdout.trim().split(':').at(-1));
    if (status !== 0 || !Number.isInteger(port) || port === 0) {
      throw new Error(`Docker gives no port for ${system}:\n${stdout}${stderr}`);
    }
    ports[system] = port;
  }
  return ports;
}

// Runs the systems' tests, and gives Jest's exit status.
async function runTests(ports) {
  const { status } = await run(
    process.execPath,
    [
      // See scripts/test.mjs.
      '--experimental-vm-modules',
      '--disable-warning=ExperimentalWarning',
      join(root, 'node_modules/jest/bin/jest.js'),
      '--roots',
      folder,
      '--testMatch',
      ...systems.map((system) => `**/${basename(testFile(system))}`),
      '--passWithNoTests=false',
      ...jestOptions,
    ],
    {
      cwd: root,
      env: { ...process.env, TESSERE_SYSTEMS: JSON.stringify(ports), COLLECTOR_OUTPUT: collectorOutput },
      stdio: 'inherit',
    },
  );
  return status;
}

// Deletes the systems, with what they hold, and the run's folder, which they no longer write to.
// Gives whether it could.
async function remove() {
  deleting = true;
  step(`Deleting ${systems.join(', ')}`);
  // At once, since nothing they hold is kept.
  const { status, stdout, stderr } = await compose(['down', '-v', '--timeout', '0']);
  if (status !== 0) {
    const command = `docker compose -p ${project} -f ${relative(root, composeFile)} down -v`;
    step(`The systems could not be deleted:\n${stdout}${stderr}Delete them with: ${command}`);
  }
  try {
    rmSync(runFolder, { recursive: true, force: true });
  } catch (error) {
    step(`${relative(root, runFolder)} could not be deleted: ${error.message}`);
    return false;
  }
  return status === 0;
}

const unknown = names.filter((name) => !Object.hasOwn(services, name));
if (unknown.length) {
  exit(`Unknown system "${unknown.join('", "')}". Systems: ${Object.keys(services).join(', ')}.`);
}
// Jest would run the tests again on systems that hold what the run before left.
const watch = jestOptions.find((option) => /^--watch(All)?(=true)?$/.test(option));
if (watch) {
  exit(`These tests can't run with ${watch}: each run needs empty systems, which only a new run starts.`);
}
const untested = systems.filter((system) => !existsSync(testFile(system)));
if (untested.length) {
  exit(`No tests: ${untested.map((system) => `${system} needs ${relative(root, testFile(system))}`).join(', ')}.`);
}
await checkDocker();
build(packages.filter(({ path }) => path === 'packages/qa'));

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    // npm passes on the signal that the terminal has sent too, and a second one changes nothing:
    // what was started is deleted first.
    if (signalled) {
      return;
    }
    signalled = signal;
    const ended = running;
    if (ended && !deleting) {
      ended.kill('SIGTERM');
      setTimeout(() => ended.kill('SIGKILL'), KILL_TIMEOUT).unref();
    }
  });
}
// A terminal that is closed can't be written to, which must not keep the systems from being
// deleted.
process.stdout.on('error', () => undefined);
process.stderr.on('error', () => undefined);

let status = 1;
try {
  if (await start()) {
    const ports = await findPorts();
    if (!signalled) {
      status = await runTests(ports);
    }
  }
} catch (error) {
  if (!signalled) {
    step(error.message);
  }
}
if (!(await remove())) {
  status ||= 1;
}
process.exit(signalled ? 128 + constants.signals[signalled] : status);
