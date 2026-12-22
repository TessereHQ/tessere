import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type {
  ExecutionStarter,
  ExecutionValues,
  IDebugger,
  IEventEmitter,
  ILogger,
  IResolver,
  ITelemetry,
  ListenerContext,
  LogInput,
  Session,
  SourceLocation,
  WorkflowRequest,
  WorkflowResolver,
} from '@tessere/core';
import { RecordingDebugger, RecordingTelemetry, WorkflowParamsError } from '@tessere/core';
import { Schedule } from './Schedule';
import type { Overlap } from './Schedule';
import { ScheduleListener } from './ScheduleListener';
import type { ScheduleListenerConfig, ScheduleValue } from './ScheduleListener';
import { AgentCall, WorkflowCall } from './WorkflowCall';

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

  messages(): string[] {
    return this.entries.map(({ message }) => message);
  }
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

// One execution the listener started: its values, and those it set.
type Run = { values: ExecutionValues; set: Record<string, unknown> };

// Executions as the runtime starts them: with the schedule, and the session
// the mapping gives. `fail` makes setting a value throw, as a fault would.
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
      // What the run sets is read back, as the runtime's executions give it.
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
function resolverOf(answer: (id: string, params: WorkflowRequest) => Promise<unknown> = () => Promise.resolve('done')) {
  const calls: [string, WorkflowRequest][] = [];
  const resolve: WorkflowResolver = (id, params) => {
    calls.push([id, params]);
    return answer(id, params);
  };
  return { calls, resolve };
}

function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void } {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Gives the parameters from the schedule's time and day.
const fromSchedule: IResolver = {
  resolve: (context) => {
    const { time, date } = context.schedule as ScheduleValue;
    return Promise.resolve({ time, day: date });
  },
};

function scheduleOf(
  id: string,
  cron: string,
  options: {
    timezone?: string;
    overlap?: Overlap;
    enabled?: boolean;
    params?: IResolver;
    agent?: boolean;
    source?: SourceLocation;
    traced?: Readonly<Record<string, IResolver>>;
  } = {},
): Schedule {
  const workflow = options.agent === true ? undefined : new WorkflowCall('send-report', options.params);
  const agent = options.agent === true ? new AgentCall('digest-writer', options.params) : undefined;
  return new Schedule(
    id,
    undefined,
    cron,
    options.timezone,
    options.overlap,
    options.enabled,
    workflow,
    agent,
    options.source,
    options.traced,
  );
}

const listeners: ScheduleListener[] = [];

function listenerOf(
  schedules: Schedule[],
  options: {
    enabled?: boolean;
    config?: ScheduleListenerConfig;
    session?: IResolver;
    traced?: readonly string[] | Readonly<Record<string, IResolver>>;
    telemetry?: ITelemetry;
    debug?: IDebugger;
    source?: SourceLocation;
  } = {},
) {
  const logs = new Logs();
  const events = new Events();
  const listener = new ScheduleListener('jobs', logs, events, { description: 'Jobs', ...options });
  listener.setSchedules(schedules);
  listeners.push(listener);
  return { listener, logs, events };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-11-22T00:59:00.000Z') });
});

afterEach(async () => {
  // Stopping waits for runs still going for up to the drain timeout, which
  // the fake clock has to pass.
  for (const listener of listeners.splice(0)) {
    const stopping = listener.stop();
    await jest.advanceTimersByTimeAsync(60_000);
    await stopping;
  }
  jest.useRealTimers();
});

describe('ScheduleListener', () => {
  it('describes itself', () => {
    const { listener } = listenerOf([]);
    expect([listener.getId(), listener.getDescription(), listener.getType(), listener.getConfig()]).toEqual([
      'jobs',
      'Jobs',
      'ScheduleListener',
      {},
    ]);
  });

  it('refuses a time zone in its config that is not one', () => {
    expect(() => new ScheduleListener('jobs', new Logs(), new Events(), { config: { timezone: 'Nowhere' } })).toThrow(
      "'Nowhere' is not a time zone",
    );
  });

  it('runs the workflow of a schedule when it is due, in an execution with the schedule', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ sent: true }));
    const context = contextOf(resolve);
    const { listener, logs, events } = listenerOf([scheduleOf('nightly', '0 2 * * *', { params: fromSchedule })], {
      config: { timezone: 'Europe/Amsterdam' },
    });
    await listener.start(context);
    expect(logs.entries).toEqual([
      {
        level: 'info',
        message: 'The schedule listener started',
        details: {
          listener: 'jobs',
          schedules: [
            { id: 'nightly', cron: '0 2 * * *', timezone: 'Europe/Amsterdam', next: '2026-11-22T01:00:00.000Z' },
          ],
        },
      },
    ]);

    await jest.advanceTimersByTimeAsync(59_999);
    expect(calls).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);

    expect(calls).toEqual([['send-report', { time: '2026-11-22T01:00:00.000Z', day: '2026-11-22' }]]);
    expect(context.runs[0]?.values.schedule).toEqual({
      id: 'nightly',
      cron: '0 2 * * *',
      timezone: 'Europe/Amsterdam',
      time: '2026-11-22T01:00:00.000Z',
      date: '2026-11-22',
    });
    expect(context.runs[0]?.set).toEqual({ workflow: { sent: true } });
    expect(events.emitted).toEqual([
      {
        name: 'run.started',
        data: { schedule: 'nightly', workflow: 'send-report', time: '2026-11-22T01:00:00.000Z', delay: 0 },
      },
      {
        name: 'run.completed',
        data: { schedule: 'nightly', workflow: 'send-report', time: '2026-11-22T01:00:00.000Z', duration: 0 },
      },
    ]);
  });

  it('runs each time the schedule is due, and never before', async () => {
    const { calls, resolve } = resolverOf();
    const { listener } = listenerOf([scheduleOf('often', '*/30 * * * * *')]);
    await listener.start(contextOf(resolve));

    await jest.advanceTimersByTimeAsync(29_999);
    expect(calls).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(2);
  });

  it("reads a schedule in its own time zone, else the listener's, else UTC", async () => {
    const { listener, logs } = listenerOf([
      scheduleOf('tokyo', '0 9 * * *', { timezone: 'Asia/Tokyo' }),
      scheduleOf('utc', '0 9 * * *'),
    ]);
    await listener.start(contextOf(resolverOf().resolve));
    expect(logs.entries[0]?.details).toMatchObject({
      schedules: [
        { id: 'tokyo', timezone: 'Asia/Tokyo', next: '2026-11-23T00:00:00.000Z' },
        { id: 'utc', timezone: 'UTC', next: '2026-11-22T09:00:00.000Z' },
      ],
    });
  });

  it('gives each run the session its mapping gives, from the schedule', async () => {
    const context = contextOf(resolverOf().resolve);
    const session: IResolver = {
      resolve: (values) => Promise.resolve({ job: (values.schedule as ScheduleValue).id }),
    };
    const { listener, events } = listenerOf([scheduleOf('nightly', '0 1 * * *')], { session });
    await listener.start(context);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(context.runs[0]?.values.session).toEqual({ id: 's1', job: 'nightly' });
    expect(events.names()).toEqual(['run.started', 'run.completed']);
  });

  it('reports a session mapping that fails first, and runs all the same', async () => {
    const { calls, resolve } = resolverOf();
    const session: IResolver = { resolve: () => Promise.reject(new Error('no job')) };
    const { listener, events } = listenerOf([scheduleOf('nightly', '0 1 * * *')], { session });
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events.emitted[0]).toEqual({ name: 'session.unmapped', data: { schedule: 'nightly', error: 'no job' } });
    expect(events.names().slice(1)).toEqual(['run.started', 'run.completed']);
    expect(calls).toHaveLength(1);
  });

  it('skips a time due while the last run is still going', async () => {
    const running = deferred();
    const { calls, resolve } = resolverOf(() => running.promise);
    const { listener, events } = listenerOf([scheduleOf('sync', '* * * * * *')]);
    await listener.start(contextOf(resolve));

    await jest.advanceTimersByTimeAsync(1_000);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
    expect(events.emitted.map(({ name, data }) => [name, data.time])).toEqual([
      ['run.started', '2026-11-22T00:59:01.000Z'],
      ['run.skipped', '2026-11-22T00:59:02.000Z'],
    ]);

    // Once it has finished, the next time runs, with the workflow, which has
    // finished, at once.
    running.resolve('synced');
    await jest.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    expect(events.names()).toEqual(['run.started', 'run.skipped', 'run.completed', 'run.started', 'run.completed']);
  });

  it('lets runs overlap when the schedule allows it', async () => {
    const running = deferred();
    const { calls, resolve } = resolverOf(() => running.promise);
    const { listener, events } = listenerOf([scheduleOf('sync', '* * * * * *', { overlap: 'allow' })]);
    await listener.start(contextOf(resolve));

    await jest.advanceTimersByTimeAsync(2_000);
    expect(calls).toHaveLength(2);
    running.resolve('synced');
    await jest.advanceTimersByTimeAsync(0);
    expect(events.data('run.completed')).toHaveLength(2);
    expect(events.names()).not.toContain('run.skipped');
  });

  it("fails a run whose parameters can't be mapped, a mistake in the script, without starting its workflow", async () => {
    const { calls, resolve } = resolverOf();
    const params: IResolver = { resolve: () => Promise.reject(new Error('config.region is not a region')) };
    const { listener, events } = listenerOf([scheduleOf('nightly', '0 1 * * *', { params })]);
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([]);
    expect(events.data('run.failed')).toEqual([
      {
        schedule: 'nightly',
        workflow: 'send-report',
        time: '2026-11-22T01:00:00.000Z',
        reason: 'mapping',
        error: 'config.region is not a region',
      },
    ]);
  });

  it('fails a run whose workflow rejects its parameters, a mistake in the script, with what is wrong', async () => {
    const problems = [{ path: 'day', code: 'required', message: 'day is required' }];
    const { resolve } = resolverOf(() => Promise.reject(new WorkflowParamsError('send-report', problems)));
    const context = contextOf(resolve);
    const { listener, events } = listenerOf([scheduleOf('nightly', '0 1 * * *')]);
    await listener.start(context);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events.names()).toEqual(['run.started', 'run.failed']);
    expect(events.data('run.failed')).toEqual([
      {
        schedule: 'nightly',
        workflow: 'send-report',
        time: '2026-11-22T01:00:00.000Z',
        reason: 'parameters',
        problems,
      },
    ]);
    expect(context.runs[0]?.set).toEqual({});
  });

  it('reports a workflow that fails, which reports its error itself', async () => {
    const { resolve } = resolverOf(() => Promise.reject(new Error('The report service is down')));
    const context = contextOf(resolve);
    const { listener, events } = listenerOf([scheduleOf('nightly', '0 1 * * *')]);
    await listener.start(context);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events.data('run.failed')).toEqual([
      {
        schedule: 'nightly',
        workflow: 'send-report',
        time: '2026-11-22T01:00:00.000Z',
        reason: 'workflow',
        duration: 0,
      },
    ]);
    expect(context.runs[0]?.set).toEqual({});
  });

  it('runs an agent, and keeps its result as agent', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ digest: 'A quiet week' }));
    const context = contextOf(resolve);
    const { listener, events } = listenerOf([scheduleOf('weekly', '0 1 * * *', { agent: true })]);
    await listener.start(context);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([['digest-writer', undefined]]);
    expect(context.runs[0]?.set).toEqual({ agent: { digest: 'A quiet week' } });
    expect(events.data('run.completed')[0]).toMatchObject({ schedule: 'weekly', agent: 'digest-writer' });
  });

  it('reports an agent that fails as such', async () => {
    const { resolve } = resolverOf(() => Promise.reject(new Error('The model is overloaded')));
    const { listener, events } = listenerOf([scheduleOf('weekly', '0 1 * * *', { agent: true })]);
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events.data('run.failed')[0]).toMatchObject({ agent: 'digest-writer', reason: 'agent' });
  });

  it('runs nothing while it is disabled', async () => {
    const { calls, resolve } = resolverOf();
    const { listener, logs } = listenerOf([scheduleOf('often', '* * * * * *')], { enabled: false });
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([]);
    expect(logs.messages()).toEqual(['The schedule listener is disabled, so none of its schedules is due']);
  });

  it('never runs a schedule that is disabled, and runs the others', async () => {
    const { calls, resolve } = resolverOf();
    const { listener, logs } = listenerOf([
      scheduleOf('off', '* * * * * *', { enabled: false }),
      scheduleOf('on', '*/5 * * * * *'),
    ]);
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(1);
    expect(logs.entries[0]?.details).toMatchObject({
      schedules: [
        { id: 'off', enabled: false },
        { id: 'on', next: '2026-11-22T00:59:05.000Z' },
      ],
    });
  });

  it('runs a time it wakes up for late once, and not the times missed meanwhile', async () => {
    const { calls, resolve } = resolverOf();
    const { listener, events } = listenerOf([scheduleOf('hourly', '0 * * * *', { params: fromSchedule })]);
    await listener.start(contextOf(resolve));

    // As if the host were suspended from 00:59:30 until 04:30.
    await jest.advanceTimersByTimeAsync(30_000);
    jest.setSystemTime(new Date('2026-11-22T04:30:00.000Z'));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(calls).toEqual([['send-report', { time: '2026-11-22T01:00:00.000Z', day: '2026-11-22' }]]);
    expect(events.data('run.started')[0]).toMatchObject({ delay: 12_630_000 });

    // It woke up at 04:30:30, and is next due at 05:00.
    await jest.advanceTimersByTimeAsync(29 * 60_000 + 30_000);
    expect(calls.map(([, params]) => (params as { time: string }).time)).toEqual([
      '2026-11-22T01:00:00.000Z',
      '2026-11-22T05:00:00.000Z',
    ]);
  });

  it('never runs early, when the clock is set back', async () => {
    const { calls, resolve } = resolverOf();
    const { listener } = listenerOf([scheduleOf('hourly', '0 * * * *')]);
    await listener.start(contextOf(resolve));

    await jest.advanceTimersByTimeAsync(30_000);
    jest.setSystemTime(new Date('2026-11-22T00:30:00.000Z'));
    await jest.advanceTimersByTimeAsync(29 * 60_000);
    expect(calls).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
  });

  it("waits longer than Node's timers can, a minute at a time", async () => {
    const { calls, resolve } = resolverOf();
    const { listener } = listenerOf([scheduleOf('new-year', '0 0 1 1 *')]);
    await listener.start(contextOf(resolve));

    // 1 January 2027 is 40 days away, past the 24.8 days a timer can wait.
    const away = new Date('2027-01-01T00:00:00.000Z').getTime() - Date.now();
    jest.advanceTimersByTime(away - 1_000);
    expect(jest.getTimerCount()).toBe(1);
    expect(calls).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
  });

  it('stops waiting when it stops, and lets the runs in flight finish', async () => {
    const running = deferred();
    const { calls, resolve } = resolverOf(() => running.promise);
    const { listener, logs, events } = listenerOf([scheduleOf('sync', '* * * * * *')]);
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(1_000);

    let stopped = false;
    const stopping = listener.stop().then(() => {
      stopped = true;
    });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(1);
    expect(stopped).toBe(false);

    running.resolve('synced');
    await stopping;
    expect(events.names()).toEqual(['run.started', 'run.completed']);
    expect(logs.messages()).toEqual(['The schedule listener started', 'The schedule listener stopped']);
  });

  it('stops after its drain timeout, naming the schedules whose runs are still going', async () => {
    const { resolve } = resolverOf(() => deferred().promise);
    const { listener, logs } = listenerOf([scheduleOf('sync', '* * * * * *')], { config: { drainTimeout: 2_000 } });
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(1_000);

    const stopping = listener.stop();
    await jest.advanceTimersByTimeAsync(2_000);
    await stopping;
    expect(logs.entries.find(({ level }) => level === 'warn')).toEqual({
      level: 'warn',
      message: 'Runs were still going after the drain timeout',
      details: { listener: 'jobs', drainTimeout: 2_000, schedules: ['sync'] },
    });
  });

  it('can be started again once it has stopped', async () => {
    const { calls, resolve } = resolverOf();
    const { listener } = listenerOf([scheduleOf('often', '* * * * * *')]);
    await listener.start(contextOf(resolve));
    await listener.stop();
    await listener.stop();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(0);

    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
  });

  it('refuses to start twice', async () => {
    const { listener } = listenerOf([scheduleOf('often', '* * * * * *')]);
    const context = contextOf(resolverOf().resolve);
    await listener.start(context);
    await expect(listener.start(context)).rejects.toThrow("The schedule listener 'jobs' is already started");
  });

  it('refuses to start with two schedules of the same id', async () => {
    const { listener } = listenerOf([scheduleOf('twice', '@daily'), scheduleOf('twice', '@hourly')]);
    await expect(listener.start(contextOf(resolverOf().resolve))).rejects.toThrow(
      "The schedule listener 'jobs' has two schedules with the id 'twice'",
    );
  });

  it('reports a fault the script did not cause to the system log, and the run as failed', async () => {
    const { listener, logs, events } = listenerOf([scheduleOf('nightly', '0 1 * * *')]);
    await listener.start(contextOf(resolverOf().resolve, true));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events.data('run.failed')).toEqual([
      { schedule: 'nightly', workflow: 'send-report', time: '2026-11-22T01:00:00.000Z', reason: 'internal' },
    ]);
    expect(logs.entries.find(({ level }) => level === 'error')?.details).toMatchObject({
      listener: 'jobs',
      schedule: 'nightly',
      error: 'The store is gone',
    });
  });

  it('reports an execution that cannot start to the system log only', async () => {
    const context: ListenerContext = {
      ...contextOf(resolverOf().resolve),
      execute: () => Promise.reject(new Error('No executions left')),
    };
    const { listener, logs, events } = listenerOf([scheduleOf('nightly', '0 1 * * *')]);
    await listener.start(context);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(events.emitted).toEqual([]);
    expect(logs.entries.find(({ level }) => level === 'error')?.details).toMatchObject({
      schedule: 'nightly',
      error: 'No executions left',
    });
  });
});

describe('a time it is given to handle (inject)', () => {
  it('runs the schedule as when it is due, without being started, and gives how the run ended', async () => {
    const { calls, resolve } = resolverOf(() => Promise.resolve({ sent: true }));
    const { listener, events } = listenerOf(
      [scheduleOf('daily', '0 7 * * MON-FRI', { timezone: 'Europe/Amsterdam', params: fromSchedule })],
      { enabled: false },
    );
    const context = contextOf(resolve);
    // 07:00 in Amsterdam on Tuesday 24 November.
    const reply = await listener.inject(context, { schedule: 'daily', time: '2026-11-24T06:00:00Z' });
    expect(reply).toEqual({ outcome: 'completed', result: { sent: true } });
    expect(calls).toEqual([['send-report', { time: '2026-11-24T06:00:00.000Z', day: '2026-11-24' }]]);
    expect(context.runs[0]?.set).toEqual({ workflow: { sent: true } });
    expect(events.emitted.map(({ name }) => name)).toEqual(['run.started', 'run.completed']);
  });

  it('gives a run whose params are rejected or can not be mapped, mistakes in the script, as failed, as one that fails', async () => {
    const reject = resolverOf(() => Promise.reject(new WorkflowParamsError('send-report', [])));
    const { listener } = listenerOf([
      scheduleOf('daily', '0 7 * * *', { params: fromSchedule }),
      scheduleOf('broken', '0 7 * * *', {
        params: { resolve: () => Promise.reject(new Error('No such name')) },
      }),
    ]);
    expect(
      await listener.inject(contextOf(reject.resolve), { schedule: 'daily', time: '2026-11-24T07:00:00Z' }),
    ).toEqual({
      outcome: 'failed',
    });
    expect(
      await listener.inject(contextOf(reject.resolve), { schedule: 'broken', time: '2026-11-24T07:00:00Z' }),
    ).toEqual({
      outcome: 'failed',
    });
    const fail = resolverOf(() => Promise.reject(new Error('Down')));
    expect(await listener.inject(contextOf(fail.resolve), { schedule: 'daily', time: '2026-11-24T07:00:00Z' })).toEqual(
      {
        outcome: 'failed',
      },
    );
    // A fault of the store, which the run can't recover from.
    expect(
      await listener.inject(contextOf(resolverOf().resolve, true), { schedule: 'daily', time: '2026-11-24T07:00:00Z' }),
    ).toEqual({
      outcome: 'failed',
    });
  });

  it("refuses a schedule it doesn't have, a time that is not one, and a time its cron expression doesn't give", async () => {
    const { listener } = listenerOf([scheduleOf('daily', '0 7 * * *')]);
    const context = contextOf(resolverOf().resolve);
    await expect(listener.inject(context, { schedule: 'weekly', time: '2026-11-24T07:00:00Z' })).rejects.toThrow(
      "The schedule listener 'jobs' has no schedule 'weekly'. Its schedules: daily",
    );
    await expect(listener.inject(context, { schedule: 'daily', time: 'tomorrow' })).rejects.toThrow(
      "A time to handle the schedule 'daily' at must be a time in ISO 8601, not tomorrow",
    );
    await expect(listener.inject(context, { schedule: 'daily', time: 7 })).rejects.toThrow(
      'must be a time in ISO 8601',
    );
    await expect(listener.inject(context, { schedule: 'daily', time: '2026-11-24T08:00:00Z' })).rejects.toThrow(
      "The schedule 'daily' is not due at 2026-11-24T08:00:00.000Z: it is next due at 2026-11-25T07:00:00.000Z",
    );
    const { listener: empty } = listenerOf([]);
    await expect(empty.inject(context, null)).rejects.toThrow("has no schedule 'undefined'. Its schedules: none");
  });
});

describe('telemetry (OBS-003, OBS-004, OBS-011)', () => {
  // Where the listener and its schedule are written, counted from 0.
  const at = (line: number): SourceLocation => ({ file: 'index.tess', importChain: [], line, column: 3 });

  it("runs each time a schedule is due in the listener's span, which starts a trace, and its schedule's, in which its workflow runs", async () => {
    const telemetry = new RecordingTelemetry();
    const inside: (string | undefined)[] = [];
    const { calls, resolve } = resolverOf(() => {
      inside.push(telemetry.current()?.spanId);
      return Promise.resolve('done');
    });
    const { listener } = listenerOf([scheduleOf('nightly', '0 1 * * *', { source: at(12) })], {
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
      source: at(10),
    });
    await listener.start(contextOf(resolve));
    // A run started inside another span still starts a trace of its own.
    await telemetry.handle('Test').span('outer', {}, () => jest.advanceTimersByTimeAsync(60_000));
    expect(calls).toHaveLength(1);

    const [run] = telemetry.named('ScheduleListener(jobs)');
    expect(run).toEqual(
      expect.objectContaining({
        kind: 'internal',
        parentSpanId: undefined,
        attributes: {
          'tessere.component.type': 'ScheduleListener',
          'tessere.component.id': 'jobs',
          'tessere.block.type': 'ScheduleListener',
          'tessere.block.id': 'jobs',
          'code.file.path': 'index.tess',
          'code.line.number': 11,
          'tessere.schedule.id': 'nightly',
          'tessere.session.id': 's1',
          'tessere.outcome': 'completed',
        },
        failure: undefined,
      }),
    );
    const [schedule] = telemetry.named('Schedule(nightly)');
    expect(schedule).toEqual(
      expect.objectContaining({
        kind: 'internal',
        traceId: run?.traceId,
        parentSpanId: run?.spanId,
        attributes: {
          'tessere.component.type': 'ScheduleListener',
          'tessere.component.id': 'jobs',
          'tessere.block.type': 'Schedule',
          'tessere.block.id': 'nightly',
          'code.file.path': 'index.tess',
          'code.line.number': 13,
        },
        failure: undefined,
      }),
    );
    expect(schedule?.endTime).toBeDefined();
    expect(inside).toEqual([schedule?.spanId]);
    expect(telemetry.values('tessere.listener.run.duration').map(({ attributes }) => attributes)).toEqual([
      { 'tessere.component.id': 'jobs', 'tessere.schedule.id': 'nightly', 'tessere.outcome': 'completed' },
    ]);
  });

  it('puts the session values traced names on the span, and only those (LSN-011)', async () => {
    const telemetry = new RecordingTelemetry();
    const session: IResolver = {
      resolve: (values) => Promise.resolve({ job: (values.schedule as { id: string }).id, customer: 'Ada' }),
    };
    const { listener } = listenerOf([scheduleOf('nightly', '0 1 * * *')], {
      session,
      traced: ['job'],
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.start(contextOf(resolverOf(() => Promise.resolve('done')).resolve));
    await jest.advanceTimersByTimeAsync(60_000);

    const [run] = telemetry.named('ScheduleListener(jobs)');
    expect(run?.attributes).toMatchObject({ 'tessere.session.id': 's1', 'tessere.session.job': 'nightly' });
    expect(run?.attributes).not.toHaveProperty(['tessere.session.customer']);
    // The session's attributes are the event's, on the listener's span alone.
    expect(telemetry.named('Schedule(nightly)')[0]?.attributes).not.toHaveProperty(['tessere.session.id']);
    expect(telemetry.measurements.flatMap(({ attributes }) => Object.keys(attributes))).not.toContain(
      'tessere.session.job',
    );
  });

  it("fails the listener's and the schedule's spans of a run that fails, or whose parameters are refused or can't be mapped", async () => {
    const telemetry = new RecordingTelemetry();
    const { resolve } = resolverOf((id) =>
      Promise.reject(
        id === 'send-report' ? new WorkflowParamsError('send-report', [{ message: 'day is required' }]) : new Error(),
      ),
    );
    const unmapped: IResolver = { resolve: () => Promise.reject(new Error('No day')) };
    const { listener } = listenerOf(
      [scheduleOf('nightly', '0 1 * * *'), scheduleOf('digest', '0 1 * * *', { agent: true, params: unmapped })],
      { telemetry: telemetry.handle('ScheduleListener', 'jobs') },
    );
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(60_000);
    // A listener and schedules built in code have no place in a script.
    expect(
      telemetry.spans.map(({ name, failure, attributes }) => [name, failure?.type, attributes['code.line.number']]),
    ).toEqual([
      ['ScheduleListener(jobs)', 'WORKFLOW_INVALID_PARAMS', undefined],
      ['Schedule(nightly)', 'WORKFLOW_INVALID_PARAMS', undefined],
      ['ScheduleListener(jobs)', 'Error', undefined],
      ['Schedule(digest)', 'Error', undefined],
    ]);
    const [run, schedule] = telemetry.spans;
    expect(run?.attributes['tessere.outcome']).toBe('failed');
    expect(schedule?.attributes).not.toHaveProperty(['tessere.outcome']);
  });

  it("emits its events in the listener's span, and maps the call's parameters and runs it in the schedule's", async () => {
    const telemetry = new RecordingTelemetry();
    const current = () => telemetry.current()?.spanId;
    const mapped: (string | undefined)[] = [];
    const params: IResolver = {
      resolve: () => {
        mapped.push(current());
        return Promise.resolve({ day: 'today' });
      },
    };
    const inside: (string | undefined)[] = [];
    const { resolve } = resolverOf((_id, given) => {
      inside.push(current());
      return (given as { day?: string } | undefined)?.day === 'today'
        ? Promise.resolve('done')
        : Promise.reject(new Error('Down'));
    });
    const { listener, events } = listenerOf(
      [scheduleOf('nightly', '0 1 * * *', { params }), scheduleOf('broken', '0 1 * * *')],
      {
        session: { resolve: () => Promise.reject(new Error('No session')) },
        telemetry: telemetry.handle('ScheduleListener', 'jobs'),
      },
    );
    events.current = current;
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(60_000);

    const [nightly, broken] = telemetry.named('ScheduleListener(jobs)');
    const [ownNightly] = telemetry.named('Schedule(nightly)');
    const [ownBroken] = telemetry.named('Schedule(broken)');
    expect(events.spans.filter(([, span]) => span === nightly?.spanId).map(([name]) => name)).toEqual([
      'session.unmapped',
      'run.started',
      'run.completed',
    ]);
    expect(events.spans.filter(([, span]) => span === broken?.spanId).map(([name]) => name)).toEqual([
      'session.unmapped',
      'run.started',
      'run.failed',
    ]);
    expect(events.spans).toHaveLength(6);
    expect(mapped).toEqual([ownNightly?.spanId]);
    expect(inside).toEqual([ownNightly?.spanId, ownBroken?.spanId]);
  });

  it('makes no span for a time it skips while the last run is still going, and counts it', async () => {
    const telemetry = new RecordingTelemetry();
    const running = deferred();
    const { resolve } = resolverOf(() => running.promise);
    const { listener } = listenerOf([scheduleOf('sync', '* * * * * *')], {
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(2_000);
    running.resolve('synced');
    await jest.advanceTimersByTimeAsync(0);

    expect(telemetry.spans.map(({ name }) => name)).toEqual(['ScheduleListener(jobs)', 'Schedule(sync)']);
    expect(
      telemetry.values('tessere.schedule.runs.skipped').map(({ value, attributes }) => [value, attributes]),
    ).toEqual([[1, { 'tessere.schedule.id': 'sync', 'tessere.reason': 'overlap' }]]);
  });

  it('counts the times a schedule was due while the host was suspended, which it does not run', async () => {
    const telemetry = new RecordingTelemetry();
    const { resolve } = resolverOf();
    const { listener } = listenerOf([scheduleOf('hourly', '0 * * * *')], {
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.start(contextOf(resolve));
    // As if the host were suspended from 00:59:30 until 04:30: 01:00 runs
    // late, and 02:00, 03:00 and 04:00 are missed.
    await jest.advanceTimersByTimeAsync(30_000);
    jest.setSystemTime(new Date('2026-11-22T04:30:00.000Z'));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(
      telemetry.values('tessere.schedule.runs.skipped').map(({ value, attributes }) => [value, attributes]),
    ).toEqual([[3, { 'tessere.schedule.id': 'hourly', 'tessere.reason': 'missed' }]]);
  });

  it('records no telemetry while it is off', async () => {
    // Its handles still record what they are asked for, so any span or measurement shows.
    const telemetry = new RecordingTelemetry(false);
    const running = deferred();
    const { calls, resolve } = resolverOf(() => running.promise);
    const { listener, events } = listenerOf([scheduleOf('sync', '* * * * * *')], {
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.start(contextOf(resolve));
    // One run, and a time skipped while it is still going.
    await jest.advanceTimersByTimeAsync(2_000);
    running.resolve('synced');
    await jest.advanceTimersByTimeAsync(0);

    expect(calls).toHaveLength(1);
    expect(events.names()).toEqual(['run.started', 'run.skipped', 'run.completed']);
    expect(telemetry.spans).toEqual([]);
    expect(telemetry.measurements).toEqual([]);
  });

  it('counts no missed times while telemetry is off', async () => {
    const telemetry = new RecordingTelemetry(false);
    const { resolve } = resolverOf();
    const { listener } = listenerOf([scheduleOf('hourly', '0 * * * *')], {
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.start(contextOf(resolve));
    await jest.advanceTimersByTimeAsync(30_000);
    jest.setSystemTime(new Date('2026-11-22T04:30:00.000Z'));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(telemetry.measurements).toEqual([]);
  });
});

describe('debug points (DBG-011)', () => {
  const at = (line: number) => ({ file: 'index.tess', importChain: [], line, column: 3 });
  const time = { schedule: 'daily', time: '2026-11-24T07:00:00Z' };

  function debugged(recording: RecordingDebugger, params?: IResolver) {
    const schedule = new Schedule(
      'daily',
      undefined,
      '0 7 * * *',
      undefined,
      undefined,
      undefined,
      new WorkflowCall('send-report', params, at(4)),
      undefined,
      at(3),
    );
    return listenerOf([schedule], { debug: recording.handle('ScheduleListener', 'jobs') }).listener;
  }

  it('runs each time a schedule runs in a frame at the schedule, with a point at the time and at its call', async () => {
    const recording = new RecordingDebugger();
    const listener = debugged(recording, fromSchedule);
    expect(await listener.inject(contextOf(resolverOf().resolve), time)).toEqual({
      outcome: 'completed',
      result: 'done',
    });

    expect(recording.frames).toMatchObject([
      { name: 'Schedule(daily)', source: at(3), parent: undefined, threadName: 'daily 2026-11-24T07:00:00.000Z' },
    ]);
    const schedule = {
      id: 'daily',
      cron: '0 7 * * *',
      timezone: 'UTC',
      time: '2026-11-24T07:00:00.000Z',
      date: '2026-11-24',
    };
    expect(recording.points.map(({ name, source, values }) => ({ name, source, values }))).toEqual([
      { name: 'event', source: at(3), values: { schedule } },
      {
        name: 'call',
        source: at(4),
        values: { schedule, session: { id: 's1' }, params: { time: '2026-11-24T07:00:00.000Z', day: '2026-11-24' } },
      },
    ]);
  });

  it('reports a failure at the call whose parameters can not be mapped, or are rejected', async () => {
    const recording = new RecordingDebugger();
    const unmapped = new Error('No such name');
    await debugged(recording, { resolve: () => Promise.reject(unmapped) }).inject(
      contextOf(resolverOf().resolve),
      time,
    );
    const rejected = new WorkflowParamsError('send-report', []);
    await debugged(recording, fromSchedule).inject(contextOf(resolverOf(() => Promise.reject(rejected)).resolve), time);
    // A workflow that fails reports its own failure.
    await debugged(recording, fromSchedule).inject(
      contextOf(resolverOf(() => Promise.reject(new Error('Down'))).resolve),
      time,
    );

    expect(recording.trace()).toEqual([
      'event Schedule(daily)',
      'failure Schedule(daily)',
      'event Schedule(daily)',
      'call Schedule(daily)',
      'failure Schedule(daily)',
      'event Schedule(daily)',
      'call Schedule(daily)',
    ]);
    const [mapping, rejection] = recording.named('failure');
    expect(mapping).toMatchObject({ source: at(4), error: unmapped });
    expect(rejection).toMatchObject({ source: at(4), error: rejected });
    expect(rejection?.values).toMatchObject({ params: { day: '2026-11-24' } });
  });

  it('reports nothing while debugging is off', async () => {
    const recording = new RecordingDebugger(false);
    await debugged(recording, fromSchedule).inject(contextOf(resolverOf().resolve), time);
    expect(recording.points).toEqual([]);
  });
});

// A resolver of a traced map.
function tracing(read: (context: ExecutionValues) => unknown): IResolver {
  return { resolve: (context) => Promise.resolve(read(context)) };
}

describe('detail in traces (OBS-013, OBS-014)', () => {
  const time = '2026-11-24T06:00:00Z';

  it("puts the values of the listener's map on its span, from the schedule and the session, and of a schedule's on the schedule's span", async () => {
    const telemetry = new RecordingTelemetry();
    const { listener, events } = listenerOf(
      [
        scheduleOf('daily', '0 6 * * *', {
          traced: {
            day: tracing(({ schedule }) => (schedule as ScheduleValue).date),
            sent: tracing(({ workflow }) => (workflow as { sent: boolean }).sent),
            keys: tracing((context) => Object.keys(context).sort().join(',')),
          },
        }),
      ],
      {
        session: { resolve: () => Promise.resolve({ job: 'reports' }) },
        traced: {
          job: tracing(({ session }) => (session as { job: string }).job),
          cron: tracing(({ schedule }) => (schedule as ScheduleValue).cron),
          keys: tracing((context) => Object.keys(context).sort().join(',')),
        },
        telemetry: telemetry.handle('ScheduleListener', 'jobs'),
      },
    );
    await listener.inject(contextOf(resolverOf(() => Promise.resolve({ sent: true })).resolve), {
      schedule: 'daily',
      time,
    });

    const [run] = telemetry.named('ScheduleListener(jobs)');
    expect(run?.attributes).toMatchObject({
      'tessere.traced.job': 'reports',
      'tessere.traced.cron': '0 6 * * *',
      'tessere.traced.keys': 'config,schedule,session',
    });
    // No list, so no session values but its id.
    expect(run?.attributes).not.toHaveProperty(['tessere.session.job']);
    expect(telemetry.named('Schedule(daily)')[0]?.attributes).toMatchObject({
      'tessere.traced.day': '2026-11-24',
      'tessere.traced.sent': true,
      'tessere.traced.keys': 'config,schedule,session,vars,workflow',
    });
    expect(events.emitted.map(({ name }) => name)).not.toContain('traced.failed');
  });

  it('evaluates the maps of a run that failed too, with what there is', async () => {
    const telemetry = new RecordingTelemetry();
    const { listener } = listenerOf(
      [scheduleOf('daily', '0 6 * * *', { traced: { sent: tracing(({ workflow }) => workflow === undefined) } })],
      { telemetry: telemetry.handle('ScheduleListener', 'jobs') },
    );
    const reply = await listener.inject(contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve), {
      schedule: 'daily',
      time,
    });
    expect(reply.outcome).toBe('failed');
    expect(telemetry.named('Schedule(daily)')[0]?.attributes['tessere.traced.sent']).toBe(true);
  });

  it('records nothing for a value that fails, fails nothing, and reports it once for each block and name', async () => {
    const telemetry = new RecordingTelemetry();
    const failing = tracing(() => {
      throw new Error('no such value');
    });
    const { listener, events } = listenerOf([scheduleOf('daily', '0 6 * * *', { traced: { day: failing } })], {
      traced: { job: failing },
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    for (let count = 0; count < 2; count += 1) {
      const reply = await listener.inject(contextOf(resolverOf().resolve), { schedule: 'daily', time });
      expect(reply.outcome).toBe('completed');
    }

    // Its data is built only if the event is written.
    const failed = events.emitted.filter(({ name }) => name === 'traced.failed');
    expect(failed.map(({ data }) => (data as unknown as () => unknown)())).toEqual([
      { block: 'Schedule(daily)', name: 'day', error: { message: 'no such value' } },
      { block: 'ScheduleListener(jobs)', name: 'job', error: { message: 'no such value' } },
    ]);
    expect(telemetry.values('tessere.traced.failures')).toHaveLength(4);
    expect(telemetry.spans.every(({ failure }) => failure === undefined)).toBe(true);
  });

  it('evaluates no map while telemetry is off (OBS-006)', async () => {
    const telemetry = new RecordingTelemetry(false);
    let evaluated = 0;
    const counting = tracing(() => {
      evaluated += 1;
      return 1;
    });
    const { listener } = listenerOf([scheduleOf('daily', '0 6 * * *', { traced: { day: counting } })], {
      traced: { job: counting },
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.inject(contextOf(resolverOf().resolve), { schedule: 'daily', time });
    expect(evaluated).toBe(0);
    expect(telemetry.spans).toEqual([]);
  });

  it('captures nothing, since a run receives nothing from outside, and refuses nothing', async () => {
    const telemetry = new RecordingTelemetry(true, { capture: 'all', when: 'always' });
    const { listener } = listenerOf([scheduleOf('daily', '0 6 * * *')], {
      telemetry: telemetry.handle('ScheduleListener', 'jobs'),
    });
    await listener.inject(contextOf(resolverOf(() => Promise.reject(new Error('down'))).resolve), {
      schedule: 'daily',
      time,
    });
    expect(telemetry.captureCalls).toBe(0);
    expect(telemetry.spans.some(({ refused }) => refused)).toBe(false);
  });
});
