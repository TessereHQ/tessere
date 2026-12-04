import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { Runner } from './Exporter';

/** A command that runs, with what it writes to read. */
export type Started = ChildProcessByStdio<null, Readable, Readable>;

// Arguments cmd.exe reads as they are: no space, quote or character it
// interprets.
const PLAIN = /^[\w\-.,:/\\=@+]+$/;

/**
 * An argument as cmd.exe passes it on, which runs a Windows batch file:
 * quoted unless it is plain, such as a path with a space. One with a quote,
 * a `%` or a line break, which cmd.exe would read itself, is refused.
 */
export function batchArgument(arg: string): string {
  if (PLAIN.test(arg)) {
    return arg;
  }
  if (/["%\r\n]/.test(arg)) {
    throw new Error(`A Windows batch file can't be given an argument with a quote, a % or a line break: ${arg}`);
  }
  return `"${arg}"`;
}

/** Whether a command is a Windows batch file, which Node.js runs only through a shell. */
export function isBatch(command: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
}

/**
 * Starts a command without a shell, but for a Windows batch file, such as
 * the `tessere.cmd` npm installs, which runs through one with its arguments
 * quoted, so that the shell interprets nothing in them.
 */
export function start(
  command: string,
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeout?: number },
): Started {
  const batch = isBatch(command);
  return spawn(batch ? `"${command}"` : command, batch ? args.map(batchArgument) : [...args], {
    cwd: options.cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    shell: batch,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Runs a command, as `start` starts it, and collects what it writes. */
export const run: Runner = (command, args, { cwd, timeout }) =>
  new Promise((resolve) => {
    let child: Started;
    try {
      child = start(command, args, { cwd, timeout });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      resolve({ code: null, stdout, stderr: stderr === '' ? error.message : stderr });
    });
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
