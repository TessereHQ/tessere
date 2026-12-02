/**
 * Builds the Standard Distribution's Docker image and checks that it works as the specification
 * says (RT-001 to RT-004, RT-013, DIST-004).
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
 * - the image doesn't run as root;
 * - it holds no type declarations or source maps, which Node doesn't load, but the licences of
 *   its packages;
 * - the install scripts its components name ran, and only those: Kafka's client loads, with its
 *   native binary;
 * - a service image that only copies a script to `/app/script` validates and starts it, answers
 *   on its port, and exits with 0 when `docker stop` sends SIGTERM;
 * - a service image whose script has errors exits with 1, naming them;
 * - `packages/tessere/docker/tessere`, the script that runs the image as the tessere command, runs
 *   it on the files of the folder it is run in, and gives the container the environment it is run
 *   in, but for the host's `PATH` (RT-017).
 *
 * It removes its containers, images and files afterwards. It needs Docker with BuildKit and
 * network access, and fails, rather than skips, if they aren't there. CI runs it in a job of its
 * own; the pre-commit hook doesn't, because Docker may not be available where commits are made.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './workspace.mjs';

const { name, version } = JSON.parse(readFileSync(join(root, 'packages/tessere/package.json'), 'utf8'));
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

const HELLO = `Project
  title = "Image check"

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
        resolver = {{ ({ message: \`Hello, \${params.name}!\` }) }}
`;

const BROKEN = `Project
  title = "Broken"

  Nonsense(thing)
    value = 1
`;

mkdirSync(join(root, '.tmp'), { recursive: true });
const dir = mkdtempSync(join(root, '.tmp', 'image-check-'));
// The image's user, whose id may not be the host's, reads these files.
chmodSync(dir, 0o755);
const containers = [];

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

  step('--version names the distribution (DIST-004)');
  assert.equal(dockerOk(['run', '--rm', image, '--version']), `${name} ${version}`);

  step('validate works on mounted files (RT-013)');
  const mount = ['--volume', `${dir}:/work`];
  assert.match(dockerOk(['run', '--rm', ...mount, image, 'validate', '--script', 'service/index.tess']), /is valid/);
  const invalid = docker(['run', '--rm', ...mount, image, 'validate', '--script', 'broken/index.tess']);
  assert.equal(invalid.status, 1, `validate of a broken script exited with ${String(invalid.status)}`);
  assert.match(invalid.stderr, /Nonsense/);

  step('components --json exports the distribution, as the VS Code extension runs it (DIST-005)');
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
      '--security-opt',
      'no-new-privileges',
      image,
      'components',
      '--json',
    ]),
  );
  assert.deepEqual(exported.distribution, { name, version });
  assert.equal(exported.format, 1);

  step("The image doesn't run as root (RT-004)");
  assert.notEqual(dockerOk(['run', '--rm', '--entrypoint', 'id', image, '-u']), '0');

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
  let answer;
  for (let attempt = 0; attempt < 60 && answer === undefined; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/hello`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada' }),
      });
      answer = await response.json();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  assert.deepEqual(
    answer,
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

  step('The image works as the specification says.');
} finally {
  for (const container of containers) {
    docker(['rm', '--force', container]);
  }
  docker(['rmi', '--force', broken, service, image]);
  rmSync(dir, { recursive: true, force: true });
}
