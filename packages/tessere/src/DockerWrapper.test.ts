import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from '@jest/globals';

// docker/tessere, the script that runs the tessere command in the image, with
// a docker of the test's own in its place, which records how it is called,
// and a uname that gives the system the test names (NFR-017).

const wrapper = fileURLToPath(new URL('../docker/tessere', import.meta.url));
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A docker that writes each call to calls.txt, one per line with its
// arguments separated by tabs, and the environment it runs a container from
// to calls.txt.env, has the image if IMAGE_PRESENT is 1, and exits from run
// with RUN_EXIT.
const DOCKER = `#!/usr/bin/env bash
(IFS=$'\\t'; echo "$*") >> "$CALLS"
case "$1 $2" in
  "image inspect") [ "$IMAGE_PRESENT" = 1 ] ;;
  "pull "*) echo "pulled $2" ;;
  "run "*) printenv > "$CALLS.env"; echo "the command's result"; exit "\${RUN_EXIT:-0}" ;;
esac
`;

type Run = {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: string[][];
  // The environment of docker run, which gives a variable that it names
  // without a value the value it has there.
  dockerEnv: Map<string, string>;
  // The user's home folder, and the folder the script runs in, in it unless
  // the test names another.
  home: string;
  folder: string;
};

type Where = { system?: string; folder?: string; envFile?: string };

async function run(args: string[], env: Record<string, string> = {}, where: Where = {}): Promise<Run> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-wrapper-'));
  dirs.push(dir);
  const bin = join(dir, 'bin');
  const home = join(dir, 'home');
  const folder = where.folder ?? join(home, 'project folder');
  await mkdir(bin);
  await mkdir(home);
  await mkdir(folder, { recursive: true });
  if (where.envFile !== undefined) {
    await writeFile(join(folder, '.env'), where.envFile);
  }
  const system = where.system ?? 'Linux';
  await writeFile(join(bin, 'docker'), DOCKER);
  await writeFile(join(bin, 'uname'), `#!/usr/bin/env bash\necho ${system}\n`);
  await chmod(join(bin, 'docker'), 0o755);
  await chmod(join(bin, 'uname'), 0o755);
  const calls = join(dir, 'calls.txt');
  const result = spawnSync('bash', [wrapper, ...args], {
    cwd: folder,
    encoding: 'utf8',
    // PWD, as the shell that runs the script gives it, keeps the working
    // folder at the path it was reached by. Without it, bash takes the path
    // with its links resolved: /private/var/... for macOS's temporary
    // folder, whose /var links there, while HOME keeps /var/...
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      CALLS: calls,
      IMAGE_PRESENT: '1',
      HOME: home,
      PWD: folder,
      ...env,
    },
  });
  const recorded = await readFile(calls, 'utf8').catch(() => '');
  // printenv's lines, which hold one variable each, since no value the tests
  // give holds a line break.
  const printed = await readFile(`${calls}.env`, 'utf8').catch(() => '');
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls: recorded
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('\t')),
    dockerEnv: new Map(
      printed
        .split('\n')
        .filter((line) => line.includes('='))
        .map((line): [string, string] => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    ),
    home,
    folder,
  };
}

// The arguments of the docker run call.
function runCall({ calls }: Run): string[] {
  const call = calls.find(([command]) => command === 'run');
  if (call === undefined) {
    throw new Error('docker run was not called');
  }
  return call;
}

// The arguments of a docker run call, without the variables it passes on.
function withoutEnv(call: string[]): string[] {
  return call.filter((arg, i) => arg !== '--env' && call[i - 1] !== '--env');
}

// The variables the container gets, as docker gives them: those that --env
// or -e set to a value, and those that they name without one, with the value
// docker has for them.
function containerEnv(result: Run): Map<string, string> {
  const call = runCall(result);
  const env = new Map<string, string>();
  for (const [i, arg] of call.entries()) {
    const variable = call[i + 1];
    if ((arg !== '--env' && arg !== '-e') || variable === undefined) {
      continue;
    }
    const equals = variable.indexOf('=');
    const name = equals >= 0 ? variable.slice(0, equals) : variable;
    const value = equals >= 0 ? variable.slice(equals + 1) : result.dockerEnv.get(variable);
    if (value !== undefined) {
      env.set(name, value);
    }
  }
  return env;
}

describe('docker/tessere', () => {
  it('runs tessere in the image, with the home folder at its own path, in the working folder, with the arguments as they are given, and no terminal when there is none', async () => {
    const result = await run(['validate', '--script', 'service/my script.tess']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("the command's result\n");
    const uid = String(process.getuid?.() ?? '');
    const gid = String(process.getgid?.() ?? '');
    expect(withoutEnv(runCall(result))).toEqual([
      'run',
      '--rm',
      '--network',
      'host',
      '--mount',
      `type=bind,src=${result.home},dst=${result.home}`,
      '--workdir',
      result.folder,
      '--user',
      `${uid}:${gid}`,
      'ghcr.io/tesserehq/tessere:latest',
      'validate',
      '--script',
      'service/my script.tess',
    ]);
  });

  it('mounts the working folder at its own path too, when it is outside the home folder', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'tessere-wrapper-outside-'));
    dirs.push(outside);
    const result = await run(['run', '--script', `${outside}/index.tess`], {}, { folder: outside });
    const call = runCall(result);
    expect(call.slice(3, 9)).toEqual([
      'host',
      '--mount',
      `type=bind,src=${result.home},dst=${result.home}`,
      '--mount',
      `type=bind,src=${outside},dst=${outside}`,
      '--workdir',
    ]);
    expect(call[9]).toBe(outside);
    expect(call.slice(-2)).toEqual(['--script', `${outside}/index.tess`]);

    // Without a home folder, the working folder alone.
    const homeless = runCall(await run(['--version'], { HOME: '' }));
    expect(homeless.filter((arg) => arg === '--mount')).toHaveLength(1);
  });

  it("refuses a working folder that would hide the image's own files", async () => {
    for (const folder of ['/', '/usr', '/opt']) {
      const result = await run(['--version'], {}, { folder });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`tessere: ${folder} can't be mounted in the container`);
      expect(result.calls).toEqual([]);
    }
  });

  it('pulls the image before its first run, with its progress on stderr', async () => {
    const result = await run(['--version'], { IMAGE_PRESENT: '0' });
    expect(result.calls.map(([command, sub]) => [command, sub])).toEqual([
      ['image', 'inspect'],
      ['pull', 'ghcr.io/tesserehq/tessere:latest'],
      ['run', '--rm'],
    ]);
    expect(result.stdout).toBe("the command's result\n");
    expect(result.stderr).toBe(
      'tessere: pulling ghcr.io/tesserehq/tessere:latest\npulled ghcr.io/tesserehq/tessere:latest\n',
    );

    const present = await run(['--version']);
    expect(present.calls.map(([command]) => command)).toEqual(['image', 'run']);
  });

  it('runs the image TESSERE_IMAGE names, on the network TESSERE_NETWORK names, with TESSERE_DOCKER_OPTS', async () => {
    const call = runCall(
      await run(['run', '--script', 'index.tess'], {
        TESSERE_IMAGE: 'acme/tessere:1.0.0',
        TESSERE_NETWORK: 'bridge',
        TESSERE_DOCKER_OPTS: ' -v /srv/data:/srv/data  -p 8080:8080 ',
      }),
    );
    expect(call.slice(0, 4)).toEqual(['run', '--rm', '--network', 'bridge']);
    expect(call.slice(-8)).toEqual([
      '-v',
      '/srv/data:/srv/data',
      '-p',
      '8080:8080',
      'acme/tessere:1.0.0',
      'run',
      '--script',
      'index.tess',
    ]);
  });

  it('loads the working folder .env, with the environment taking precedence', async () => {
    const envFile = 'TESSERE_IMAGE=acme/tessere:env\nPORT=8080\n';
    const fromFile = await run(['--version'], {}, { envFile });
    expect(withoutEnv(runCall(fromFile))).toContain('acme/tessere:env');
    expect(containerEnv(fromFile).get('PORT')).toBe('8080');

    const fromEnvironment = await run(
      ['--version'],
      { TESSERE_IMAGE: 'acme/tessere:environment', PORT: '8081' },
      { envFile },
    );
    expect(withoutEnv(runCall(fromEnvironment))).toContain('acme/tessere:environment');
    expect(containerEnv(fromEnvironment).get('PORT')).toBe('8081');
  });

  it('passes the environment on, as an installed tessere would get it, with the values off the command line', async () => {
    const result = await run(['run', '--script', 'index.tess'], {
      PORT: '8081',
      GREETING: 'Hi there',
      EMPTY: '',
      PG_PASS: 'secret value',
      LOG_LEVEL: 'debug',
      TZ: 'Europe/Amsterdam',
      TESSERE_WORKERS: '50%',
      TESSERE_TELEMETRY: 'true',
      OTEL_SERVICE_NAME: 'orders',
      NODE_ENV: 'production',
      http_proxy: 'http://proxy.example:3128',
    });
    expect(Object.fromEntries(containerEnv(result))).toMatchObject({
      PORT: '8081',
      GREETING: 'Hi there',
      EMPTY: '',
      PG_PASS: 'secret value',
      LOG_LEVEL: 'debug',
      TZ: 'Europe/Amsterdam',
      TESSERE_WORKERS: '50%',
      TESSERE_TELEMETRY: 'true',
      OTEL_SERVICE_NAME: 'orders',
      NODE_ENV: 'production',
      http_proxy: 'http://proxy.example:3128',
      // The home folder is at its own path in the container.
      HOME: result.home,
    });
    const call = runCall(result);
    const named = call.filter((_arg, i) => call[i - 1] === '--env');
    expect(named.filter((variable) => variable.includes('='))).toEqual([]);
    expect(call.filter((arg) => arg.includes('secret value'))).toEqual([]);
  });

  it("leaves out the variables that set up the host's own system, and its own, unless TESSERE_DOCKER_OPTS passes them", async () => {
    const result = await run(['--version'], {
      HOSTNAME: 'laptop',
      TMPDIR: '/var/folders/xy/T/',
      TMP: '/var/tmp',
      TEMP: '/var/tmp',
      NODE_OPTIONS: '--max-old-space-size=4096',
      NODE_PATH: '/usr/lib/node_modules',
      LD_LIBRARY_PATH: '/opt/lib',
      TESSERE_IMAGE: 'acme/tessere:1.0.0',
      TESSERE_NETWORK: 'bridge',
      TESSERE_DOCKER_OPTS: '-e NODE_OPTIONS',
    });
    const env = containerEnv(result);
    const host = ['PATH', 'HOSTNAME', 'TMPDIR', 'TMP', 'TEMP', 'NODE_PATH', 'LD_LIBRARY_PATH'];
    const own = ['TESSERE_IMAGE', 'TESSERE_NETWORK', 'TESSERE_DOCKER_OPTS'];
    expect([...host, ...own].filter((name) => env.has(name))).toEqual([]);
    expect(env.get('NODE_OPTIONS')).toBe('--max-old-space-size=4096');
  });

  it('runs as the image user on macOS, where Docker Desktop owns the shared files, and refuses another system', async () => {
    const mac = runCall(await run(['--version'], {}, { system: 'Darwin' }));
    expect(mac).not.toContain('--user');

    const windows = await run(['--version'], {}, { system: 'MINGW64_NT-10.0' });
    expect(windows.status).toBe(2);
    expect(windows.stderr).toContain("MINGW64_NT-10.0 isn't supported. Run this script in WSL");
    expect(windows.calls).toEqual([]);
  });

  it("shows the command's help without arguments, rather than the image's default command", async () => {
    expect(runCall(await run([])).slice(-2)).toEqual(['ghcr.io/tesserehq/tessere:latest', '--help']);
  });

  it("publishes the debug port of debug and test --debug to the host's loopback, on a network of the container's own", async () => {
    const bridge = { TESSERE_NETWORK: 'bridge' };
    const image = 'ghcr.io/tesserehq/tessere:latest';
    // The session listens on the container's addresses, unless the command says where.
    expect(withoutEnv(runCall(await run(['debug', '--script', 'index.tess'], bridge))).slice(-8)).toEqual([
      '--publish',
      '127.0.0.1:4711:4711',
      image,
      'debug',
      '--script',
      'index.tess',
      '--debug-host',
      '0.0.0.0',
    ]);
    const tests = ['test', '--debug', '--path', 'tests', '--debug-port', '4712', '--debug-host', '10.0.0.5'];
    expect(withoutEnv(runCall(await run(tests, bridge))).slice(-(tests.length + 3))).toEqual([
      '--publish',
      '127.0.0.1:4712:4712',
      image,
      ...tests,
    ]);
    // Nothing is published for a command that doesn't debug, nor on the host's network.
    for (const [args, env] of [
      [['test', '--path', 'tests'], bridge],
      [['run', '--script', 'index.tess', '--debug'], bridge],
      [['debug', '--script', 'index.tess'], {}],
    ] as const) {
      const call = withoutEnv(runCall(await run([...args], env)));
      expect(call).not.toContain('--publish');
      expect(call.slice(call.indexOf(image) + 1)).toEqual(args);
    }
  });

  it("refuses a debug port that can't be published from the container", async () => {
    const result = await run(['debug', '--script', 'index.tess', '--debug-port', '0'], { TESSERE_NETWORK: 'bridge' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("tessere: the debug port can't be published from the container");
    expect(result.calls.map(([command]) => command)).not.toContain('run');
  });

  it('exits with the exit code of the command', async () => {
    expect((await run(['validate', '--script', 'broken.tess'], { RUN_EXIT: '1' })).status).toBe(1);
  });

  it('says so when Docker is not installed', async () => {
    // In an empty folder, so that the script doesn't read the repository's own .env.
    const cwd = await mkdtemp(join(tmpdir(), 'tessere-docker-'));
    dirs.push(cwd);
    // bash by its path, since the PATH the script gets has nothing on it.
    const bash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
    const result = spawnSync(bash, [wrapper, '--version'], { encoding: 'utf8', cwd, env: { PATH: '/nonexistent' } });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain("tessere: Docker isn't installed, or isn't on the PATH");
  });
});
