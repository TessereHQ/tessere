import type {
  BlockSpan,
  Config,
  Execution,
  ICounter,
  IDebugger,
  IEventEmitter,
  IHistogram,
  IInjectable,
  IListener,
  ILogger,
  IResolver,
  ISpan,
  ITelemetry,
  ListenerContext,
  SourceLocation,
  TracedBlock,
  WorkflowRequest,
  WorkflowResult,
} from '@tessere/core';
import {
  blockSpan,
  debugName,
  NOOP_DEBUGGER,
  NOOP_SPAN,
  NOOP_TELEMETRY,
  sessionAttributes,
  TracedMaps,
  WorkflowParamsError,
} from '@tessere/core';
import { calledMask, callees } from '@tessere/schema';
import type { Callees } from '@tessere/schema';
import type { Schedule } from './Schedule';
import { checkTimezone } from './Timetable';
import type { Timetable } from './Timetable';
import type { WorkflowCall } from './WorkflowCall';

/** A `ScheduleListener`'s `Config`. */
export type ScheduleListenerConfig = Config & {
  /**
   * The time zone of the schedules that name none, of the IANA database, such
   * as `Europe/Amsterdam`. `UTC` if not given.
   */
  timezone?: string;
  /** Milliseconds to let runs in flight finish when the service stops. 10000 if not given. */
  drainTimeout?: number;
};

/** What a schedule listener may take besides its id and what is injected. */
export type ScheduleListenerOptions = {
  description?: string | undefined;
  /** Whether any of its schedules is due. Undefined for true. */
  enabled?: boolean | undefined;
  /** Undefined for the defaults. */
  config?: ScheduleListenerConfig | undefined;
  /** The `Session` block: the session's attributes, from `schedule` (EXC-004). Undefined for none. */
  session?: IResolver | undefined;
  /**
   * What also goes on the span of each run (LSN-011, OBS-013): a list of the
   * names of the session's values, each as `tessere.session.<name>`, beside
   * its id; or a map of values, by name, each as `tessere.traced.<name>`,
   * resolved once the run has ended, from `schedule` and `session`.
   * Undefined for none.
   */
  traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /**
   * The listener's `$telemetry`: for each run, a span of the listener's
   * that starts a trace, with its schedule's inside it, and the durations of
   * runs (OBS-003, OBS-004, OBS-011). Undefined to record nothing.
   */
  telemetry?: ITelemetry | undefined;
  /**
   * The listener's `$debug`: in debug mode, each time a schedule runs is a
   * frame, at the schedule, with a point at the time, at its call, and at a
   * failure of the script before the run starts (DBG-011). Undefined to
   * report nothing.
   */
  debug?: IDebugger | undefined;
  /**
   * Where the listener is written (`$source`), which its spans give as
   * `code.file.path` and `code.line.number` (OBS-011). Undefined for a
   * listener built in code.
   */
  source?: SourceLocation | undefined;
};

/**
 * A schedule as expressions read it, as `schedule`, in the execution of a
 * time it is due.
 */
export type ScheduleValue = {
  /** The schedule's id. */
  readonly id: string;
  /** Its cron expression. */
  readonly cron: string;
  /** The time zone it is read in. */
  readonly timezone: string;
  /** When the run was due, ISO 8601 in UTC, such as `2026-11-23T06:00:00.000Z`. */
  readonly time: string;
  /** The day the run was due, in the schedule's time zone, as `YYYY-MM-DD`. */
  readonly date: string;
};

/** The events a schedule listener emits. */
export type ScheduleListenerEvent =
  'session.unmapped' | 'run.started' | 'run.completed' | 'run.skipped' | 'run.failed' | 'traced.failed';

const DEFAULT_TIMEZONE = 'UTC';
const DEFAULT_DRAIN_TIMEOUT = 10_000;
// The longest the listener waits before it reads the clock again, so that a
// wait longer than Node's timers allow, about 24.8 days, still works, and a
// change of the system clock delays a run by at most this long.
const MAX_WAIT = 60_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: ScheduleListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// What the debug points of a run expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

// A schedule, as the listener waits for it.
type Entry = {
  readonly schedule: Schedule;
  readonly timetable: Timetable;
  // When it is due next. Undefined while the listener is stopped, and when it
  // is never due again.
  due: Date | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  // How many of its runs are going.
  running: number;
  // The name and attributes of its spans, built the first time telemetry
  // records one, and kept: they are the same for every run (OBS-011).
  named: BlockSpan | undefined;
};

/**
 * How one time a schedule was due ended, as `inject` gives it: as its
 * run.completed, run.failed or run.skipped event says, with the result of its
 * workflow or agent for one that completed.
 */
export type ScheduleReply = {
  outcome: 'completed' | 'failed' | 'skipped';
  result?: WorkflowResult;
};

/**
 * Starts workflows and agents on a timetable of cron expressions (LSN-006):
 * the script type `ScheduleListener`. Each time one of its schedules is due is
 * handled in an execution of its own (LSN-007), with the schedule as
 * `schedule`, which runs the schedule's workflow or agent. Nothing waits for
 * an answer, so how each run ended is an event.
 */
export class ScheduleListener implements IListener, IInjectable {
  private readonly enabled: boolean;
  private readonly timezone: string;
  private readonly durations: IHistogram;
  private readonly skipped: ICounter;
  private entries: Entry[] = [];
  // What the listener was started with. Undefined while it is stopped.
  private started: ListenerContext | undefined;
  // The times being handled, for `stop` to wait for.
  private readonly inFlight = new Set<Promise<void>>();
  private readonly description: string | undefined;
  private readonly config: ScheduleListenerConfig | undefined;
  private readonly session: IResolver | undefined;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly traced: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its schedules (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly source: SourceLocation | undefined;
  // The name and attributes of its spans, built the first time telemetry
  // records one, and kept: they are the same for every run (OBS-011).
  private named: BlockSpan | undefined;

  /**
   * @param logger The system log, for starting and stopping, and for faults
   *   the script did not cause.
   * @throws Error if the config's time zone is not one.
   */
  constructor(
    private readonly id: string,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<ScheduleListenerEvent>,
    options: ScheduleListenerOptions = {},
  ) {
    this.description = options.description;
    this.enabled = options.enabled ?? true;
    this.config = options.config;
    this.session = options.session;
    this.traced = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.source = options.source;
    this.timezone = this.config?.timezone ?? DEFAULT_TIMEZONE;
    checkTimezone(this.timezone);
    const { telemetry } = this;
    this.durations = telemetry.histogram('tessere.listener.run.duration', {
      description: 'How long the runs a listener starts take',
      duration: true,
    });
    this.skipped = telemetry.counter('tessere.schedule.runs.skipped', {
      description: 'Times a schedule was due and did not run',
      unit: '{run}',
    });
    // A run reads no headers, nor anything else from outside: a schedule's
    // map masks only what the Result of the workflow or agent it calls marks
    // sensitive. What a span must not hold, the script's secrets, the engine
    // masks.
    this.tracedMaps = new TracedMaps(telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      mask: (resolver, block) => (block.called === undefined ? undefined : calledMask(resolver, block.called)),
    });
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return 'ScheduleListener';
  }

  getConfig(): ScheduleListenerConfig {
    return this.config ?? {};
  }

  /** Sets the schedules, each read in its own time zone, or else the listener's. */
  setSchedules(schedules: readonly Schedule[] | undefined): void {
    this.entries = (schedules ?? []).map((schedule) => ({
      schedule,
      timetable: schedule.timetable(this.timezone),
      due: undefined,
      timer: undefined,
      running: 0,
      named: undefined,
    }));
  }

  /**
   * Starts waiting for the times its schedules are due (LSN-001), and
   * resolves at once.
   *
   * @throws Error if the listener is already started, or two of its
   *   schedules have the same id.
   */
  start(context: ListenerContext): Promise<void> {
    if (this.started !== undefined) {
      return Promise.reject(new Error(`The schedule listener '${this.id}' is already started`));
    }
    const ids = new Set<string>();
    for (const { schedule } of this.entries) {
      const id = schedule.getId();
      if (ids.has(id)) {
        return Promise.reject(new Error(`The schedule listener '${this.id}' has two schedules with the id '${id}'`));
      }
      ids.add(id);
    }
    this.started = context;
    if (!this.enabled) {
      this.logger.info('The schedule listener is disabled, so none of its schedules is due', { listener: this.id });
      return Promise.resolve();
    }

    const now = new Date();
    for (const entry of this.entries) {
      if (entry.schedule.isEnabled()) {
        entry.due = entry.timetable.next(now);
        this.arm(entry);
      }
    }
    this.logger.info('The schedule listener started', {
      listener: this.id,
      schedules: this.entries.map(({ schedule, timetable, due }) => ({
        id: schedule.getId(),
        cron: schedule.getCron(),
        timezone: timetable.timezone,
        ...(schedule.isEnabled() ? { next: due?.toISOString() } : { enabled: false }),
      })),
    });
    return Promise.resolve();
  }

  /**
   * Stops waiting for its schedules, and lets the runs in flight finish
   * (LSN-002), for up to the drain timeout.
   */
  async stop(): Promise<void> {
    if (this.started === undefined) {
      return;
    }
    this.started = undefined;
    for (const entry of this.entries) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
      entry.due = undefined;
    }
    await this.drain();
    this.logger.info('The schedule listener stopped', { listener: this.id });
  }

  // Waits for the next time the schedule is due, at most MAX_WAIT at a time.
  private arm(entry: Entry): void {
    if (entry.due === undefined) {
      return;
    }
    const wait = Math.min(Math.max(entry.due.getTime() - Date.now(), 0), MAX_WAIT);
    entry.timer = setTimeout(() => {
      this.wake(entry);
    }, wait);
  }

  // Handles the time the schedule is due, if it has come, and waits for the
  // next. A wake-up before the time, such as after the clock was set back,
  // only waits again, so that a run never starts early. The next time is
  // the first after now, so that a run that starts late, such as after the
  // host was suspended, runs once, and the times missed meanwhile are not run.
  private wake(entry: Entry): void {
    entry.timer = undefined;
    const context = this.started;
    const due = entry.due;
    if (context === undefined || due === undefined) {
      return;
    }
    const now = Date.now();
    if (now >= due.getTime()) {
      entry.due = entry.timetable.next(new Date(now));
      this.missed(entry, due, now);
      this.occur(context, entry, due, now - due.getTime());
    }
    this.arm(entry);
  }

  // Counts the times a schedule was due between one that runs late and now,
  // which don't run, such as while the host was suspended. Telemetry is the
  // only one told, so they are counted only while it records.
  private missed(entry: Entry, due: Date, now: number): void {
    if (!this.telemetry.enabled) {
      return;
    }
    let missed = 0;
    // A limit, for a schedule that is due every second after a long pause.
    for (let time = entry.timetable.next(due); time !== undefined && time.getTime() <= now && missed < 100_000;) {
      missed += 1;
      time = entry.timetable.next(time);
    }
    if (missed > 0) {
      this.skipped.add(missed, { 'tessere.schedule.id': entry.schedule.getId(), 'tessere.reason': 'missed' });
    }
  }

  // Handles one time the schedule is due. Whether it is skipped, because its
  // last run is still going, is decided here and at once, so that two times
  // due close together can't both find the schedule idle.
  private occur(context: ListenerContext, entry: Entry, due: Date, delay: number): void {
    const skip = entry.running > 0 && entry.schedule.getOverlap() === 'skip';
    if (!skip) {
      entry.running += 1;
    }
    const handled = this.handle(context, entry, due, delay, skip)
      .then(() => undefined)
      .catch((error: unknown) => {
        // No execution could be started for it, so only the operator is told.
        this.failedUnexpectedly(entry.schedule.getId(), error);
      })
      .finally(() => {
        if (!skip) {
          entry.running -= 1;
        }
      });
    this.inFlight.add(handled);
    void handled.then(() => this.inFlight.delete(handled));
  }

  // Handles one time a schedule is due in an execution of its own (LSN-007),
  // with the schedule as `schedule`, and whose session the runtime gives
  // from the session mapping (EXC-004). A mapping that fails doesn't fail the
  // run: the listener reports it first. Each time ends in exactly one of
  // run.completed, run.failed and run.skipped.
  private async handle(
    context: ListenerContext,
    entry: Entry,
    due: Date,
    delay: number,
    skip: boolean,
  ): Promise<ScheduleReply> {
    const { schedule, timetable } = entry;
    const value: ScheduleValue = {
      id: schedule.getId(),
      cron: schedule.getCron(),
      timezone: timetable.timezone,
      time: due.toISOString(),
      date: timetable.dateOf(due),
    };
    return context.execute({ values: { schedule: value }, session: this.session }, async (execution) => {
      if (skip) {
        if (execution.sessionError !== undefined) {
          this.events.emit('session.unmapped', { schedule: value.id, error: execution.sessionError });
        }
        this.events.emit('run.skipped', { schedule: value.id, time: value.time });
        if (this.telemetry.enabled) {
          this.skipped.add(1, { 'tessere.schedule.id': value.id, 'tessere.reason': 'overlap' });
        }
        return { outcome: 'skipped' };
      }
      // Each run is in the listener's span, which starts a trace of its own,
      // since nothing calls it (OBS-003), and in which the listener emits
      // its events; and in its schedule's inside it, which holds the mapping
      // of its call's parameters and the span of the run of what it calls
      // (OBS-011). While telemetry is off, nothing is built for it (OBS-006).
      const on = this.telemetry.enabled;
      let span: ISpan = NOOP_SPAN;
      let scheduled: ISpan = NOOP_SPAN;
      if (on) {
        const listener = (this.named ??= blockSpan(this.getType(), this.id, { source: this.source }));
        span = this.telemetry.startSpan(listener.name, {
          root: true,
          attributes: {
            ...listener.attributes,
            'tessere.schedule.id': value.id,
            ...sessionAttributes(execution.session, this.traced),
          },
        });
        const named = (entry.named ??= blockSpan('Schedule', value.id, { source: schedule.getSource() }));
        scheduled = span.run(() => this.telemetry.startSpan(named.name, { attributes: named.attributes }));
      }
      // A run that fails fails both: the schedule is a route to its
      // listener, and a route's span mirrors its event's (OBS-011).
      const fail = (error: unknown): void => {
        scheduled.fail(error);
        span.fail(error);
      };
      const start = performance.now();
      // A time the schedule runs is a debug frame of its own, at the
      // schedule, the first of its execution, on a thread named after the
      // schedule and the time, from a point that exposes them (DBG-011).
      const source = schedule.getSource();
      const frame = { name: debugName('Schedule', value.id), thread: `${value.id} ${value.time}`, source };
      const reply = await span.run(() =>
        this.debug.frame(frame, async (): Promise<ScheduleReply> => {
          if (execution.sessionError !== undefined) {
            this.events.emit('session.unmapped', { schedule: value.id, error: execution.sessionError });
          }
          if (this.debug.enabled) {
            await this.debug.point({ name: 'event', source, values: { schedule: value } });
          }
          const call = schedule.getCall();
          const fields = { schedule: value.id, [call.kind]: call.getWorkflowId(), time: value.time };
          try {
            return await this.run(context, call, execution, fields, delay, scheduled, fail);
          } catch (error) {
            fail(error);
            this.failedUnexpectedly(value.id, error);
            this.events.emit('run.failed', { ...fields, reason: 'internal' });
            return { outcome: 'failed' };
          }
        }),
      );
      if (on) {
        span.setAttributes({ 'tessere.outcome': reply.outcome });
        this.durations.record(since(start), {
          'tessere.component.id': this.id,
          'tessere.schedule.id': value.id,
          'tessere.outcome': reply.outcome,
        });
        await this.trace(entry, span, scheduled, execution, value);
      }
      scheduled.end();
      span.end();
      return reply;
    });
  }

  // Gives the spans of a run the values of the traced maps (OBS-013), once
  // the run has ended, before the spans end: the schedule's, in the scope of
  // its call, `schedule`, `session` and `config`, with `workflow` or `agent`,
  // the result of what it called, once it has one, and `vars` undefined, as
  // no scope of `traced` has it; and the listener's, with `schedule`,
  // `session` and `config`. Nothing is evaluated for a span that isn't
  // recording.
  private async trace(
    entry: Entry,
    span: ISpan,
    scheduled: ISpan,
    execution: Execution,
    value: ScheduleValue,
  ): Promise<void> {
    const { schedule } = entry;
    const map = schedule.getTraced();
    if (map !== undefined) {
      const named = entry.named ?? blockSpan('Schedule', value.id);
      await this.tracedMaps.record(
        scheduled,
        {
          key: schedule,
          type: 'Schedule',
          id: value.id,
          name: named.name,
          traced: map,
          called: callees([schedule.getCall()]),
        },
        { ...execution.values(), vars: undefined },
      );
    }
    if (this.tracedMap !== undefined) {
      const named = this.named ?? blockSpan(this.getType(), this.id);
      const { config, session } = execution.values();
      await this.tracedMaps.record(
        span,
        { key: this, type: this.getType(), id: this.id, name: named.name, traced: this.tracedMap },
        { config, session, schedule: value },
      );
    }
  }

  /**
   * Handles one time a schedule is due without being started
   * (`IInjectable`), such as one a test describes: as when it comes, in an
   * execution of its own, with the schedule's values for that time, whether
   * the listener and the schedule are enabled or not.
   *
   * @param event The `schedule`'s id, and `time`, when it is due, in ISO 8601.
   * @throws Error if the listener has no such schedule, or it is not due at
   *   that time.
   */
  async inject(context: ListenerContext, event: unknown): Promise<ScheduleReply> {
    const { schedule: id, time } = (event ?? {}) as { schedule?: unknown; time?: unknown };
    const entry = this.entries.find(({ schedule }) => schedule.getId() === id);
    if (entry === undefined) {
      const ids = this.entries.map(({ schedule }) => schedule.getId());
      throw new Error(
        `The schedule listener '${this.id}' has no schedule '${String(id)}'. Its schedules: ${ids.length === 0 ? 'none' : ids.join(', ')}`,
      );
    }
    const due = typeof time === 'string' ? new Date(time) : new Date(Number.NaN);
    if (Number.isNaN(due.getTime())) {
      throw new Error(
        `A time to handle the schedule '${String(id)}' at must be a time in ISO 8601, not ${String(time)}`,
      );
    }
    // Only a time the schedule's cron expression gives can come.
    if (entry.timetable.next(new Date(due.getTime() - 1))?.getTime() !== due.getTime()) {
      const next = entry.timetable.next(due);
      throw new Error(
        `The schedule '${String(id)}' is not due at ${due.toISOString()}${next === undefined ? '' : `: it is next due at ${next.toISOString()}`}`,
      );
    }
    return this.handle(context, entry, due, 0, false);
  }

  // Runs the schedule's call: maps its parameters, starts its workflow or
  // agent, and keeps the result as `workflow` or `agent`. An agent is a
  // workflow to the runtime, so the workflow resolver starts both.
  // Parameters come from the script and its config, never from a client, so
  // parameters that can't be mapped, or that the workflow rejects, are the
  // script's mistake, and fail the run (LSN-009). The mapping and the run
  // are the schedule's, in its span; the events are the listener's, in the
  // span current here, its own (OBS-011).
  private async run(
    context: ListenerContext,
    call: WorkflowCall,
    execution: Execution,
    fields: Readonly<Record<string, string>>,
    delay: number,
    scheduled: ISpan,
    fail: (error: unknown) => void,
  ): Promise<ScheduleReply> {
    this.events.emit('run.started', { ...fields, delay });
    const start = performance.now();
    let params: WorkflowRequest | undefined;
    try {
      params = await scheduled.run(() => call.getParams(execution.values()));
    } catch (error) {
      await this.failed(call, execution, error);
      fail(error);
      this.events.emit('run.failed', { ...fields, reason: 'mapping', error: messageOf(error) });
      return { outcome: 'failed' };
    }
    // The call's point, once its parameters are mapped (DBG-011). The run of
    // what it calls has a frame of its own.
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'call',
        source: call.getSource(),
        values: { ...executionValues(execution), params },
      });
    }

    let result: WorkflowResult;
    try {
      result = await scheduled.run(() => context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest));
    } catch (error) {
      // A run's parameters come from the script, so parameters that are
      // refused are the script's mistake, and fail the run's span too. A
      // workflow that rejects its parameters hasn't started, and reports
      // nothing, so the run's outcome says what is wrong with them, as the
      // call's failure does to a debugger.
      fail(error);
      if (error instanceof WorkflowParamsError) {
        await this.failed(call, execution, error, { params });
        this.events.emit('run.failed', { ...fields, reason: 'parameters', problems: error.problems });
        return { outcome: 'failed' };
      }
      // The workflow or agent reports its own failure, with the error
      // (WF-041).
      this.events.emit('run.failed', { ...fields, reason: call.kind, duration: since(start) });
      return { outcome: 'failed' };
    }
    execution.set(call.kind, result);
    this.events.emit('run.completed', { ...fields, duration: since(start) });
    return { outcome: 'completed', result };
  }

  // Lets the runs in flight finish, for up to the drain timeout. A run can't
  // be cancelled yet (WF-007), so the schedules of those still going are
  // only named.
  private async drain(): Promise<void> {
    if (this.inFlight.size === 0) {
      return;
    }
    const drainTimeout = this.config?.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      Promise.all(this.inFlight).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, drainTimeout);
      }),
    ]);
    clearTimeout(timer);
    if (!drained) {
      this.logger.warn('Runs were still going after the drain timeout', {
        listener: this.id,
        drainTimeout,
        schedules: this.entries.filter(({ running }) => running > 0).map(({ schedule }) => schedule.getId()),
      });
    }
  }

  // Reports a failure of the script's at a call, before the run fails
  // because of it: its parameters can't be mapped, or what it calls rejects
  // them (DBG-011). A failure of the workflow or agent is its own to report.
  private async failed(
    call: WorkflowCall,
    execution: Execution,
    error: unknown,
    values: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    if (this.debug.enabled) {
      await this.debug.point({
        name: 'failure',
        source: call.getSource(),
        values: { ...executionValues(execution), ...values },
        error,
      });
    }
  }

  // A run failed for a reason the script did not cause: the operator needs
  // the error itself (LOG-021).
  private failedUnexpectedly(schedule: string, error: unknown): void {
    this.logger.error('A scheduled run failed unexpectedly', {
      listener: this.id,
      schedule,
      error: messageOf(error),
      ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}),
    });
  }
}
