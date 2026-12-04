import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { describe, expect, it } from '@jest/globals';
import { launch, LaunchOutput, stopAfter } from './Launcher';

// Launching as the extension launches tessere debug, with a command of the
// test's own in its place: Node.js, running a script that listens as a debug
// session does, or doesn't.

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

// A stand-in for tessere debug: it says that it waits, and listens on the
// port it is given after a while, until SIGINT.
const SESSION = `
const port = Number(process.argv[1]);
process.stderr.write('Waiting for a debugger on 127.0.0.1:' + port + '\\n');
const server = require('node:net').createServer((socket) => socket.end());
setTimeout(() => server.listen(port, '127.0.0.1'), 200);
process.on('SIGINT', () => {
  process.stdout.write('Received SIGINT, stopping\\n');
  server.close(() => process.exit(0));
});
`;

describe('launching a script', () => {
  it('goes on once the session listens, with what the command writes, and stops the command', async () => {
    const port = await freePort();
    const written: string[] = [];
    const launched = launch(process.execPath, ['-e', SESSION, String(port)], {
      cwd: tmpdir(),
      env: { ...(process.env as Record<string, string>) },
      host: '127.0.0.1',
      port,
      output: (text) => written.push(text),
    });
    await launched.listening;
    expect(written.join('')).toContain(`Waiting for a debugger on 127.0.0.1:${String(port)}`);
    launched.stop();
    expect(await launched.ended).toBe(0);
    expect(written.join('')).toContain('Received SIGINT, stopping');
    // Once it has ended, there is nothing to stop.
    launched.stop();
  });

  it('fails with what the command wrote when it ends before it listens', async () => {
    const launched = launch(
      process.execPath,
      ['-e', "process.stderr.write('The distribution can\\'t debug scripts'); process.exit(1)"],
      { cwd: tmpdir(), env: {}, host: '127.0.0.1', port: await freePort(), output: () => undefined },
    );
    await expect(launched.listening).rejects.toThrow(
      "tessere debug ended before its debug session listened, with exit code 1: The distribution can't debug scripts",
    );
    expect(await launched.ended).toBe(1);
  });

  it('fails when the command cannot run, or does not listen in time', async () => {
    const missing = launch('/no/such/tessere', ['debug'], {
      cwd: tmpdir(),
      env: {},
      host: '127.0.0.1',
      port: await freePort(),
      output: () => undefined,
    });
    await expect(missing.listening).rejects.toThrow('tessere debug ended before its debug session listened: spawn');

    const silent = launch(process.execPath, ['-e', 'setTimeout(() => undefined, 60000)'], {
      cwd: tmpdir(),
      env: {},
      host: '127.0.0.1',
      port: await freePort(),
      output: () => undefined,
      timeout: 300,
    });
    await expect(silent.listening).rejects.toThrow(/tessere debug didn't listen on 127\.0\.0\.1:\d+ within 0 seconds/);
    silent.stop();
    expect(await silent.ended).toBeNull();
  });

  it('fails at once when the command cannot be started, such as with an argument it cannot pass', async () => {
    const launched = launch(process.execPath, ['nul\0l'], {
      cwd: tmpdir(),
      env: {},
      host: '127.0.0.1',
      port: await freePort(),
      output: () => undefined,
    });
    await expect(launched.listening).rejects.toThrow('without null bytes');
    expect(await launched.ended).toBeNull();
    launched.stop();
  });

  it('stops the command once its debugging has ended, unless it ends by itself in time', async () => {
    const port = await freePort();
    const launched = launch(process.execPath, ['-e', SESSION, String(port)], {
      cwd: tmpdir(),
      env: { ...(process.env as Record<string, string>) },
      host: '127.0.0.1',
      port,
      output: () => undefined,
    });
    await launched.listening;
    await stopAfter(launched, 50);
    expect(await launched.ended).toBe(0);

    // One that ends by itself isn't waited for any longer.
    const quick = launch(process.execPath, ['-e', 'process.exit(3)'], {
      cwd: tmpdir(),
      env: {},
      host: '127.0.0.1',
      port: await freePort(),
      output: () => undefined,
    });
    await expect(quick.listening).rejects.toThrow('with exit code 3');
    await stopAfter(quick, 60_000);
    expect(await quick.ended).toBe(3);
  });
});

// A stand-in for tessere debug in a container whose port Docker publishes:
// the port accepts connections at once, and closes them, as Docker does
// while nothing listens behind it, until the session listens a while later.
const PUBLISHED = `
const port = Number(process.argv[1]);
let listening = false;
const held = [];
const server = require('node:net').createServer((socket) => {
  if (!listening) {
    socket.destroy();
    return;
  }
  socket.on('error', () => undefined);
  held.push(socket);
});
server.listen(port, '127.0.0.1', () => process.stdout.write('Published\\n'));
setTimeout(() => {
  listening = true;
  process.stdout.write('Listening\\n');
}, 400);
process.on('SIGINT', () => {
  for (const socket of held) socket.destroy();
  server.close(() => process.exit(0));
});
`;

describe('launching on a published port', () => {
  it('goes on once a connection stays open, rather than once the port accepts one', async () => {
    const port = await freePort();
    const written: string[] = [];
    const launched = launch(process.execPath, ['-e', PUBLISHED, String(port)], {
      cwd: tmpdir(),
      env: { ...(process.env as Record<string, string>) },
      host: '127.0.0.1',
      port,
      settle: 100,
      output: (text) => written.push(text),
    });
    await launched.listening;
    expect(written.join('')).toContain('Listening');
    launched.stop();
    expect(await launched.ended).toBe(0);
  });

  it('names the command it runs, such as tessere test', async () => {
    const launched = launch(process.execPath, ['-e', 'process.exit(2)'], {
      cwd: tmpdir(),
      env: {},
      host: '127.0.0.1',
      port: await freePort(),
      title: 'tessere test',
      output: () => undefined,
    });
    await expect(launched.listening).rejects.toThrow(
      'tessere test ended before its debug session listened, with exit code 2',
    );
    const shown: string[] = [];
    const output = new LaunchOutput(
      (text) => shown.push(text),
      () => undefined,
      'tessere test',
    );
    output.open();
    output.end(0);
    expect(shown.at(-1)).toBe('\r\ntessere test ended with exit code 0\r\n');
  });
});

describe("a launch's terminal", () => {
  it('shows what the command writes once it opens, with the line ends of a terminal, and how it ended', () => {
    const shown: string[] = [];
    let stopped = 0;
    const output = new LaunchOutput(
      (text) => {
        shown.push(text);
      },
      () => {
        stopped += 1;
      },
    );
    output.write('Waiting for a debugger\n');
    expect(shown).toEqual([]);
    output.open();
    output.write('Line one\nLine two\r\n');
    expect(shown).toEqual(['Waiting for a debugger\r\n', 'Line one\r\nLine two\r\n']);
    // Ctrl+C stops the command, and nothing else typed does.
    output.input('q');
    expect(stopped).toBe(0);
    output.input('\x03');
    expect(stopped).toBe(1);
    expect(output.ended).toBe(false);
    output.end(0);
    expect(output.ended).toBe(true);
    expect(shown.at(-1)).toBe('\r\ntessere debug ended with exit code 0\r\n');
    output.end(null);
    expect(shown.at(-1)).toBe('\r\ntessere debug was stopped\r\n');
  });
});
