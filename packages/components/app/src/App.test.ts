import { describe, expect, it } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IEventEmitter,
  ILogger,
  IResolver,
  IWorkflow,
  ListenerContext,
  LogInput,
  Session,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { isInjectable, RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import { App } from './App';
import type { AppAttributes } from './App';
import { AgentCall, Command, WorkflowCall } from './Command';
import type { CommandOptions } from './Command';
import { Output } from './Output';
import { Argument, Option } from './Parameter';

// The streams the app writes to are the test's own, which aren't terminals,
// so what is written has no color.

// A system log that keeps what it is given.
class Logs implements ILogger {
  readonly entries: { level: string; message: string; details: unknown }[] = [];
  private log(level: string, message: string, details?: unknown): void {
    this.entries.push({ level, message, details });
  }
  trace = (message: string, details?: LogInput) => {
    this.log('trace', message, details);
  };
  debug = (message: string, details?: LogInput) => {
    this.log('debug', message, details);
  };
  info = (message: string, details?: LogInput) => {
    this.log('info', message, details);
  };
  warn = (message: string, details?: LogInput) => {
    this.log('warn', message, details);
  };
  error = (message: string, details?: LogInput) => {
    this.log('error', message, details);
  };
  fatal = (message: string, details?: LogInput) => {
    this.log('fatal', message, details);
  };
}

class Events implements IEventEmitter {
  readonly emitted: { name: string; data: Record<string, unknown> }[] = [];
  // The span current as each event was emitted, which the runtime's records
  // carry (TOTEL-014), while a test gives `current`.
  readonly spans: [string, string | undefined][] = [];
  current: (() => string | undefined) | undefined;
  emit(name: string, data?: LogInput): void {
    this.emitted.push({ name, data: data as Record<string, unknown> });
    if (this.current !== undefined) {
      this.spans.push([name, this.current()]);
    }
  }

  names(): string[] {
    return this.emitted.map(({ name }) => name);
  }

  data(name: string): Record<string, unknown>[] {
    return this.emitted.filter((event) => event.name === name).map(({ data }) => data);
  }
}

// One execution the app started: its values, and those it set.
type Run = { values: ExecutionValues; set: Record<string, unknown> };

// Executions as the runtime starts them: with the command, and the session
// the mapping gives, whose values include those set since. `fail` makes
// setting a value throw, as a fault would.
function contextOf(resolve: WorkflowResolver, fail = false): ListenerContext & { runs: Run[] } {
  const runs: Run[] = [];
  const execute: ExecutionStarter = async (input, fn) => {
    const id = `s${runs.length + 1}`;
    const base: ExecutionValues = { config: { region: 'eu' }, ...input.values, session: { id } };
    let session: Record<string, unknown> = { id };
    let sessionError: string | undefined;
    try {
      session = { id, ...((await input.session?.resolve(base)) as object | undefined) };
    } catch (error) {
      sessionError = (error as Error).message;
    }
    const run: Run = { values: { ...base, session }, set: {} };
    runs.push(run);
    return fn({
      session: session as Session,
      ...(sessionError === undefined ? {} : { sessionError }),
      values: () => ({ ...run.values, ...run.set }),
      set: (name, value) => {
        if (fail) {
          throw new Error('The store is gone');
        }
        run.set[name] = value;
      },
    });
  };
  return { config: { region: 'eu' }, execute, workflowResolver: resolve, runs };
}

// A workflow resolver that keeps each call, and answers with `answer`.
function resolverOf(
  answer: (id: string, params: WorkflowRequest) => Promise<unknown> = () => Promise.resolve({ cost: 9.85 }),
) {
  const calls: [string, WorkflowRequest][] = [];
  const resolve: WorkflowResolver = (id, params) => {
    calls.push([id, params]);
    return answer(id, params);
  };
  return { calls, resolve };
}

// An expression, as a function of the execution's values.
function expr(fn: (context: Record<string, unknown>) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(fn(context)) };
}

// A stream that keeps what is written to it.
function recorder(): { write: (text: string) => void; text: () => string } {
  const chunks: string[] = [];
  return {
    write: (text: string) => {
      chunks.push(text);
    },
    text: () => chunks.join(''),
  };
}

type Value = Record<string, Record<string, unknown>>;

const quoteOptions = (outputs: readonly Output[] = []): CommandOptions => ({
  description: 'What shipping a parcel costs',
  arguments: [new Argument('country', { description: 'Where the parcel goes', type: 'enum', values: ['NL', 'DE'] })],
  options: [new Option('weight', { description: 'Kilograms', directives: ['-w', '--weight'], default: '1' })],
  workflow: new WorkflowCall(
    'quote-shipping',
    expr((context) => {
      const { arguments: args, options } = context.command as Value;
      return { country: args?.country, weight: Number(options?.weight) };
    }),
  ),
  outputs,
});

const attributes: AppAttributes = { name: 'Tea shop support', command: 'teashop', version: '1.0.0' };

type Built = {
  app: App;
  logs: Logs;
  events: Events;
  debug: RecordingDebugger;
  telemetry: RecordingTelemetry;
};

function appOf(
  commands: readonly Command[],
  {
    options = [],
    outputs = [],
    telemetry = new RecordingTelemetry(),
  }: { options?: readonly Option[]; outputs?: readonly Output[]; telemetry?: RecordingTelemetry } = {},
): Built {
  const logs = new Logs();
  const events = new Events();
  const debug = new RecordingDebugger();
  const app = new App(
    attributes,
    { getValues: () => ({ region: 'eu' }) },
    logs,
    events,
    telemetry.handle('App'),
    debug.handle('App'),
  );
  app.setOptions(options);
  app.setOutputs(outputs);
  app.setCommands(commands);
  return { app, logs, events, debug, telemetry };
}

// Runs a command line, and gives the exit code and what was written.
async function run(
  app: App,
  args: readonly string[],
  context: ListenerContext = contextOf(resolverOf().resolve),
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = recorder();
  const stderr = recorder();
  const code = await app.run(context, { args, stdout, stderr });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

const json = new Option('json', {
  description: 'Print the result as JSON',
  type: 'switch',
  directives: ['-j', '--json'],
});

describe('App', () => {
  it('is the root of a script, with its name, config and definitions (CORE-038)', () => {
    const { app } = appOf([new Command('quote', quoteOptions())]);
    const workflow = { getId: () => 'quote-shipping' } as IWorkflow;
    const agent = { getId: () => 'assistant' } as IWorkflow;
    app.setWorkflows([workflow]);
    app.setAgents([agent]);
    expect(app.getName()).toBe('Tea shop support');
    expect(app.getCommand()).toBe('teashop');
    expect(app.getVersion()).toBe('1.0.0');
    expect(app.getConfig()).toEqual({ region: 'eu' });
    expect(app.getWorkflow('quote-shipping')).toBe(workflow);
    expect(app.getWorkflow('assistant')).toBe(agent);
    expect(() => app.getWorkflow('nope')).toThrow("The app has no workflow or agent 'nope'");
    const bare = new App(attributes, undefined, new Logs(), new Events());
    expect(bare.getConfig()).toEqual({});
    expect(bare.getConnectors()).toEqual([]);
    expect(bare.getAuthors()).toEqual([]);
  });

  it('makes the CLI definition its lines are read with, with the built-in options first (APP-002)', () => {
    const { app } = appOf([new Command('quote', quoteOptions())], { options: [json] });
    const { program } = app;
    expect(program).toMatchObject({ title: 'Tea shop support', version: '1.0.0', name: 'teashop' });
    expect(program.options.map(({ name, directives }) => [name, directives])).toEqual([
      ['quiet', ['-q', '--quiet']],
      ['nocolor', ['-c', '--nocolor']],
      ['version', ['-v', '--version']],
      ['help', ['-h', '--help']],
      ['json', ['-j', '--json']],
    ]);
    expect(program.commands).toEqual([
      {
        name: 'quote',
        description: 'What shipping a parcel costs',
        arguments: [
          {
            name: 'country',
            description: 'Where the parcel goes',
            type: 'enum',
            directives: ['--country'],
            example: '--country <country>',
            values: ['NL', 'DE'],
          },
        ],
        options: [
          {
            name: 'weight',
            description: 'Kilograms',
            type: 'value',
            directives: ['-w', '--weight'],
            example: '-w <weight>',
            default: '1',
          },
        ],
      },
    ]);
    expect(json.definition).toMatchObject({ example: '-j', default: false });
  });

  it('runs the command a line names, with what the line gives as command, and writes its output (APP-003)', async () => {
    const text = new Output({
      stdout: expr(
        (context) =>
          `Shipping ${String((context.command as Value).options?.weight)} kg: €${Number((context.workflow as Record<string, unknown>).cost)}`,
      ),
    });
    const { app, events } = appOf([new Command('quote', quoteOptions([text]))], { options: [json] });
    const resolver = resolverOf();
    const context = contextOf(resolver.resolve);
    const result = await run(app, ['quote', '--country', 'NL', '-w', '2.5'], context);
    expect(result).toEqual({ code: 0, stdout: 'Shipping 2.5 kg: €9.85\n', stderr: '' });
    expect(resolver.calls).toEqual([['quote-shipping', { country: 'NL', weight: 2.5 }]]);
    // The app's options, with their defaults, beside the command's; not the built-in ones.
    expect(context.runs[0]?.values.command).toEqual({
      name: 'quote',
      arguments: { country: 'NL' },
      options: { json: false, weight: '2.5' },
    });
    expect(context.runs[0]?.set.workflow).toEqual({ cost: 9.85 });
    expect(events.names()).toEqual(['command.started', 'command.completed']);
    expect(events.data('command.completed')[0]).toMatchObject({
      command: 'quote',
      workflow: 'quote-shipping',
      exitCode: 0,
    });
    expect(events.data('command.completed')[0]).not.toHaveProperty('output');
  });

  it('writes the first output whose condition holds: text as it is, anything else as JSON (APP-010, APP-011)', async () => {
    const outputs = [
      new Output({
        id: 'json',
        condition: expr((context) => (context.command as Value).options?.json),
        stdout: expr((context) => context.workflow),
      }),
      new Output({ id: 'text', stdout: expr(() => 'Done\n'), stderr: expr(() => 'A note'), exitCode: 4 }),
    ];
    const { app, events } = appOf([new Command('quote', quoteOptions(outputs))], { options: [json] });
    expect(await run(app, ['quote', '--country', 'NL', '--json'])).toEqual({
      code: 0,
      stdout: '{\n  "cost": 9.85\n}\n',
      stderr: '',
    });
    expect(await run(app, ['quote', '--country', 'NL'])).toEqual({ code: 4, stdout: 'Done\n', stderr: 'A note\n' });
    expect(events.data('command.completed').map(({ output, exitCode }) => [output, exitCode])).toEqual([
      ['json', 0],
      ['text', 4],
    ]);
  });

  it('writes nothing for null, nothing to stdout with --quiet, and nothing when no output holds', async () => {
    const outputs = [
      new Output({
        condition: expr((context) => (context.command as Value).arguments?.country === 'NL'),
        stdout: expr(() => null),
        stderr: expr(() => '<error>Careful</error>'),
      }),
      new Output({ condition: expr(() => false), stdout: expr(() => 'never') }),
    ];
    const { app } = appOf([new Command('quote', quoteOptions(outputs))]);
    expect(await run(app, ['quote', '--country', 'NL', '--quiet'])).toEqual({
      code: 0,
      stdout: '',
      stderr: 'Careful\n',
    });
    expect(await run(app, ['quote', '--country', 'DE'])).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it("answers --help, --version and a line it can't read with the CLI, and runs nothing (APP-013)", async () => {
    const { app, events } = appOf([new Command('quote', quoteOptions())], { options: [json] });
    const resolver = resolverOf();
    const context = contextOf(resolver.resolve);
    const help = await run(app, [], context);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Tea shop support version 1.0.0');
    expect(help.stdout).toContain('Usage:\n  teashop <command> [arguments] [options]');
    expect(help.stdout).toContain('Show the name and version of the app');
    expect(await run(app, ['-v'], context)).toEqual({ code: 0, stdout: 'Tea shop support 1.0.0\n', stderr: '' });
    const unknown = await run(app, ['qoute'], context);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Unknown command: 'qoute'");
    const wrong = await run(app, ['quote', '--country', 'UK'], context);
    expect(wrong.code).toBe(1);
    expect(wrong.stdout).toBe('');
    expect(wrong.stderr).toContain('Missing or invalid arguments for command: quote');
    expect(wrong.stderr).toContain('Possible values: NL, DE');
    expect(resolver.calls).toEqual([]);
    expect(context.runs).toEqual([]);
    expect(events.emitted).toEqual([
      { name: 'command.rejected', data: {} },
      { name: 'command.rejected', data: { command: 'quote' } },
    ]);
  });

  it("answers --help after a command with the command's help, and runs and rejects nothing (APP-013)", async () => {
    const { app, events } = appOf([new Command('quote', quoteOptions())], { options: [json] });
    const context = contextOf(resolverOf().resolve);
    const { code, stdout, stderr } = await run(app, ['quote', '--help'], context);
    expect(code).toBe(0);
    expect(stdout).toContain('What shipping a parcel costs');
    expect(stdout).toContain('Usage:\n  teashop quote [arguments] [options]');
    expect(stdout).toContain('--weight');
    expect(stderr).toBe('');
    expect(context.runs).toEqual([]);
    expect(events.emitted).toEqual([]);
  });

  it('keeps the session its mapping gives, and says when the mapping fails (EXC-004)', async () => {
    const mapped = new Command('quote', {
      ...quoteOptions(),
      session: expr((context) => ({ country: (context.command as Value).arguments?.country })),
    });
    const failing = new Command('ask', {
      description: 'Asks',
      session: expr(() => {
        throw new Error('No country');
      }),
      agent: new AgentCall('assistant', undefined),
    });
    const { app, events } = appOf([mapped, failing]);
    const context = contextOf(resolverOf().resolve);
    await run(app, ['quote', '--country', 'DE'], context);
    expect(context.runs[0]?.values.session).toEqual({ id: 's1', country: 'DE' });
    await run(app, ['ask'], context);
    expect(events.names().slice(2)).toEqual(['session.unmapped', 'command.started', 'command.completed']);
    expect(events.data('session.unmapped')).toEqual([{ command: 'ask', error: 'No country' }]);
    // An agent's result is kept as agent.
    expect(context.runs[1]?.set).toEqual({ agent: { cost: 9.85 } });
  });

  describe('a command that fails', () => {
    it('writes the default output when its parameters cannot be mapped, the error going to the log (APP-012)', async () => {
      const command = new Command('quote', {
        ...quoteOptions(),
        workflow: new WorkflowCall(
          'quote-shipping',
          expr(() => {
            throw new Error('weight is not defined');
          }),
        ),
      });
      const { app, events } = appOf([command]);
      expect(await run(app, ['quote', '--country', 'NL'])).toEqual({
        code: 1,
        stdout: '',
        stderr: 'teashop quote: The command failed\n',
      });
      expect(events.data('command.failed')).toEqual([
        {
          command: 'quote',
          workflow: 'quote-shipping',
          reason: 'mapping',
          error: 'weight is not defined',
          exitCode: 1,
        },
      ]);
    });

    it('lists the problems of parameters that the workflow rejects, which came from the line', async () => {
      const problems = [{ path: 'weight', message: 'weight must be at most 30' }];
      const resolver = resolverOf(() => Promise.reject(new WorkflowParamsError('quote-shipping', problems)));
      const { app, events } = appOf([new Command('quote', quoteOptions())]);
      const result = await run(app, ['quote', '--country', 'NL', '-w', '40'], contextOf(resolver.resolve));
      expect(result.code).toBe(1);
      expect(result.stderr).toBe(
        "teashop quote: The parameters of workflow 'quote-shipping' are not valid: weight must be at most 30\n",
      );
      expect(events.data('command.failed')).toEqual([
        { command: 'quote', workflow: 'quote-shipping', reason: 'parameters', problems, exitCode: 1 },
      ]);
    });

    it("gives the workflow's error, and the agent's, whose own events report it", async () => {
      const resolver = resolverOf(() => Promise.reject(new Error('The carrier is down')));
      const ask = new Command('ask', { description: 'Asks', agent: new AgentCall('assistant', undefined) });
      const { app, events } = appOf([new Command('quote', quoteOptions()), ask]);
      const context = contextOf(resolver.resolve);
      expect(await run(app, ['quote', '--country', 'NL'], context)).toEqual({
        code: 1,
        stdout: '',
        stderr: 'teashop quote: The carrier is down\n',
      });
      expect((await run(app, ['ask'], context)).stderr).toBe('teashop ask: The carrier is down\n');
      expect(events.data('command.failed').map(({ reason }) => reason)).toEqual(['workflow', 'agent']);
      expect(events.data('command.failed')[0]).toHaveProperty('duration');
    });

    it("writes the command's Output(failed), or else the app's, which read error", async () => {
      const resolver = resolverOf(() => Promise.reject(Object.assign(new Error('Too heavy'), { code: 'HEAVY' })));
      const own = new Output({
        id: 'failed',
        stderr: expr((context) => `Sorry: ${(context.error as { message: string }).message}`),
        exitCode: 3,
      });
      const shared = new Output({
        id: 'failed',
        condition: expr((context) => (context.error as { code?: unknown }).code === 'HEAVY'),
        stdout: expr((context) => context.error),
      });
      const ask = new Command('ask', { description: 'Asks', agent: new AgentCall('assistant', undefined) });
      const { app } = appOf([new Command('quote', quoteOptions([own])), ask], { outputs: [shared] });
      const context = contextOf(resolver.resolve);
      expect(await run(app, ['quote', '--country', 'NL'], context)).toEqual({
        code: 3,
        stdout: '',
        stderr: 'Sorry: Too heavy\n',
      });
      expect(await run(app, ['ask'], context)).toEqual({
        code: 1,
        stdout: '{\n  "message": "Too heavy",\n  "code": "HEAVY"\n}\n',
        stderr: '',
      });
    });

    it('writes the default output when the one that replaces it fails, and says so in the system log', async () => {
      const resolver = resolverOf(() => Promise.reject(new Error('Down')));
      const broken = new Output({
        id: 'failed',
        stderr: expr(() => {
          throw new Error('error.mesage is not defined');
        }),
      });
      const { app, logs } = appOf([new Command('quote', quoteOptions())], { outputs: [broken] });
      expect(await run(app, ['quote', '--country', 'NL'], contextOf(resolver.resolve))).toEqual({
        code: 1,
        stdout: '',
        stderr: 'teashop quote: Down\n',
      });
      expect(logs.entries).toEqual([
        {
          level: 'warn',
          message: 'The output of a command that failed could not be written',
          details: { command: 'quote', error: 'error.mesage is not defined' },
        },
      ]);
    });

    it("fails with the reason output when an output's expressions fail, or what it gives can't be written", async () => {
      const throwing = new Output({
        stdout: expr(() => {
          throw new Error('workflow.price is not defined');
        }),
      });
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const cyclic = new Output({ stdout: expr(() => circular) });
      const { app, events } = appOf([
        new Command('quote', quoteOptions([throwing])),
        new Command('cycle', { ...quoteOptions([cyclic]), description: 'Cycles' }),
      ]);
      expect(await run(app, ['quote', '--country', 'NL'])).toEqual({
        code: 1,
        stdout: '',
        stderr: 'teashop quote: The command failed\n',
      });
      expect((await run(app, ['cycle', '--country', 'NL'])).code).toBe(1);
      expect(events.data('command.failed').map(({ reason, error }) => [reason, error])).toEqual([
        ['output', 'workflow.price is not defined'],
        ['output', expect.stringContaining('circular')],
      ]);
    });

    it("writes the default output, and the error to the system log, for what the script didn't cause", async () => {
      const { app, events, logs } = appOf([new Command('quote', quoteOptions())]);
      const context = contextOf(resolverOf().resolve, true);
      expect(await run(app, ['quote', '--country', 'NL'], context)).toEqual({
        code: 1,
        stdout: '',
        stderr: 'teashop quote: The command failed\n',
      });
      expect(events.data('command.failed')).toEqual([{ command: 'quote', reason: 'internal', exitCode: 1 }]);
      expect(logs.entries.map(({ level, message }) => [level, message])).toContainEqual([
        'error',
        'A command failed unexpectedly',
      ]);
    });
  });

  describe('refuses when it is built', () => {
    const command = (name: string, options: Partial<CommandOptions> = {}) =>
      new Command(name, { ...quoteOptions(), ...options });

    it.each([
      [
        'two commands of the same name',
        () => appOf([command('quote'), command('Quote')]),
        /two commands named 'Quote'/,
      ],
      [
        'an option of the app named as a built-in one',
        () => appOf([command('quote')], { options: [new Option('quiet', { type: 'switch', directives: ['--shh'] })] }),
        /Two of the arguments and options of the app are named 'quiet'/,
      ],
      [
        "an option of the app with a built-in one's directive",
        () => appOf([command('quote')], { options: [new Option('quick', { type: 'switch', directives: ['-q'] })] }),
        /The option 'quiet' and the option 'quick' of the app both have the directive '-q'/,
      ],
      [
        "a command's option that meets one of the app's",
        () =>
          appOf([command('quote', { options: [new Option('jumbo', { directives: ['-j'] })] })], { options: [json] }),
        /The option 'json' and the option 'jumbo' of the command 'quote' both have the directive '-j'/,
      ],
      [
        "a command's option named as the app's",
        () =>
          appOf([command('quote', { options: [new Option('json', { directives: ['--as-json'] })] })], {
            options: [json],
          }),
        /are named 'json'/,
      ],
      [
        'an argument and an option of the same name',
        () => appOf([command('quote', { options: [new Option('country', { directives: ['--land'] })] })]),
        /Two of the arguments and options of the command 'quote' are named 'country'/,
      ],
      [
        'a directive given twice',
        () => appOf([command('quote', { options: [new Option('weight', { directives: ['-w', '-w'] })] })]),
        /The option 'weight' of the command 'quote' gives the directive '-w' twice/,
      ],
    ])('%s', (_, build, message) => {
      expect(build).toThrow(message);
    });

    it.each<[string, () => unknown, string]>([
      [
        'an enum without values',
        () => new Argument('country', { type: 'enum' }),
        "The argument 'country' is an enum, and needs values",
      ],
      [
        'values on another type',
        () => new Option('weight', { values: ['1'] }),
        "The option 'weight' is a value, which takes no values: only an enum does",
      ],
      [
        "a switch's default that isn't a boolean",
        () => new Option('json', { type: 'switch', default: 'yes' }),
        "The option 'json' is a switch, whose default is true or false",
      ],
      [
        "a value's default that isn't text",
        () => new Option('weight', { default: true }),
        "The option 'weight' is a value, whose default is text",
      ],
      [
        "an enum's default that isn't one of its values",
        () => new Option('country', { type: 'enum', values: ['NL'], default: 'DE' }),
        "The default of the option 'country' is not one of its values",
      ],
      ['an exit code out of range', () => new Output({ exitCode: 126 }), 'an integer from 0 to 125, not 126'],
      [
        'a command without a call',
        () => new Command('quote', { description: 'Quotes' }),
        "The command 'quote' runs exactly one workflow or agent",
      ],
      [
        'a command with two calls',
        () =>
          new Command('quote', {
            workflow: new WorkflowCall('a', undefined),
            agent: new AgentCall('b', undefined),
          }),
        "The command 'quote' runs exactly one workflow or agent",
      ],
    ])('%s', (_, build, message) => {
      expect(build).toThrow(message);
    });
  });

  describe('debugging (APP-016)', () => {
    const source = (line: number) => ({ file: 'teashop.tess', line, column: 3, importChain: [] });

    it('runs a command in a frame of its own, with points at the command, its call and its output', async () => {
      const command = new Command('quote', {
        ...quoteOptions([new Output({ id: 'text', stdout: expr(() => 'Done'), source: source(20) })]),
        workflow: new WorkflowCall(
          'quote-shipping',
          expr(() => ({ country: 'NL' })),
          source(12),
        ),
        source: source(10),
      });
      const { app, debug } = appOf([command]);
      await run(app, ['quote', '--country', 'NL']);
      expect(debug.frames.map(({ name, threadName, source: at }) => [name, threadName, at?.line])).toEqual([
        ['Command(quote)', 'teashop quote', 10],
      ]);
      expect(debug.points.map(({ name, source: at }) => [name, at?.line])).toEqual([
        ['event', 10],
        ['call', 12],
        ['reply', 20],
      ]);
      expect(debug.points[0]?.values).toEqual({
        command: { name: 'quote', arguments: { country: 'NL' }, options: { weight: '1' } },
      });
      expect(debug.points[1]?.values).toMatchObject({ params: { country: 'NL' } });
      expect(debug.points[2]?.values).toEqual({
        workflow: { cost: 9.85 },
        stdout: 'Done',
        stderr: undefined,
        exitCode: 0,
      });
    });

    it('reports a failure at the call, and the default output at the command', async () => {
      const command = new Command('quote', {
        ...quoteOptions(),
        workflow: new WorkflowCall(
          'quote-shipping',
          expr(() => {
            throw new Error('Nope');
          }),
          source(12),
        ),
        source: source(10),
      });
      const { app, debug } = appOf([command]);
      await run(app, ['quote', '--country', 'NL']);
      expect(debug.points.map(({ name, source: at }) => [name, at?.line])).toEqual([
        ['event', 10],
        ['failure', 12],
        ['reply', 10],
      ]);
      expect(debug.points[2]?.values).toMatchObject({ stderr: 'teashop quote: The command failed', exitCode: 1 });
    });

    it('reports nothing outside debug mode, and for a line that runs no command', async () => {
      const { app, debug } = appOf([new Command('quote', quoteOptions())]);
      await run(app, ['--help']);
      expect(debug.frames).toEqual([]);
    });
  });

  describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
    // Where the blocks are written, counted from 0.
    const at = (line: number) => ({ file: 'teashop.tess', line, column: 3, importChain: [] });
    // The spans, as [name, the name of its parent, tessere.condition].
    const tree = (telemetry: RecordingTelemetry) =>
      telemetry.spans.map(({ name, parentSpanId, attributes: given }) => [
        name,
        telemetry.spans.find(({ spanId }) => spanId === parentSpanId)?.name,
        given['tessere.condition'],
      ]);

    it('traces each command in a trace of its own, named as the script writes it, and records how long it took', async () => {
      const telemetry = new RecordingTelemetry();
      const inside: (string | undefined)[] = [];
      const resolver = resolverOf(() => {
        inside.push(telemetry.current()?.spanId);
        return Promise.resolve({ cost: 9.85 });
      });
      const command = new Command('quote', { ...quoteOptions(), source: at(10) });
      const { app } = appOf([command], { telemetry });
      // A run inside another span still starts a trace of its own.
      await telemetry
        .handle('Test')
        .span('outer', {}, () => run(app, ['quote', '--country', 'NL'], contextOf(resolver.resolve)));

      const [span] = telemetry.named('Command(quote)');
      expect(span).toEqual(
        expect.objectContaining({
          kind: 'internal',
          parentSpanId: undefined,
          attributes: {
            'tessere.component.type': 'App',
            'tessere.block.type': 'Command',
            'tessere.block.id': 'quote',
            'code.file.path': 'teashop.tess',
            'code.line.number': 11,
            'tessere.command.id': 'quote',
            'tessere.session.id': 's1',
            'tessere.outcome': 'completed',
            'tessere.exit_code': 0,
          },
          failure: undefined,
        }),
      );
      // The run of what the command calls, whose span the workflow names, is its child.
      expect(inside).toEqual([span?.spanId]);
      expect(telemetry.measurements.map(({ instrument, attributes: given }) => [instrument, given])).toEqual([
        [
          'tessere.command.duration',
          expect.objectContaining({ 'tessere.command.id': 'quote', 'tessere.outcome': 'completed' }),
        ],
      ]);
    });

    it('gives each output tried a span, with its condition, ending the false ones at once, and none after the one written', async () => {
      const plain = new Output({ id: 'plain', stdout: expr(() => 'Plain'), source: at(4) });
      const outputs = [
        new Output({
          id: 'json',
          condition: expr((context) => (context.command as Value).options?.json),
          stdout: expr((context) => context.workflow),
          source: at(20),
        }),
        new Output({ condition: expr(() => true), stdout: expr(() => 'Done'), source: at(24) }),
        plain,
      ];
      const { app, telemetry } = appOf([new Command('quote', quoteOptions(outputs))], {
        options: [json],
        outputs: [plain],
      });
      expect((await run(app, ['quote', '--country', 'NL'])).stdout).toBe('Done\n');
      expect(tree(telemetry)).toEqual([
        ['Command(quote)', undefined, undefined],
        ['Output(json)', 'Command(quote)', false],
        ['Output', 'Command(quote)', true],
      ]);
      const [, ignored, written] = telemetry.spans;
      expect(ignored?.attributes).toEqual({
        'tessere.component.type': 'App',
        'tessere.block.type': 'Output',
        'tessere.block.id': 'json',
        'code.file.path': 'teashop.tess',
        'code.line.number': 21,
        'tessere.condition': false,
      });
      expect(ignored?.endTime).toBeDefined();
      expect(written?.attributes).not.toHaveProperty(['tessere.block.id']);
    });

    it("names an output of the app's that a command reaches through a reference with its @, and one without a condition without tessere.condition", async () => {
      const plain = new Output({ id: 'plain', stdout: expr(() => 'Plain'), source: at(4) });
      const { app, telemetry } = appOf([new Command('quote', quoteOptions([plain]))], { outputs: [plain] });
      await run(app, ['quote', '--country', 'NL']);
      await run(app, ['quote', '--country', 'DE']);
      expect(tree(telemetry)).toEqual([
        ['Command(quote)', undefined, undefined],
        ['Output(@plain)', 'Command(quote)', undefined],
        ['Command(quote)', undefined, undefined],
        ['Output(@plain)', 'Command(quote)', undefined],
      ]);
      // It points at its definition, the app's.
      expect(telemetry.spans[1]?.attributes).toMatchObject({ 'tessere.block.id': 'plain', 'code.line.number': 5 });
    });

    it("fails a command's span, and tries its Output(failed), then the app's, which replaces the default, without its @", async () => {
      const resolver = resolverOf(() => Promise.reject(Object.assign(new Error('Too heavy'), { code: 'HEAVY' })));
      const own = new Output({
        id: 'failed',
        condition: expr((context) => (context.error as { code?: unknown }).code === 'LIGHT'),
        stderr: expr(() => 'Light'),
      });
      const shared = new Output({
        id: 'failed',
        condition: expr((context) => (context.error as { code?: unknown }).code === 'HEAVY'),
        stderr: expr(() => 'Heavy'),
      });
      const ask = new Command('ask', {
        description: 'Asks',
        agent: new AgentCall('assistant', undefined),
        outputs: [shared],
      });
      const { app, telemetry } = appOf([new Command('quote', quoteOptions([own])), ask], { outputs: [shared] });
      const context = contextOf(resolver.resolve);
      expect((await run(app, ['quote', '--country', 'NL'], context)).stderr).toBe('Heavy\n');
      expect((await run(app, ['ask'], context)).stderr).toBe('Heavy\n');
      expect(tree(telemetry)).toEqual([
        ['Command(quote)', undefined, undefined],
        ['Output(failed)', 'Command(quote)', false],
        ['Output(failed)', 'Command(quote)', true],
        ['Command(ask)', undefined, undefined],
        // The app's, which the command reaches through a reference, written once it holds.
        ['Output(@failed)', 'Command(ask)', true],
      ]);
      expect(telemetry.spans.map(({ failure }) => failure?.type)).toEqual([
        'HEAVY',
        undefined,
        undefined,
        'HEAVY',
        undefined,
      ]);
    });

    it("tries the app's Output(failed) once when the command reaches it through a reference, and its condition doesn't hold", async () => {
      const resolver = resolverOf(() => Promise.reject(new Error('Down')));
      const shared = new Output({
        id: 'failed',
        condition: expr((context) => (context.error as { code?: unknown }).code === 'HEAVY'),
        stderr: expr(() => 'Heavy'),
      });
      const { app, telemetry } = appOf([new Command('quote', quoteOptions([shared]))], { outputs: [shared] });
      // The default is written, as when the app's is tried alone.
      expect((await run(app, ['quote', '--country', 'NL'], contextOf(resolver.resolve))).stderr).toBe(
        'teashop quote: Down\n',
      );
      expect(tree(telemetry)).toEqual([
        ['Command(quote)', undefined, undefined],
        ['Output(@failed)', 'Command(quote)', false],
      ]);
    });

    it('gives the default output, which no block writes, no span, and fails the span of an output whose expressions fail', async () => {
      const resolver = resolverOf(() => Promise.reject(new Error('Down')));
      const broken = new Output({
        id: 'failed',
        stderr: expr(() => {
          throw new Error('error.mesage is not defined');
        }),
      });
      const throwing = new Output({
        stdout: expr(() => {
          throw new TypeError('workflow.price is not defined');
        }),
      });
      const quote = new Command('quote', quoteOptions());
      const cost = new Command('cost', { ...quoteOptions([throwing]), description: 'Costs' });
      const { app, telemetry } = appOf([quote, cost]);
      expect((await run(app, ['quote', '--country', 'NL'], contextOf(resolver.resolve))).stderr).toBe(
        'teashop quote: Down\n',
      );
      const { telemetry: replaced, app: other } = appOf([new Command('quote', quoteOptions())], { outputs: [broken] });
      expect((await run(other, ['quote', '--country', 'NL'], contextOf(resolver.resolve))).stderr).toBe(
        'teashop quote: Down\n',
      );
      expect((await run(app, ['cost', '--country', 'NL'])).code).toBe(1);

      expect(tree(replaced)).toEqual([
        ['Command(quote)', undefined, undefined],
        ['Output(failed)', 'Command(quote)', undefined],
      ]);
      expect(replaced.spans.map(({ failure }) => failure?.type)).toEqual(['Error', 'Error']);
      expect(tree(telemetry)).toEqual([
        ['Command(quote)', undefined, undefined],
        ['Command(cost)', undefined, undefined],
        ['Output', 'Command(cost)', undefined],
      ]);
      expect(telemetry.spans.map(({ failure }) => failure?.type)).toEqual(['Error', 'TypeError', 'TypeError']);
    });

    it("emits its events in the command's span, never an output's", async () => {
      const telemetry = new RecordingTelemetry();
      const throwing = new Output({
        stdout: expr(() => {
          throw new Error('workflow.price is not defined');
        }),
      });
      const quote = new Command('quote', {
        ...quoteOptions([new Output({ stdout: expr(() => 'Done') })]),
        session: expr(() => {
          throw new Error('No session');
        }),
      });
      const cost = new Command('cost', { ...quoteOptions([throwing]), description: 'Costs' });
      const failed = new Output({ id: 'failed', stderr: expr(() => 'Sorry') });
      const { app, events } = appOf([quote, cost], { telemetry, outputs: [failed] });
      events.current = () => telemetry.current()?.spanId;
      await run(app, ['quote', '--country', 'NL']);
      await run(app, ['cost', '--country', 'NL']);

      const [ran] = telemetry.named('Command(quote)');
      const [costed] = telemetry.named('Command(cost)');
      expect(events.spans).toEqual([
        ['session.unmapped', ran?.spanId],
        ['command.started', ran?.spanId],
        ['command.completed', ran?.spanId],
        ['command.started', costed?.spanId],
        ['command.failed', costed?.spanId],
      ]);
      // The outputs tried did their own work in spans of their own.
      expect(tree(telemetry).map(([name]) => name)).toEqual([
        'Command(quote)',
        'Output',
        'Command(cost)',
        'Output',
        'Output(failed)',
      ]);
    });

    it('records no telemetry while it is off', async () => {
      // Its handles still record what they are asked for, so any span or measurement shows.
      const telemetry = new RecordingTelemetry(false);
      const outputs = [new Output({ condition: expr(() => false) }), new Output({ stdout: expr(() => 'Done') })];
      const { app } = appOf([new Command('quote', quoteOptions(outputs))], { telemetry });
      expect((await run(app, ['quote', '--country', 'NL'])).stdout).toBe('Done\n');
      expect(telemetry.spans).toEqual([]);
      expect(telemetry.measurements).toEqual([]);
    });
  });

  it("gives the span of a run the session's id, and leaves its values to the provider (LSN-011, OBS-017)", async () => {
    const command = new Command('quote', {
      ...quoteOptions(),
      session: expr((context) => ({ country: (context.command as Value).arguments?.country, customer: 'Ada' })),
    });
    const { app, telemetry } = appOf([command]);
    await run(app, ['quote', '--country', 'NL']);

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({ 'tessere.session.id': 's1' });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.country']);
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    expect(
      telemetry.measurements
        .flatMap(({ attributes }) => Object.keys(attributes))
        .filter((name) => name.startsWith('tessere.session.')),
    ).toEqual([]);
  });
});

describe('detail in traces (OBS-013, OBS-014)', () => {
  const refusing = () =>
    resolverOf(() =>
      Promise.reject(new WorkflowParamsError('quote-shipping', [{ path: '/weight', message: 'must be a number' }])),
    );

  it("captures what a line gave and what the run wrote, of a command whose arguments are refused, under 'failed', and refuses its span", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['params', 'results'] });
    const { app } = appOf([new Command('quote', quoteOptions())], { telemetry });
    const { code, stderr } = await run(app, ['quote', '--country', 'NL', '-w', 'heavy'], contextOf(refusing().resolve));
    expect(code).toBe(1);

    const [span] = telemetry.named('Command(quote)');
    expect(span?.refused).toBe(true);
    expect(span?.attributes).toMatchObject({
      'tessere.params': '{"arguments":{"country":"NL"},"options":{"weight":"heavy"}}',
      'tessere.result': JSON.stringify({ stderr: stderr.replace(/\n$/, ''), exitCode: 1 }),
    });
  });

  it("doesn't refuse a command that fails for another reason, which it captures as a failure", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['params'] });
    const { app } = appOf([new Command('quote', quoteOptions())], { telemetry });
    await run(
      app,
      ['quote', '--country', 'DE'],
      contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve),
    );

    const [span] = telemetry.spans;
    expect(span?.refused).toBe(false);
    expect(span?.failure).toBeDefined();
    expect(span?.attributes['tessere.params']).toBe('{"arguments":{"country":"DE"},"options":{"weight":"1"}}');
  });

  it("captures nothing of a command that completes under 'failed', and builds nothing for it", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: 'all' });
    const { app } = appOf([new Command('quote', quoteOptions([new Output({ stdout: expr(() => 'Done') })]))], {
      telemetry,
    });
    await run(app, ['quote', '--country', 'NL']);

    expect(telemetry.spans[0]?.refused).toBe(false);
    expect(telemetry.captureCalls).toBe(2);
    expect(telemetry.capturesBuilt).toBe(0);
  });

  it("captures a command that completes under 'always', without the stdout that --quiet keeps from being written", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['params', 'results'], when: 'always' });
    const outputs = [new Output({ stdout: expr(() => ({ cost: 9.85 })), stderr: expr(() => 'Quoted') })];
    const { app } = appOf([new Command('quote', quoteOptions(outputs))], { telemetry });
    await run(app, ['quote', '--country', 'NL']);
    await run(app, ['quote', '--country', 'NL', '--quiet']);

    const [loud, quiet] = telemetry.named('Command(quote)').map(({ attributes }) => attributes);
    expect(loud).toMatchObject({
      'tessere.params': '{"arguments":{"country":"NL"},"options":{"weight":"1"}}',
      'tessere.result': '{"stdout":{"cost":9.85},"stderr":"Quoted","exitCode":0}',
    });
    expect(quiet?.['tessere.result']).toBe('{"stderr":"Quoted","exitCode":0}');
  });

  it("keeps nothing, and makes no function, while it doesn't capture params or results, or telemetry is off", async () => {
    for (const telemetry of [
      new RecordingTelemetry(true, { capture: ['requests', 'calls'] }),
      new RecordingTelemetry(false, { capture: 'all' }),
    ]) {
      const { app } = appOf([new Command('quote', quoteOptions())], { telemetry });
      await run(app, ['quote', '--country', 'NL', '-w', 'heavy'], contextOf(refusing().resolve));
      expect(telemetry.captureCalls).toBe(0);
    }
  });

  it('puts the values of its Telemetry on the span of the run, from what its outputs read, and no session value but its id', async () => {
    const command = new Command('quote', {
      ...quoteOptions(),
      session: expr(() => ({ customer: 'Ada' })),
      traced: {
        country: expr((context) => (context.command as Value).arguments?.country),
        cost: expr((context) => (context.workflow as { cost: number }).cost),
        customer: expr((context) => (context.session as { customer: string }).customer),
        keys: expr((context) => Object.keys(context).sort().join(',')),
      },
    });
    const { app, telemetry, events } = appOf([command]);
    await run(app, ['quote', '--country', 'NL']);

    const [span] = telemetry.spans;
    expect(span?.attributes).toMatchObject({
      'tessere.telemetry.country': 'NL',
      'tessere.telemetry.cost': 9.85,
      'tessere.telemetry.customer': 'Ada',
      'tessere.telemetry.keys': 'command,config,error,session,vars,workflow',
    });
    expect(span?.attributes).not.toHaveProperty(['tessere.session.customer']);
    expect(events.names()).not.toContain('telemetry.failed');
  });

  it('records as ‹sensitive› what a Telemetry value reads of the result that the Result of what it calls marks sensitive (OBS-013)', async () => {
    const quote: IWorkflow = {
      getId: () => 'quote-shipping',
      getDescription: () => undefined,
      getSignature: () => ({
        id: 'quote-shipping',
        result: {
          type: 'object',
          properties: [
            { name: 'cost', schema: { type: 'number' } },
            { name: 'account', schema: { type: 'string', sensitive: true } },
          ],
        },
      }),
      run: () => Promise.resolve({}),
    };
    const read = (name: string): IResolver => ({
      ...expr((context) => (context.workflow as Record<string, unknown>)[name]),
      reads: [`workflow.${name}`],
      readsComplete: true,
    });
    const command = new Command('quote', {
      ...quoteOptions(),
      workflow: new WorkflowCall('quote-shipping', undefined, undefined, quote),
      traced: { cost: read('cost'), account: read('account') },
    });
    const { app, telemetry } = appOf([command]);
    await run(
      app,
      ['quote', '--country', 'NL'],
      contextOf(resolverOf(() => Promise.resolve({ cost: 9.85, account: 'NL91' })).resolve),
    );
    expect(telemetry.spans[0]?.attributes).toMatchObject({
      'tessere.telemetry.cost': 9.85,
      'tessere.telemetry.account': '‹sensitive›',
    });
  });

  describe('conditions', () => {
    // A command that calls a workflow whose Result marks `account`
    // sensitive, with an output whose condition is `condition`.
    const quoting = (condition: IResolver) => {
      const quote: IWorkflow = {
        getId: () => 'quote-shipping',
        getDescription: () => undefined,
        getSignature: () => ({
          id: 'quote-shipping',
          result: {
            type: 'object',
            properties: [
              { name: 'cost', schema: { type: 'number' } },
              { name: 'account', schema: { type: 'string', sensitive: true } },
            ],
          },
        }),
        run: () => Promise.resolve({}),
      };
      return new Command('quote', {
        ...quoteOptions([new Output({ id: 'done', condition, stdout: expr(() => 'Done') })]),
        workflow: new WorkflowCall('quote-shipping', undefined, undefined, quote),
      });
    };
    const reading = (
      reads: string[],
      value: (context: Record<string, unknown>) => unknown = () => true,
      readsComplete = true,
    ) => ({
      ...expr(value),
      reads,
      readsComplete,
    });
    const quoted = contextOf(resolverOf(() => Promise.resolve({ cost: 9.85, account: 'NL91' })).resolve);
    const readsOf = (telemetry: RecordingTelemetry) =>
      telemetry.named('Output(done)')[0]?.attributes['tessere.condition.reads'];

    it("captures what an output's condition read on its span, masked by the Result of what the command calls, and vars as REDACTED", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const { app } = appOf(
        [quoting(reading(['workflow.cost', 'workflow.account', 'command.arguments.country', 'vars.token']))],
        {
          telemetry,
        },
      );
      await run(app, ['quote', '--country', 'NL'], quoted);
      expect(JSON.parse(String(readsOf(telemetry)))).toEqual({
        'workflow.cost': 9.85,
        'workflow.account': '‹sensitive›',
        'command.arguments.country': 'NL',
        'vars.token': 'REDACTED',
      });
      expect(JSON.stringify(telemetry.spans)).not.toContain('NL91');
    });

    it('records REDACTED, whole, for a condition whose reads are incomplete', async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'], when: 'always' });
      const { app } = appOf([quoting(reading(['workflow.cost'], () => true, false))], { telemetry });
      await run(app, ['quote', '--country', 'NL'], quoted);
      expect(readsOf(telemetry)).toBe('REDACTED');
    });

    it("captures what a condition read only on an output that fails, under 'failed'", async () => {
      const telemetry = new RecordingTelemetry(true, { capture: ['conditions'] });
      const { app } = appOf([quoting(reading(['workflow.cost']))], { telemetry });
      await run(app, ['quote', '--country', 'NL'], quoted);
      expect(readsOf(telemetry)).toBeUndefined();
      expect(telemetry.captureCalls).toBe(1);
      expect(telemetry.capturesBuilt).toBe(0);

      const failing = new RecordingTelemetry(true, { capture: ['conditions'] });
      const broken = reading(['workflow.cost'], () => {
        throw new Error('no such value');
      });
      const { app: other } = appOf([quoting(broken)], { telemetry: failing });
      await run(other, ['quote', '--country', 'NL'], quoted);
      expect(readsOf(failing)).toBe('{"workflow.cost":9.85}');
    });

    it("refuses the span of the failed output written for a command that refused its arguments, which captures what its condition read under 'failed'", async () => {
      // An Output(failed) whose condition reads the error's code.
      const failedOutput = () =>
        new Output({
          id: 'failed',
          condition: reading(['error.code'], () => true),
          stderr: expr(() => 'Refused'),
          exitCode: 2,
        });
      const refused = new RecordingTelemetry(true, { capture: ['conditions'] });
      const { app } = appOf([new Command('quote', quoteOptions([failedOutput()]))], { telemetry: refused });
      const refusing = resolverOf(() =>
        Promise.reject(new WorkflowParamsError('quote-shipping', [{ path: '/weight', message: 'must be a number' }])),
      );
      await run(app, ['quote', '--country', 'NL', '-w', 'heavy'], contextOf(refusing.resolve));
      const [written] = refused.named('Output(failed)');
      expect(written?.refused).toBe(true);
      expect(written?.failure).toBeUndefined();
      expect(written?.attributes['tessere.condition.reads']).toBe('{"error.code":"WORKFLOW_INVALID_PARAMS"}');

      // A run that merely failed fails the command, not the output, which
      // captures nothing under 'failed', as before.
      const failed = new RecordingTelemetry(true, { capture: ['conditions'] });
      const { app: other } = appOf([new Command('quote', quoteOptions([failedOutput()]))], { telemetry: failed });
      await run(
        other,
        ['quote', '--country', 'NL'],
        contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve),
      );
      const [output] = failed.named('Output(failed)');
      expect(output?.refused).toBe(false);
      expect(output?.attributes['tessere.condition.reads']).toBeUndefined();
      expect(failed.capturesBuilt).toBe(0);

      // Nothing is kept while conditions aren't captured.
      const off = new RecordingTelemetry(true, { capture: ['params'] });
      const { app: quiet } = appOf([new Command('quote', quoteOptions([failedOutput()]))], { telemetry: off });
      await run(quiet, ['quote', '--country', 'NL', '-w', 'heavy'], contextOf(refusing.resolve));
      expect(off.named('Output(failed)')[0]?.attributes['tessere.condition.reads']).toBeUndefined();
      expect(off.spans.some(({ captured }) => captured.some(({ kind }) => kind === 'conditions'))).toBe(false);
    });

    it("keeps nothing while it doesn't capture conditions, or telemetry is off", async () => {
      for (const telemetry of [
        new RecordingTelemetry(true, { capture: ['params', 'results'], when: 'always' }),
        new RecordingTelemetry(false, { capture: 'all', when: 'always' }),
      ]) {
        const { app } = appOf([quoting(reading(['workflow.cost']))], { telemetry });
        await run(app, ['quote', '--country', 'NL'], quoted);
        expect(telemetry.spans.some(({ captured }) => captured.some(({ kind }) => kind === 'conditions'))).toBe(false);
      }
      const off = new RecordingTelemetry(false, { capture: 'all', when: 'always' });
      const { app } = appOf([quoting(reading(['workflow.cost']))], { telemetry: off });
      await run(app, ['quote', '--country', 'NL'], quoted);
      expect(off.captureCalls).toBe(0);
    });
  });

  it('evaluates its Telemetry when the run failed too, with the error', async () => {
    const command = new Command('quote', {
      ...quoteOptions(),
      traced: { code: expr((context) => (context.error as { code?: string }).code) },
    });
    const { app, telemetry } = appOf([command]);
    await run(app, ['quote', '--country', 'NL', '-w', 'heavy'], contextOf(refusing().resolve));
    expect(telemetry.spans[0]?.attributes['tessere.telemetry.code']).toBe('WORKFLOW_INVALID_PARAMS');
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each command and name', async () => {
    const command = new Command('quote', {
      ...quoteOptions(),
      traced: {
        broken: expr(() => {
          throw new Error('no such value');
        }),
      },
    });
    const { app, telemetry, events } = appOf([command]);
    for (let count = 0; count < 2; count += 1) {
      expect((await run(app, ['quote', '--country', 'NL'])).code).toBe(0);
    }

    // Its data is built only if the event is written.
    expect(events.data('telemetry.failed').map((data) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Command(quote)', name: 'broken', error: { message: 'no such value' } },
    ]);
    expect(telemetry.values('tessere.telemetry.failures').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.block.type': 'Command', 'tessere.block.id': 'quote', 'tessere.telemetry_name': 'broken' },
      { 'tessere.block.type': 'Command', 'tessere.block.id': 'quote', 'tessere.telemetry_name': 'broken' },
    ]);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no Telemetry while telemetry is off (OBS-006)', async () => {
    const telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const command = new Command('quote', {
      ...quoteOptions(),
      traced: {
        country: expr(() => {
          evaluated += 1;
          return 'NL';
        }),
      },
    });
    const { app } = appOf([command], { telemetry });
    await run(app, ['quote', '--country', 'NL']);
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });
});

describe('Command.inject (APP-017, CORE-048)', () => {
  // A command that writes in color, with the app's option and its failed
  // output.
  const injected = () => {
    const command = new Command(
      'quote',
      quoteOptions([
        new Output({
          condition: expr((context) => (context.command as Value).options?.json),
          stdout: expr((context) => context.workflow),
        }),
        new Output({
          stdout: expr(
            (context) => `<highlight>€${Number((context.workflow as Record<string, unknown>).cost)}</highlight>`,
          ),
        }),
      ]),
    );
    const failed = new Output({
      id: 'failed',
      stderr: expr((context) => `Sorry: ${(context.error as { message: string }).message}`),
      exitCode: 4,
    });
    return { command, ...appOf([command], { options: [json], outputs: [failed] }) };
  };

  it('runs a line that names it as its app runs one, and gives the exit code and what it wrote, without color', async () => {
    const { command, events } = injected();
    expect(isInjectable(command)).toBe(true);
    const { calls, resolve } = resolverOf();
    const context = contextOf(resolve);
    await expect(command.inject(context, { args: ['--country', 'NL', '--weight', '2'] })).resolves.toEqual({
      exitCode: 0,
      stdout: '€9.85\n',
      stderr: '',
    });
    expect(calls).toEqual([['quote-shipping', { country: 'NL', weight: 2 }]]);
    expect(events.names()).toEqual(['command.started', 'command.completed']);
    // The app's options, after the command's name.
    const reply = await command.inject(context, { args: ['--country', 'DE', '--json'] });
    expect(reply.exitCode).toBe(0);
    expect(JSON.parse(reply.stdout)).toEqual({ cost: 9.85 });
  });

  it("writes the app's failed output, and the help for a line the app can't read", async () => {
    const { command } = injected();
    const context = contextOf(resolverOf(() => Promise.reject(new Error('The rates are down'))).resolve);
    await expect(command.inject(context, { args: ['--country', 'NL'] })).resolves.toEqual({
      exitCode: 4,
      stdout: '',
      stderr: 'Sorry: The rates are down\n',
    });
    // Without args, the line is the command's name alone, which lacks the country.
    const reply = await command.inject(context, {});
    expect(reply.exitCode).toBe(1);
    expect(reply.stdout).toBe('');
    expect(reply.stderr).toContain('teashop');
    await expect(command.inject(context, undefined)).resolves.toEqual(reply);
  });

  it('refuses an event without its args as a list of text, and a command outside an app', async () => {
    const { command } = injected();
    const context = contextOf(resolverOf().resolve);
    for (const event of [{ args: 'NL' }, { args: ['NL', 2] }, ['NL'], 'NL', null]) {
      await expect(command.inject(context, event)).rejects.toThrow(
        "The command 'quote' takes its args as a list of text",
      );
    }
    const alone = new Command('quote', quoteOptions());
    await expect(alone.inject(context, { args: ['--country', 'NL'] })).rejects.toThrow(
      "The command 'quote' can't run outside its app",
    );
  });
});
