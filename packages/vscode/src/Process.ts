import { spawn } from 'node:child_process';
import type { Runner } from './Exporter';

/**
 * Runs a command and collects what it writes, without a shell, but for a
 * Windows batch file, such as the `tessere.cmd` npm installs, which Node.js
 * runs only through one. The arguments the extension passes are its own, so
 * a shell gets nothing to interpret.
 */
export const run: Runner = (command, args, { cwd, timeout }) =>
  new Promise((resolve) => {
    const batch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
    const child = spawn(batch ? `"${command}"` : command, args, {
      cwd,
      timeout,
      shell: batch,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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
