/**
 * Builds the Standard Distribution's Docker image and checks that it works as the specification
 * says (RT-001 to RT-004, RT-009, RT-013, RT-017, DIST-004, DBG-007).
 *
 * Usage:
 *   npm run test:image
 *
 * This command accepts no arguments. It builds the image with `scripts/image.mjs`, under a tag of
 * its own, then checks, with scripts it writes under `.tmp/` (NFR-018), that:
 *
 * - `--version` names the distribution and its version;
 * - `validate` works on files mounted at the working folder, `/work`, and fails for a script
 *   with errors;
 * - `export skills` writes the distribution's agent skill into a mounted folder, with the chapters
 *   of its packages, which the image must keep although it leaves out their other Markdown;
 * - the image doesn't run as root;
 * - it has none of its base image's package managers for Node: npm, npx, corepack and yarn;
 * - it holds no type declarations or source maps, which Node doesn't load, but the licences of
 *   its packages;
 * - the install scripts its components name ran, and only those: Kafka's client loads, with its
 *   native binary;
 * - a service image that only copies a script to `/app/script` validates and starts it, answers
 *   on its port, and exits with 0 when `docker stop` sends SIGTERM;
 * - a service image whose script has errors exits with 1, naming them;
 * - `packages/tessere/docker/tessere`, the script that runs the image as the tessere command, runs
 *   it on the files of the folder it is run in, and gives the container the environment it is run
 *   in, but for the host's `PATH`, while tessere reads the folder's `.env` in it (RT-017);
 * - `docker/tessere debug`, on a network of the container's own, publishes the debug session's
 *   port to the host's loopback only, where a debugger reaches the session with the token of
 *   `TESSERE_DEBUG_TOKEN`, which the container gets from the environment; the service starts
 *   once the debugger is done, and stops when it disconnects (DBG-007, DBG-018, CLI-005).
 *
 * It removes its containers, images and files afterwards. It needs Docker with BuildKit and
 * network access, and fails, rather than skips, if they aren't there. CI runs it in a job of its
 * own; the pre-commit hook doesn't, because Docker may not be available where commits are made.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { parse } from 'yaml';
import { root } from './workspace.mjs';

const { name, version } = JSON.parse(readFileSync(join(root, 'packages/tessere/package.json'), 'utf8'));
// The name the distribution's service definition gives it, which the tessere command shows
// (DIST-011).
const title = parse(readFileSync(join(root, 'packages/tessere/services.yaml'), 'utf8')).name ?? name;
const image = `tessere-image-check:${process.pid}`;
const service = `${image}-service`;
const broken = `${image}-broken`;

// Runs docker, and gives its exit status and what it wrote.
function docker(args, { quiet = true } = {}) {
  const result = spawnSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'],
  });
  if (result.error?.code === 'ENOENT') {
    throw new Error("docker isn't installed, or isn't on the PATH.");
  }
  assert.ifError(result.error);
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

// Runs docker, and fails unless it succeeds.
function dockerOk(args, options) {
  const result = docker(args, options);
  assert.equal(result.status, 0, `docker ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout.trim();
}

function step(message) {
  process.stderr.write(`${message}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A port of the host's loopback that nothing listens on.
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Asks the service of HELLO to greet Ada, on a port of the host's loopback,
// until it answers, since it may still be starting. Gives what it answered,
// or undefined if it never did.
async function hello(port) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada' }),
      });
      return await response.json();
    } catch {
      await sleep(500);
    }
  }
  return undefined;
}

// A debugger's connection to a debug session, which speaks the Debug Adapter
// Protocol: it sends requests, and gives each its response.
class Debugger {
  static connect(port) {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port });
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.off('error', reject);
        resolve(new Debugger(socket));
      });
    });
  }

  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.seq = 0;
    this.waiting = new Map();
    socket.on('data', (data) => this.received(data));
    // An error ends the connection, which 'close' reports to the requests waiting.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      for (const { reject } of this.waiting.values()) {
        reject(new Error('The session closed the connection'));
      }
      this.waiting.clear();
    });
  }

  received(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    for (;;) {
      const end = this.buffer.indexOf('\r\n\r\n');
      if (end === -1) {
        return;
      }
      const length = Number(/Content-Length: *(\d+)/i.exec(this.buffer.subarray(0, end).toString())?.[1]);
      if (!Number.isInteger(length)) {
        this.socket.destroy();
        return;
      }
      if (this.buffer.length < end + 4 + length) {
        return;
      }
      const message = JSON.parse(this.buffer.subarray(end + 4, end + 4 + length).toString());
      this.buffer = this.buffer.subarray(end + 4 + length);
      if (message.type === 'response') {
        this.waiting.get(message.request_seq)?.resolve(message);
        this.waiting.delete(message.request_seq);
      }
    }
  }

  // Sends a request, and gives its response, or fails if none comes in time.
  request(command, args = {}, timeout = 10_000) {
    this.seq += 1;
    const seq = this.seq;
    const body = JSON.stringify({ seq, type: 'request', command, arguments: args });
    this.socket.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(seq);
        reject(new Error(`The session didn't answer ${command}`));
      }, timeout);
      this.waiting.set(seq, {
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  close() {
    this.socket.destroy();
  }
}

const HELLO = `Service
  name = "Image check"

  Config
    greeting = %env(IMAGE_CHECK_GREETING, "Hello")%

  HttpListener(api)
    Config
      port = 8080
    Routes
      Route(hello)
        method = "POST"
        path = "/hello"
        Handlers
          Handler
            Workflow(@greet)
              params
                name = {{ request.body?.name }}
            Responders
              Responder
                body
                  message = {{ workflow.message }}

  Workflow(greet)
    Params
      name: string
    Result
      message: string
    Steps
      DataStep(message)
        resolver = {{ ({ message: \`\${config.greeting}, \${params.name}!\` }) }}
`;

const BROKEN = `Service
  name = "Broken"

  Nonsense(thing)
    value = 1
`;

mkdirSync(join(root, '.tmp'), { recursive: true });
const dir = mkdtempSync(join(root, '.tmp', 'image-check-'));
// The image's user, whose id may not be the host's, reads these files.
chmodSync(dir, 0o755);
const containers = [];
const processes = [];

try {
  for (const [folder, script] of [
    ['service', HELLO],
    ['broken', BROKEN],
  ]) {
    mkdirSync(join(dir, folder));
    writeFileSync(join(dir, folder, 'index.tess'), script);
    writeFileSync(join(dir, `${folder}.Dockerfile`), `FROM ${image}\nCOPY ./${folder} /app/script\n`);
  }

  step(`Building ${name} ${version} as ${image}`);
  const build = spawnSync(process.execPath, [join(root, 'scripts/image.mjs'), name, '--tag', image], {
    cwd: root,
    stdio: 'inherit',
  });
  assert.equal(build.status, 0, 'The image could not be built.');

  step('--version names the distribution (DIST-004, DIST-011)');
  assert.equal(dockerOk(['run', '--rm', image, '--version']), `${title} ${version}`);

  step('validate works on mounted files (RT-013)');
  const mount = ['--volume', `${dir}:/work`];
  assert.match(dockerOk(['run', '--rm', ...mount, image, 'validate', '--script', 'service/index.tess']), /is valid/);
  const invalid = docker(['run', '--rm', ...mount, image, 'validate', '--script', 'broken/index.tess']);
  assert.equal(invalid.status, 1, `validate of a broken script exited with ${String(invalid.status)}`);
  assert.match(invalid.stderr, /Nonsense/);

  step('export components --json exports the distribution, as the VS Code extension runs it (DIST-005)');
  const exported = JSON.parse(
    dockerOk([
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      image,
      'export',
      'components',
      '--json',
    ]),
  );
  assert.deepEqual(exported.distribution, { name, version });
  assert.equal(exported.format, 1);

  step("export skills writes the agent skill into a mounted folder, with its packages' chapters");
  // As this user, as docker/tessere runs it, so that the files can be written here, and removed.
  const user = ['--user', `${process.getuid()}:${process.getgid()}`];
  dockerOk(['run', '--rm', ...user, ...mount, image, 'export', 'skills', '--target', 'skills/tessere']);
  const chapter = 'references/tessere/workflow.md';
  assert.ok(
    existsSync(join(dir, 'skills/tessere', chapter)),
    'The skill has no chapter of @tessere/workflow: does the image hold its skill/chapter.markdown?',
  );
  assert.ok(
    readFileSync(join(dir, 'skills/tessere/SKILL.md'), 'utf8').includes(`(${chapter})`),
    "SKILL.md doesn't link to the chapter of @tessere/workflow",
  );

  step("The image doesn't run as root (RT-004)");
  assert.notEqual(dockerOk(['run', '--rm', '--entrypoint', 'id', image, '-u']), '0');

  step('The image has no npm, npx, corepack or yarn (RT-009)');
  // Prints where each is, on the PATH or among the global packages, or nothing.
  const managers = `
    for name in npm npx corepack yarn yarnpkg; do
      command -v "$name"
      ls -d "/usr/local/lib/node_modules/$name"
    done 2>/dev/null
    ls -d /opt/yarn* 2>/dev/null
    true
  `;
  assert.equal(dockerOk(['run', '--rm', '--entrypoint', 'sh', image, '-c', managers]), '', 'The image has these');

  step("The image holds the licences of its packages, but none of the files Node doesn't load");
  const files = (...test) =>
    dockerOk(['run', '--rm', '--entrypoint', 'find', image, '/opt/tessere/node_modules', '-type', 'f', ...test]);
  const unused = files('(', '-name', '*.d.ts', '-o', '-name', '*.map', '-o', '-name', '*.ts', ')');
  assert.equal(
    unused,
    '',
    `The image holds files Node doesn't load, such as:\n${unused.split('\n').slice(0, 5).join('\n')}`,
  );
  assert.notEqual(files('-iname', 'license*'), '', 'The image holds no licence files');

  step("The install scripts its components name ran: Kafka's client loads, with its native binary");
  const client = '/opt/tessere/node_modules/@confluentinc/kafka-javascript';
  assert.match(
    dockerOk(['run', '--rm', '--entrypoint', 'node', image, '-p', `require('${client}').librdkafkaVersion`]),
    /^2\./,
  );

  step('A service image starts its script, and stops on SIGTERM (RT-002, RT-003)');
  dockerOk(['build', '--file', join(dir, 'service.Dockerfile'), '--tag', service, dir]);
  const container = dockerOk(['run', '--detach', '--publish', '127.0.0.1::8080', service]);
  containers.push(container);
  const port = dockerOk(['port', container, '8080/tcp']).split('\n')[0].split(':').at(-1);
  assert.deepEqual(
    await hello(Number(port)),
    { message: 'Hello, Ada!' },
    `The service didn't answer:\n${docker(['logs', container]).stdout}`,
  );
  dockerOk(['stop', container]);
  assert.equal(dockerOk(['inspect', '--format', '{{.State.ExitCode}}', container]), '0');

  step('A service image whose script has errors exits with 1, naming them (RT-003)');
  dockerOk(['build', '--file', join(dir, 'broken.Dockerfile'), '--tag', broken, dir]);
  const failed = docker(['run', '--rm', broken]);
  assert.equal(failed.status, 1, `The broken service exited with ${String(failed.status)}`);
  assert.match(failed.stderr, /Nonsense/);

  step('docker/tessere runs the image on the files of the working folder (RT-017)');
  // With a .env that a shell would stop at, and expand. The debugged service below greets with it.
  writeFileSync(join(dir, '.env'), 'UID=501\nIMAGE_CHECK_GREETING=pa$HOME word\n');
  const wrapper = spawnSync(
    'bash',
    [join(root, 'packages/tessere/docker/tessere'), 'validate', '--script', 'service/index.tess'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, TESSERE_IMAGE: image },
    },
  );
  assert.equal(wrapper.status, 0, `docker/tessere validate failed:\n${wrapper.stdout}${wrapper.stderr}`);
  assert.match(wrapper.stdout, /service\/index\.tess is valid/);

  step("docker/tessere gives the container the environment, but not the host's PATH (RT-017)");
  // printenv in place of tessere prints the values the container has.
  const printed = spawnSync('bash', [join(root, 'packages/tessere/docker/tessere'), 'PORT', 'PATH'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, TESSERE_IMAGE: image, TESSERE_DOCKER_OPTS: '--entrypoint printenv', PORT: '8081' },
  });
  assert.equal(printed.status, 0, `docker/tessere with printenv failed:\n${printed.stdout}${printed.stderr}`);
  assert.match(printed.stdout, /^8081\n\/opt\/tessere\/node_modules\/\.bin:/, `The container has:\n${printed.stdout}`);

  step("docker/tessere debug publishes the session's port to the host's loopback (DBG-007, DBG-018, CLI-005)");
  // On a network of the container's own, as Docker Desktop has it; the
  // service's own port is published too, to greet it once it starts.
  const debugPort = await freePort();
  const servicePort = await freePort();
  const token = randomUUID();
  const debugged = `tessere-image-check-${process.pid}-debug`;
  containers.push(debugged);
  const session = spawn(
    'bash',
    [
      join(root, 'packages/tessere/docker/tessere'),
      'debug',
      '--script',
      'service/index.tess',
      '--debug-port',
      String(debugPort),
    ],
    {
      cwd: dir,
      env: {
        ...process.env,
        TESSERE_IMAGE: image,
        TESSERE_NETWORK: 'bridge',
        TESSERE_DOCKER_OPTS: `--name ${debugged} --publish 127.0.0.1:${servicePort}:8080`,
        TESSERE_DEBUG_TOKEN: token,
        LOG_LEVEL: 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  processes.push(session);
  let logged = '';
  session.stdout.on('data', (data) => {
    logged += data;
  });
  session.stderr.on('data', (data) => {
    logged += data;
  });
  let ended = false;
  const exited = new Promise((resolve) => {
    session.on('close', (code) => {
      ended = true;
      resolve(code);
    });
  });
  // Docker accepts a connection on a published port before anything in the
  // container listens on it, and then closes it, so the debugger tries again
  // until the session answers.
  let attached;
  for (let attempt = 0; attempt < 60 && attached === undefined && !ended; attempt += 1) {
    const connected = await Debugger.connect(debugPort).catch(() => undefined);
    const initialized = await connected?.request('initialize', { adapterID: 'tessere' }, 5_000).catch(() => undefined);
    if (initialized === undefined) {
      connected?.close();
      await sleep(500);
    } else {
      assert.equal(initialized.success, true, `The session refused initialize: ${initialized.message}`);
      attached = connected;
    }
  }
  assert.ok(attached, `No debug session answered on 127.0.0.1:${debugPort}:\n${logged}`);
  assert.equal(dockerOk(['port', debugged, `${debugPort}/tcp`]), `127.0.0.1:${debugPort}`);
  const launched = await attached.request('launch', { token });
  assert.equal(launched.success, true, `The session refused the launch: ${launched.message}`);
  assert.equal((await attached.request('configurationDone')).success, true);
  // The value of the .env in the working folder, as it is written there (RT-017).
  assert.deepEqual(
    await hello(servicePort),
    { message: 'pa$HOME word, Ada!' },
    `The service didn't answer with the greeting of .env:\n${logged}`,
  );
  assert.equal((await attached.request('disconnect')).success, true);
  const code = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(resolve, 30_000, 'none, as it was still running after 30 s').unref()),
  ]);
  assert.equal(code, 0, `docker/tessere debug ended with ${String(code)}:\n${logged}`);
  assert.match(logged, new RegExp(`Waiting for a debugger on 0\\.0\\.0\\.0:${debugPort}`), logged);
  assert.match(logged, /The debugger stopped the service/, logged);

  step('The image works as the specification says.');
} finally {
  for (const child of processes) {
    child.kill('SIGKILL');
  }
  for (const container of containers) {
    docker(['rm', '--force', container]);
  }
  docker(['rmi', '--force', broken, service, image]);
  rmSync(dir, { recursive: true, force: true });
}
