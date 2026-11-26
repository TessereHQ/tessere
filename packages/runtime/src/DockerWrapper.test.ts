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
// arguments separated by tabs, has the image if IMAGE_PRESENT is 1, and
// exits from run with RUN_EXIT.
const DOCKER = `#!/usr/bin/env bash
(IFS=$'\\t'; echo "$*") >> "$CALLS"
case "$1 $2" in
  "image inspect") [ "$IMAGE_PRESENT" = 1 ] ;;
  "pull "*) echo "pulled $2" ;;
  "run "*) echo "the command's result"; exit "\${RUN_EXIT:-0}" ;;
esac
`;

type Run = { status: number | null; stdout: string; stderr: string; calls: string[][]; folder: string };

async function run(args: string[], env: Record<string, string> = {}, system = 'Linux'): Promise<Run> {
  const dir = await mkdtemp(join(tmpdir(), 'tessere-wrapper-'));
  dirs.push(dir);
  const bin = join(dir, 'bin');
  const folder = join(dir, 'project folder');
  await mkdir(bin);
  await mkdir(folder);
  await writeFile(join(bin, 'docker'), DOCKER);
  await writeFile(join(bin, 'uname'), `#!/usr/bin/env bash\necho ${system}\n`);
  await chmod(join(bin, 'docker'), 0o755);
  await chmod(join(bin, 'uname'), 0o755);
  const calls = join(dir, 'calls.txt');
  const result = spawnSync('bash', [wrapper, ...args], {
    cwd: folder,
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH ?? ''}`, CALLS: calls, IMAGE_PRESENT: '1', ...env },
  });
  const recorded = await readFile(calls, 'utf8').catch(() => '');
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls: recorded
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('\t')),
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

describe('docker/tessere', () => {
  it('runs tessere in the image, with the working folder at /work, and the arguments as they are given', async () => {
    const result = await run(['validate', '--script', 'service/my script.tess']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("the command's result\n");
    const uid = String(process.getuid?.() ?? '');
    const gid = String(process.getgid?.() ?? '');
    expect(runCall(result)).toEqual([
      'run',
      '--rm',
      '--network',
      'host',
      '--mount',
      `type=bind,src=${result.folder},dst=/work`,
      '--workdir',
      '/work',
      '--user',
      `${uid}:${gid}`,
      'ghcr.io/tesserehq/runtime:latest',
      'validate',
      '--script',
      'service/my script.tess',
    ]);
  });

  it('pulls the image before its first run, with its progress on stderr', async () => {
    const result = await run(['--version'], { IMAGE_PRESENT: '0' });
    expect(result.calls.map(([command, sub]) => [command, sub])).toEqual([
      ['image', 'inspect'],
      ['pull', 'ghcr.io/tesserehq/runtime:latest'],
      ['run', '--rm'],
    ]);
    expect(result.stdout).toBe("the command's result\n");
    expect(result.stderr).toBe(
      'tessere: pulling ghcr.io/tesserehq/runtime:latest\npulled ghcr.io/tesserehq/runtime:latest\n',
    );

    const present = await run(['--version']);
    expect(present.calls.map(([command]) => command)).toEqual(['image', 'run']);
  });

  it('runs the image TESSERE_IMAGE names, on the network TESSERE_NETWORK names, with TESSERE_DOCKER_OPTS', async () => {
    const call = runCall(
      await run(['run', '--script', 'index.tess'], {
        TESSERE_IMAGE: 'acme/tessere:1.0.0',
        TESSERE_NETWORK: 'bridge',
        TESSERE_DOCKER_OPTS: ' -e PG_PASS  -p 8080:8080 ',
      }),
    );
    expect(call.slice(0, 4)).toEqual(['run', '--rm', '--network', 'bridge']);
    expect(call.slice(-8)).toEqual([
      '-e',
      'PG_PASS',
      '-p',
      '8080:8080',
      'acme/tessere:1.0.0',
      'run',
      '--script',
      'index.tess',
    ]);
  });

  it('passes on LOG_LEVEL, LOG_FORMAT and TZ when they are set, and no terminal when there is none', async () => {
    const call = runCall(await run(['--version'], { LOG_LEVEL: 'debug', TZ: 'Europe/Amsterdam', LOG_FORMAT: '' }));
    expect(call).toContain('LOG_LEVEL');
    expect(call).toContain('TZ');
    expect(call).not.toContain('LOG_FORMAT');
    expect(call).not.toContain('--tty');
  });

  it('runs as the image user on macOS, where Docker Desktop owns the shared files, and refuses another system', async () => {
    const mac = runCall(await run(['--version'], {}, 'Darwin'));
    expect(mac).not.toContain('--user');

    const windows = await run(['--version'], {}, 'MINGW64_NT-10.0');
    expect(windows.status).toBe(2);
    expect(windows.stderr).toContain("MINGW64_NT-10.0 isn't supported. Run this script in WSL");
    expect(windows.calls).toEqual([]);
  });

  it("shows the command's help without arguments, rather than the image's default command", async () => {
    expect(runCall(await run([])).slice(-2)).toEqual(['ghcr.io/tesserehq/runtime:latest', '--help']);
  });

  it('exits with the exit code of the command', async () => {
    expect((await run(['validate', '--script', 'broken.tess'], { RUN_EXIT: '1' })).status).toBe(1);
  });

  it('says so when Docker is not installed', () => {
    // bash by its path, since the PATH the script gets has nothing on it.
    const bash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
    const result = spawnSync(bash, [wrapper, '--version'], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain("tessere: Docker isn't installed, or isn't on the PATH");
  });
});
