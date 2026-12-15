import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from '@jest/globals';
import { batchArgument, isBatch, run } from './Process';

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
    // A process sees the real path of its folder, without symbolic links: on
    // macOS, the temporary folder is under /var, a link to /private/var.
    expect(stdout).toBe(realpathSync(tmpdir()));
  });

  it('says why a command could not start, without an exit code', async () => {
    const result = await run('/no/such/tessere', ['export', 'components', '--json'], {
      cwd: tmpdir(),
      timeout: 30_000,
    });
    expect(result.code).toBeNull();
    expect(result.stderr).toContain('ENOENT');
  });
});

describe('a Windows batch file', () => {
  it('is a .cmd or .bat command on Windows', () => {
    expect(isBatch('C:\\Program Files\\nodejs\\tessere.cmd', 'win32')).toBe(true);
    expect(isBatch('C:\\tools\\tessere.BAT', 'win32')).toBe(true);
    expect(isBatch('C:\\tools\\tessere.exe', 'win32')).toBe(false);
    expect(isBatch('/usr/local/bin/tessere.cmd', 'linux')).toBe(false);
  });

  it('gets its arguments quoted when cmd.exe would read them, and refuses those it would read despite quotes', () => {
    expect(batchArgument('--debug-port')).toBe('--debug-port');
    expect(batchArgument('C:\\work\\shop\\index.tess')).toBe('C:\\work\\shop\\index.tess');
    expect(batchArgument('C:\\Users\\Ada Lovelace\\shop & co\\index.tess')).toBe(
      '"C:\\Users\\Ada Lovelace\\shop & co\\index.tess"',
    );
    expect(() => batchArgument('100%')).toThrow(
      "A Windows batch file can't be given an argument with a quote, a % or a line break: 100%",
    );
    expect(() => batchArgument('say "hi"')).toThrow("A Windows batch file can't be given an argument");
  });
});
