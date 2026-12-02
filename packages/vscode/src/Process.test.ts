import { tmpdir } from 'node:os';
import { describe, expect, it } from '@jest/globals';
import { run } from './Process';

// Running a command as the extension runs tessere: a real process, Node.js
// itself.

describe('run', () => {
  it('collects what a command writes, and its exit code', async () => {
    const script = "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)";
    expect(await run(process.execPath, ['-e', script], { cwd: tmpdir(), timeout: 30_000 })).toEqual({
      code: 3,
      stdout: 'out',
      stderr: 'err',
    });
  });

  it('runs it in the folder it is given', async () => {
    const { stdout } = await run(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], {
      cwd: tmpdir(),
      timeout: 30_000,
    });
    expect(stdout).toBe(tmpdir());
  });

  it('says why a command could not start, without an exit code', async () => {
    const result = await run('/no/such/tessere', ['components', '--json'], { cwd: tmpdir(), timeout: 30_000 });
    expect(result.code).toBeNull();
    expect(result.stderr).toContain('ENOENT');
  });
});
