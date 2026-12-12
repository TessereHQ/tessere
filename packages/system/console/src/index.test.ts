import { jest } from '@jest/globals';
import chalk, { chalkStderr } from 'chalk';
import Console from '.';

// The tests compare plain text, whatever kind of terminal runs them.
chalk.level = 0;
chalkStderr.level = 0;

describe('console', () => {
  let mockInfo: jest.Spied<typeof console.info>;
  let mockDir: jest.Spied<typeof console.dir>;

  beforeEach(() => {
    mockInfo = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    mockDir = jest.spyOn(console, 'dir').mockImplementation(() => undefined);
  });

  afterEach(() => {
    mockInfo.mockRestore();
    mockDir.mockRestore();
  });

  describe('constructor', () => {
    it('should default to non-quiet mode', () => {
      const consoleInstance = new Console();
      consoleInstance.write('test');
      expect(mockInfo).toHaveBeenCalledWith('test');
    });

    it('should accept isQuiet parameter as true', () => {
      const consoleInstance = new Console(true);
      consoleInstance.write('test');
      expect(mockInfo).not.toHaveBeenCalled();
    });

    it('should accept isQuiet parameter as false', () => {
      const consoleInstance = new Console(false);
      consoleInstance.write('test');
      expect(mockInfo).toHaveBeenCalledWith('test');
    });
  });

  describe('write', () => {
    describe('when not in quiet mode', () => {
      let consoleInstance: Console;

      beforeEach(() => {
        consoleInstance = new Console(false);
      });

      it('should output a single string argument', () => {
        consoleInstance.write('hello');
        expect(mockInfo).toHaveBeenCalledWith('hello');
      });

      it('should output multiple string arguments', () => {
        consoleInstance.write('hello', 'world');
        expect(mockInfo).toHaveBeenCalledWith('hello', 'world');
      });

      it('should output numbers', () => {
        consoleInstance.write(42, 3.14);
        expect(mockInfo).toHaveBeenCalledWith(42, 3.14);
      });

      it('should output objects', () => {
        const obj = { key: 'value' };
        consoleInstance.write(obj);
        expect(mockInfo).toHaveBeenCalledWith(obj);
      });

      it('should output arrays', () => {
        const arr = [1, 2, 3];
        consoleInstance.write(arr);
        expect(mockInfo).toHaveBeenCalledWith(arr);
      });

      it('should output mixed types', () => {
        consoleInstance.write('message:', 123, { foo: 'bar' });
        expect(mockInfo).toHaveBeenCalledWith('message:', 123, { foo: 'bar' });
      });

      it('should output null and undefined', () => {
        consoleInstance.write(null, undefined);
        expect(mockInfo).toHaveBeenCalledWith(null, undefined);
      });

      it('should output booleans', () => {
        consoleInstance.write(true, false);
        expect(mockInfo).toHaveBeenCalledWith(true, false);
      });

      it('should handle no arguments', () => {
        consoleInstance.write();
        expect(mockInfo).toHaveBeenCalledWith();
      });

      it('should be called once per write call', () => {
        consoleInstance.write('first');
        consoleInstance.write('second');
        expect(mockInfo).toHaveBeenCalledTimes(2);
      });
    });

    describe('when in quiet mode', () => {
      let consoleInstance: Console;

      beforeEach(() => {
        consoleInstance = new Console(true);
      });

      it('should not output anything', () => {
        consoleInstance.write('hello');
        expect(mockInfo).not.toHaveBeenCalled();
      });

      it('should not output multiple arguments', () => {
        consoleInstance.write('hello', 'world', 123);
        expect(mockInfo).not.toHaveBeenCalled();
      });

      it('should not output objects', () => {
        consoleInstance.write({ key: 'value' });
        expect(mockInfo).not.toHaveBeenCalled();
      });
    });
  });

  describe('dump', () => {
    describe('when not in quiet mode', () => {
      let consoleInstance: Console;

      beforeEach(() => {
        consoleInstance = new Console(false);
      });

      it('should output an object with full depth and colors', () => {
        const obj = { key: 'value' };
        consoleInstance.dump(obj);
        expect(mockDir).toHaveBeenCalledWith(obj, {
          depth: null,
          colors: true,
        });
      });

      it('should output nested objects', () => {
        const nested = { a: { b: { c: { d: 'deep' } } } };
        consoleInstance.dump(nested);
        expect(mockDir).toHaveBeenCalledWith(nested, {
          depth: null,
          colors: true,
        });
      });

      it('should output arrays', () => {
        const arr = [1, [2, [3, [4]]]];
        consoleInstance.dump(arr);
        expect(mockDir).toHaveBeenCalledWith(arr, {
          depth: null,
          colors: true,
        });
      });

      it('should output primitives', () => {
        consoleInstance.dump('string');
        expect(mockDir).toHaveBeenCalledWith('string', {
          depth: null,
          colors: true,
        });
      });

      it('should output null', () => {
        consoleInstance.dump(null);
        expect(mockDir).toHaveBeenCalledWith(null, {
          depth: null,
          colors: true,
        });
      });

      it('should output undefined', () => {
        consoleInstance.dump(undefined);
        expect(mockDir).toHaveBeenCalledWith(undefined, {
          depth: null,
          colors: true,
        });
      });
    });

    describe('when in quiet mode', () => {
      let consoleInstance: Console;

      beforeEach(() => {
        consoleInstance = new Console(true);
      });

      it('should not output anything', () => {
        consoleInstance.dump({ key: 'value' });
        expect(mockDir).not.toHaveBeenCalled();
      });

      it('should not output nested objects', () => {
        consoleInstance.dump({ a: { b: { c: 'd' } } });
        expect(mockDir).not.toHaveBeenCalled();
      });
    });
  });

  describe('integration', () => {
    it('should allow mixing write and dump calls', () => {
      const consoleInstance = new Console(false);
      consoleInstance.write('Starting dump:');
      consoleInstance.dump({ data: 'test' });
      consoleInstance.write('Dump complete');

      expect(mockInfo).toHaveBeenCalledTimes(2);
      expect(mockDir).toHaveBeenCalledTimes(1);
    });

    it('should suppress all output in quiet mode', () => {
      const consoleInstance = new Console(true);
      consoleInstance.write('message');
      consoleInstance.dump({ data: 'test' });

      expect(mockInfo).not.toHaveBeenCalled();
      expect(mockDir).not.toHaveBeenCalled();
    });
  });
});

describe('output streams', () => {
  let info: jest.Spied<typeof console.info>;
  let error: jest.Spied<typeof console.error>;
  let stderr: jest.Spied<typeof process.stderr.write>;

  beforeEach(() => {
    info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    stderr = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function stderrText(): string {
    return stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
  }

  it('writes results to stdout only', () => {
    new Console().write('result');

    expect(info).toHaveBeenCalledWith('result');
    expect(error).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('writes logs to stderr, not at the error level', () => {
    new Console().writeLog('working', 1);

    expect(stderrText()).toBe('working 1\n');
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('adds no color of its own to logs on a color terminal', () => {
    const descriptors = ['isTTY', 'getColorDepth'].map(
      (name) => [name, Object.getOwnPropertyDescriptor(process.stderr, name)] as const,
    );
    Object.defineProperty(process.stderr, 'isTTY', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stderr, 'getColorDepth', {
      value: () => 8,
      configurable: true,
    });

    try {
      new Console(false, false).writeLog('working', 1, { a: true });

      expect(stderrText()).toBe('working 1 { a: true }\n');
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor === undefined) {
          Reflect.deleteProperty(process.stderr, name);
        } else {
          Object.defineProperty(process.stderr, name, descriptor);
        }
      }
    }
  });

  it('writes errors at the error level', () => {
    new Console().writeError('failed', { a: 1 });

    expect(error).toHaveBeenCalledWith('failed', { a: 1 });
    expect(info).not.toHaveBeenCalled();
  });

  it('replaces tags on stderr', () => {
    new Console().writeLog('<info>a</info>');
    new Console().writeError('<error>b</error>');

    expect(stderrText()).toBe('a\n');
    expect(error).toHaveBeenCalledWith('b');
  });

  it('removes tags on stderr when color is off', () => {
    new Console(false, false).writeError('<error>b</error>');

    expect(error).toHaveBeenCalledWith('b');
  });

  it('colors the standard tags on a stream that can show color', () => {
    chalk.level = 1;
    try {
      new Console().write('<highlight>a</highlight> <muted>b</muted> <command>c</command>');

      expect(info).toHaveBeenCalledWith(`${chalk.yellow('a')} ${chalk.gray('b')} ${chalk.green('c')}`);
    } finally {
      chalk.level = 0;
    }
  });

  describe('a custom color map', () => {
    const colors = { mark: (text: string) => `[${text}]` };
    const output = new Console(false, true, colors);

    afterEach(() => {
      chalk.level = 0;
      chalkStderr.level = 0;
    });

    it('applies on both streams when both can show color', () => {
      chalk.level = 1;
      chalkStderr.level = 1;

      output.write('<mark>a</mark>');
      output.writeError('<mark>b</mark>');
      output.writeLog('<mark>c</mark>');

      expect(info).toHaveBeenCalledWith('[a]');
      expect(error).toHaveBeenCalledWith('[b]');
      expect(stderrText()).toBe('[c]\n');
    });

    it('is left out of stderr when only stdout can show color', () => {
      chalk.level = 1;

      output.write('<mark>a</mark>');
      output.writeError('<mark>b</mark>');
      output.writeLog('<mark>c</mark>');

      expect(info).toHaveBeenCalledWith('[a]');
      expect(error).toHaveBeenCalledWith('b');
      expect(stderrText()).toBe('c\n');
    });

    it('is left out of stdout when only stderr can show color', () => {
      chalkStderr.level = 1;

      output.write('<mark>a</mark>');
      output.writeError('<mark>b</mark>');

      expect(info).toHaveBeenCalledWith('a');
      expect(error).toHaveBeenCalledWith('[b]');
    });

    it('is left out when color is turned off', () => {
      chalk.level = 1;
      chalkStderr.level = 1;
      const plain = new Console(false, false, colors);

      plain.write('<mark>a</mark>');

      expect(info).toHaveBeenCalledWith('a');
    });
  });

  it('writes only errors in quiet mode', () => {
    const quiet = new Console(true);

    quiet.write('a');
    quiet.writeLog('b');
    quiet.writeError('c');

    expect(info).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('c');
  });
});

describe('streams of its own', () => {
  // A stream that keeps what is written to it.
  function recorder(isTTY?: boolean): { write: (text: string) => void; isTTY?: boolean; text: () => string } {
    const chunks: string[] = [];
    return {
      write: (text: string) => {
        chunks.push(text);
      },
      ...(isTTY === undefined ? {} : { isTTY }),
      text: () => chunks.join(''),
    };
  }

  let mockInfo: jest.Spied<typeof console.info>;
  let mockError: jest.Spied<typeof console.error>;

  beforeEach(() => {
    mockInfo = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    mockError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    mockInfo.mockRestore();
    mockError.mockRestore();
  });

  it('writes results to its stdout, and the rest to its stderr, not to the process', () => {
    const stdout = recorder();
    const stderr = recorder();
    const output = new Console(false, true, undefined, { stdout, stderr });
    output.write('result', 42);
    output.writeLog('<highlight>log</highlight>');
    output.writeError('<error>failed</error>');
    expect(stdout.text()).toBe('result 42\n');
    expect(stderr.text()).toBe('log\nfailed\n');
    expect(mockInfo).not.toHaveBeenCalled();
    expect(mockError).not.toHaveBeenCalled();
  });

  it('writes objects as the native console does, without color', () => {
    const stdout = recorder(true);
    const output = new Console(false, true, undefined, { stdout, stderr: recorder() });
    output.write({ a: 1 }, [2]);
    output.dump({ deep: { deeper: { deepest: { value: 1 } } } });
    expect(stdout.text()).toBe('{ a: 1 } [ 2 ]\n{\n  deep: { deeper: { deepest: { value: 1 } } }\n}\n');
  });

  it('writes only errors in quiet mode', () => {
    const stdout = recorder();
    const stderr = recorder();
    const output = new Console(true, true, undefined, { stdout, stderr });
    output.write('result');
    output.writeLog('log');
    output.dump({ a: 1 });
    output.writeError('failed');
    expect(stdout.text()).toBe('');
    expect(stderr.text()).toBe('failed\n');
  });

  describe('color', () => {
    const levels = { stdout: chalk.level, stderr: chalkStderr.level };

    beforeEach(() => {
      chalk.level = 1;
      chalkStderr.level = 1;
    });

    afterEach(() => {
      chalk.level = levels.stdout;
      chalkStderr.level = levels.stderr;
    });

    it('colors tags on a stream that is a terminal, and removes them on one that is not', () => {
      const stdout = recorder(true);
      const stderr = recorder(false);
      const output = new Console(false, true, undefined, { stdout, stderr });
      output.write('<command>run</command>');
      output.writeError('<error>failed</error>');
      expect(stdout.text()).toBe(`${chalk.green('run')}\n`);
      expect(stdout.text()).not.toBe('run\n');
      expect(stderr.text()).toBe('failed\n');
    });

    it('removes tags on a terminal when color is turned off', () => {
      const stdout = recorder(true);
      const output = new Console(false, false, undefined, { stdout, stderr: recorder(true) });
      output.write('<command>run</command>');
      expect(stdout.text()).toBe('run\n');
    });

    it('shows no color on a terminal when the process shows none', () => {
      chalk.level = 0;
      const stdout = recorder(true);
      const output = new Console(false, true, undefined, { stdout, stderr: recorder(true) });
      output.write('<command>run</command>');
      expect(stdout.text()).toBe('run\n');
    });
  });
});
