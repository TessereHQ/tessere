import { posix } from 'node:path';
import type {
  BlockSpan,
  Config,
  Execution,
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
  capture,
  captures,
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
import { Sandbox, SandboxError } from '@tessere/connector-filesystem';
import { Queue } from './Queue';
import type { ChangeKind, Watcher } from './Watcher';
import { watchFiles } from './FileWatcher';
import type { Change, IFileWatcher, FileWatcherFactory } from './FileWatcher';
import type { WorkflowCall } from './WorkflowCall';

/** A `FilesystemListener`'s `Config`. */
export type FilesystemListenerConfig = Config & {
  /**
   * The directory it watches, which nothing it sees can be outside of:
   * absolute, or relative to the working directory.
   */
  root: string;
  /** Whether to create the root when it doesn't exist. False if not given. */
  createRoot?: boolean;
  /**
   * Milliseconds a file's size must stay the same before a change to it is
   * handled, so that a file still being written isn't. 2000 if not given; 0
   * for at once.
   */
  settle?: number;
  /**
   * Milliseconds between looks at the files, for a filesystem that sends no
   * notifications, such as a share. 0, which uses them, if not given.
   */
  poll?: number;
  /** How many runs happen at the same time. 4 if not given. */
  concurrency?: number;
  /** Milliseconds to let runs in flight finish when the service stops. 10000 if not given. */
  drainTimeout?: number;
};

/** What a filesystem listener may take besides its id, its config and what is injected. */
export type FilesystemListenerOptions = {
  description?: string | undefined;
  /** Whether it watches anything. Undefined for true. */
  enabled?: boolean | undefined;
  /** The `Session` block: the session's attributes, from `file` (EXC-004). Undefined for none. */
  session?: IResolver | undefined;
  /**
   * What also goes on the span of each change (LSN-011, OBS-013): a list of
   * the names of the session's values, each as `tessere.session.<name>`,
   * beside its id; or a map of values, by name, each as
   * `tessere.traced.<name>`, resolved once the change is handled, from `file`
   * and `session`. Undefined for none.
   */
  traced?: readonly string[] | Readonly<Record<string, IResolver>> | undefined;
  /**
   * The listener's `$telemetry`: for each change it handles, a span of the
   * listener's that starts a trace, with its watcher's inside it, and the
   * durations of runs (OBS-003, OBS-004, OBS-011). Undefined to record
   * nothing.
   */
  telemetry?: ITelemetry | undefined;
  /**
   * The listener's `$debug`: in debug mode, each change a watcher handles is
   * a frame, at the watcher, with a point at the change, at its call, and at
   * a failure of the script before the run starts (DBG-011). Undefined to
   * report nothing.
   */
  debug?: IDebugger | undefined;
  /** Starts watching files, such as a test's stand-in. `watchFiles`, Chokidar's, if not given. */
  fileWatcherFactory?: FileWatcherFactory | undefined;
  /**
   * Where the listener is written (`$source`), which its spans give as
   * `code.file.path` and `code.line.number` (OBS-011). Undefined for a
   * listener built in code.
   */
  source?: SourceLocation | undefined;
};

/** A change to a file as expressions read it, as `file`, in the execution that handles it. */
export type FileValue = {
  /** The id of the watcher that handles it. */
  readonly watcher: string;
  readonly event: ChangeKind;
  /** Relative to the root, with `/` between its parts, such as `inbox/order-7.json`. */
  readonly path: string;
  /** Its name, such as `order-7.json`. */
  readonly name: string;
  /** Its directory, relative to the root: `inbox`, or `.` for the root. */
  readonly dir: string;
  /** Its extension, with the dot, such as `.json`, or empty. */
  readonly ext: string;
  /** Bytes, when the change was seen. Not given for `deleted`. */
  readonly size?: number;
  /** When it was last modified, ISO 8601 in UTC. Not given for `deleted`. */
  readonly modified?: string;
  /** When the listener saw the change, ISO 8601 in UTC. */
  readonly time: string;
};

/** The events a filesystem listener emits. */
export type FilesystemListenerEvent =
  'session.unmapped' | 'run.started' | 'run.completed' | 'run.failed' | 'traced.failed';

const DEFAULT_SETTLE = 2000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_DRAIN_TIMEOUT = 10_000;

// A change waiting to be handled, with the watcher that handles it.
type Task = { readonly watcher: Watcher; readonly file: FileValue };

// How the run of one change ended, as its run.completed or run.failed event
// says, with its workflow's or agent's result for one that completed.
type FilesystemOutcome = { outcome: 'completed' | 'failed'; result?: WorkflowResult };

/**
 * What the listener gives for a change it is given to handle (`inject`): the
 * watcher that handled it and how its run ended, with the result of its
 * workflow or agent for one that completed. Empty for a change that no
 * watcher handles.
 */
export type FilesystemReply = {
  watcher?: string;
  outcome?: 'completed' | 'failed';
  result?: WorkflowResult;
};

function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(error);
}

// Milliseconds since `start`, to a tenth.
// What the debug points of a run expose of its execution (EXC-002): its
// values, without the service's config, which the debugger shows beside them.
function executionValues(execution: Execution): Record<string, unknown> {
  return Object.fromEntries(Object.entries(execution.values()).filter(([name]) => name !== 'config'));
}

// Whether a listener's `traced` is a list of the session's names, rather
// than a map of values.
function isList(traced: FilesystemListenerOptions['traced']): traced is readonly string[] {
  return Array.isArray(traced);
}

function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

// A waiting `changed` absorbs the next `changed` of the same watcher: the
// workflow reads the file as it is when it runs.
function absorb(waiting: Task, next: Task): Task | undefined {
  return waiting.file.event === 'changed' && next.file.event === 'changed' && waiting.watcher === next.watcher
    ? next
    : undefined;
}

// Of a set of paths relative to the root, those not inside another.
function outermost(paths: readonly string[]): string[] {
  const kept: string[] = [];
  for (const path of [...new Set(paths)].sort((a, b) => a.length - b.length)) {
    if (!kept.some((outer) => outer === '.' || path.startsWith(`${outer}/`))) {
      kept.push(path);
    }
  }
  return kept.sort();
}

/**
 * Starts workflows and agents when files are created, changed or deleted in
 * a directory: the script type `FilesystemListener`. Each change that one of
 * its watchers matches is handled in an execution of its own (LSN-007), with
 * the change as `file`, which runs the watcher's workflow or agent. Nothing
 * waits for an answer, so how each run ended is an event.
 */
export class FilesystemListener implements IListener, IInjectable {
  private readonly enabled: boolean;
  private readonly durations: IHistogram;
  // The root, opened when the listener starts, so that building it touches
  // nothing, as a test builds it without starting it.
  private sandbox: Sandbox | undefined;
  private readonly settle: number;
  private readonly poll: number;
  private readonly concurrency: number;
  private readonly drainTimeout: number;
  private watchers: Watcher[] = [];
  // What the listener was started with. Undefined while it is stopped.
  private started: ListenerContext | undefined;
  private fileWatcher: IFileWatcher | undefined;
  private queue: Queue<Task> | undefined;
  private readonly description: string | undefined;
  private readonly session: IResolver | undefined;
  // What `traced` gives: the session's names, as a list, or values, as a map.
  private readonly traced: readonly string[];
  private readonly tracedMap: Readonly<Record<string, IResolver>> | undefined;
  // Evaluates the traced maps of the listener and of its watchers (OBS-013).
  private readonly tracedMaps: TracedMaps<TracedBlock & { readonly called?: Callees }>;
  private readonly telemetry: ITelemetry;
  private readonly debug: IDebugger;
  private readonly fileWatcherFactory: FileWatcherFactory;
  private readonly source: SourceLocation | undefined;
  // The names and attributes of its spans and its watchers', each built the
  // first time telemetry records it, and kept: they are the same for every
  // change (OBS-011).
  private named: BlockSpan | undefined;
  private readonly watcherSpans = new WeakMap<Watcher, BlockSpan>();

  /**
   * @param logger The system log, for starting and stopping, and for faults
   *   the script did not cause.
   * @throws Error if a number of the config is not a whole number in range.
   */
  constructor(
    private readonly id: string,
    private readonly config: FilesystemListenerConfig,
    private readonly logger: ILogger,
    private readonly events: IEventEmitter<FilesystemListenerEvent>,
    options: FilesystemListenerOptions = {},
  ) {
    this.description = options.description;
    this.session = options.session;
    this.traced = isList(options.traced) ? options.traced : [];
    this.tracedMap = isList(options.traced) ? undefined : options.traced;
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY;
    // No schema describes a change, nor does it have headers, so nothing of
    // it is masked; a watcher's map masks what the Result of the workflow or
    // agent it calls marks sensitive.
    this.tracedMaps = new TracedMaps(this.telemetry, {
      failed: (data) => {
        this.events.emit('traced.failed', data);
      },
      mask: (resolver, block) => (block.called === undefined ? undefined : calledMask(resolver, block.called)),
    });
    this.debug = options.debug ?? NOOP_DEBUGGER;
    this.fileWatcherFactory = options.fileWatcherFactory ?? watchFiles;
    this.source = options.source;
    this.durations = this.telemetry.histogram('tessere.listener.run.duration', {
      description: 'How long the runs a listener starts take',
      duration: true,
    });
    this.enabled = options.enabled ?? true;
    this.settle = this.setting('settle', DEFAULT_SETTLE, 0);
    this.poll = this.setting('poll', 0, 0);
    this.concurrency = this.setting('concurrency', DEFAULT_CONCURRENCY, 1);
    this.drainTimeout = this.setting('drainTimeout', DEFAULT_DRAIN_TIMEOUT, 0);
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getType(): string {
    return 'FilesystemListener';
  }

  getConfig(): FilesystemListenerConfig {
    return this.config;
  }

  /** Sets the watchers, in the order they match. */
  setWatchers(watchers: readonly Watcher[] | undefined): void {
    this.watchers = [...(watchers ?? [])];
  }

  /**
   * Starts watching (LSN-001), and resolves once the files there have been
   * looked at, and those its watchers take as existing are on their way,
   * except those still being written: it doesn't wait for them to settle,
   * and they follow once they have.
   *
   * @throws Error if the listener is already started, its root doesn't
   *   exist, unless it is to be created, or isn't a directory, two of its
   *   watchers have the same id, a directory it watches leads through a
   *   link, or watching cannot start.
   */
  async start(context: ListenerContext): Promise<void> {
    if (this.started !== undefined) {
      throw new Error(`The filesystem listener '${this.id}' is already started`);
    }
    const sandbox = this.openRoot();
    const ids = new Set<string>();
    for (const watcher of this.watchers) {
      if (ids.has(watcher.getId())) {
        throw new Error(`The filesystem listener '${this.id}' has two watchers with the id '${watcher.getId()}'`);
      }
      ids.add(watcher.getId());
    }
    if (!this.enabled) {
      this.started = context;
      this.logger.info('The filesystem listener is disabled, so it watches nothing', { listener: this.id });
      return;
    }

    const paths = await this.watchedPaths(sandbox);
    const queue = new Queue<Task>(this.concurrency, async (_, task) => {
      await this.handle(context, task);
    });
    this.started = context;
    this.queue = queue;
    try {
      this.fileWatcher = await this.fileWatcherFactory(
        { sandbox, paths, settle: this.settle, poll: this.poll },
        {
          change: (change) => {
            this.received(change);
          },
          error: (error) => {
            this.watchFailed(error);
          },
        },
      );
    } catch (error) {
      this.started = undefined;
      this.queue = undefined;
      throw error;
    }
    this.logger.info('The filesystem listener started', {
      listener: this.id,
      root: sandbox.root,
      watching: paths,
      watchers: this.watchers.map((watcher) => ({
        id: watcher.getId(),
        paths: watcher.getPaths(),
        on: watcher.getKinds(),
        ...(watcher.takesExisting() ? { existing: true } : {}),
        ...(watcher.isEnabled() ? {} : { enabled: false }),
      })),
    });
  }

  /**
   * Stops watching, drops the changes that haven't started, and lets the runs
   * in flight finish (LSN-002), for up to the drain timeout.
   */
  async stop(): Promise<void> {
    if (this.started === undefined) {
      return;
    }
    this.started = undefined;
    const fileWatcher = this.fileWatcher;
    this.fileWatcher = undefined;
    try {
      await fileWatcher?.close();
    } catch (error) {
      this.watchFailed(error);
    }
    const dropped = this.queue?.clear() ?? 0;
    if (dropped > 0) {
      this.logger.warn('Changes that had not started were dropped', { listener: this.id, count: dropped });
    }
    await this.drain();
    this.queue = undefined;
    this.logger.info('The filesystem listener stopped', { listener: this.id });
  }

  // Where to watch: the directory part of each pattern of the enabled
  // watchers, or a file's own path, with none inside another. One that exists
  // must not be a link, which the listener doesn't follow.
  private async watchedPaths(sandbox: Sandbox): Promise<string[]> {
    const paths = outermost(
      this.watchers.filter((watcher) => watcher.isEnabled()).flatMap((watcher) => watcher.bases()),
    );
    for (const path of paths) {
      let location;
      try {
        location = await sandbox.locate(path);
      } catch (error) {
        throw new Error(
          `The filesystem listener '${this.id}' cannot watch '${path}': ${error instanceof SandboxError ? error.message : messageOf(error)}`,
          { cause: error },
        );
      }
      if (location.exists && location.real !== sandbox.absolute(path)) {
        throw new Error(
          `The filesystem listener '${this.id}' cannot watch '${path}', which leads through a link: watch where the link points`,
        );
      }
    }
    return paths;
  }

  // The root, opened once.
  private openRoot(): Sandbox {
    this.sandbox ??= Sandbox.open(this.config.root, { create: this.config.createRoot === true });
    return this.sandbox;
  }

  // A change the file watcher saw: the first watcher that handles it decides what
  // runs. Changes to one file wait for each other.
  private received(change: Change): void {
    const queue = this.queue;
    if (this.started === undefined || queue === undefined) {
      return;
    }
    for (const task of this.tasksOf(change, new Date().toISOString())) {
      queue.add(change.path, task, absorb);
    }
  }

  // What a change starts: the first watcher that handles it, with the change
  // as `file`. None if no watcher handles it. A file there at start that
  // changed before it settled is also a `changed` that isn't `existing`, as
  // its changes after the start would have been: the first watcher that
  // handles that handles it too, unless it is the same watcher, which handles
  // it once, as `created`.
  private tasksOf(change: Change, time: string): Task[] {
    const tasks: Task[] = [];
    const first = this.watchers.find((candidate) => candidate.handles(change.kind, change.path, change.existing));
    if (first !== undefined) {
      tasks.push(this.taskOf(first, change.kind, change, time));
    }
    if (change.changedSinceStart === true) {
      const changed = this.watchers.find((candidate) => candidate.handles('changed', change.path, false));
      if (changed !== undefined && changed !== first) {
        tasks.push(this.taskOf(changed, 'changed', change, time));
      }
    }
    return tasks;
  }

  // What a change starts for a watcher, as `kind`: the change as `file`.
  private taskOf(watcher: Watcher, kind: ChangeKind, change: Change, time: string): Task {
    const name = posix.basename(change.path);
    const file: FileValue = {
      watcher: watcher.getId(),
      event: kind,
      path: change.path,
      name,
      dir: posix.dirname(change.path),
      ext: posix.extname(name),
      ...(change.size !== undefined ? { size: change.size } : {}),
      ...(change.modified !== undefined ? { modified: change.modified } : {}),
      time,
    };
    return { watcher, file };
  }

  /**
   * Handles one change without being started (`IInjectable`), such as one a
   * test describes: the first watcher that handles it, as for a change it
   * sees, runs its workflow or agent in an execution of its own, without the
   * queue and without looking at the files.
   *
   * @param event The change: its `event`, `created`, `changed` or `deleted`;
   *   its `path`, relative to the root; and, unless it was deleted, its
   *   `size` and `modified` time; and `time`, when it was seen, now if not
   *   given.
   * @returns The watcher that handled it and how its run ended, or neither,
   *   for a change no watcher handles.
   * @throws Error if the event is not a change.
   */
  async inject(context: ListenerContext, event: unknown): Promise<FilesystemReply> {
    const { event: kind, path, size, modified, time } = (event ?? {}) as Record<string, unknown>;
    if ((kind !== 'created' && kind !== 'changed' && kind !== 'deleted') || typeof path !== 'string') {
      throw new Error('A change to handle needs its event, created, changed or deleted, and its path');
    }
    const change: Change = {
      kind,
      path: posix.normalize(path),
      ...(typeof size === 'number' ? { size } : {}),
      ...(typeof modified === 'string' ? { modified } : {}),
      existing: false,
    };
    const [task] = this.tasksOf(change, typeof time === 'string' ? time : new Date().toISOString());
    if (task === undefined) {
      return {};
    }
    return { watcher: task.watcher.getId(), ...(await this.handle(context, task)) };
  }

  // Handles one change in an execution of its own (LSN-007), with the change
  // as `file`, and whose session the runtime gives from the session
  // mapping (EXC-004). A mapping that fails doesn't fail the run: the
  // listener reports it first. Each change ends in exactly one of
  // run.completed and run.failed.
  //
  // Each run is in the listener's span, which starts a trace of its own,
  // since nothing calls it (OBS-003), and in which the listener emits its
  // events; and in its watcher's inside it, which holds the mapping of its
  // call's parameters and the span of the run of what it calls (OBS-011).
  // The file's path isn't on them, a name can be personal data, unless the
  // listener's span captures `requests` and qualifies (OBS-014). Once the
  // change is handled, the spans get the values of the listener's and the
  // watcher's traced maps (OBS-013).
  private async handle(context: ListenerContext, { watcher, file }: Task): Promise<FilesystemOutcome> {
    try {
      return await context.execute({ values: { file }, session: this.session }, async (execution) => {
        // While telemetry is off, nothing is built for it (OBS-006).
        const on = this.telemetry.enabled;
        let span: ISpan = NOOP_SPAN;
        let watching: ISpan = NOOP_SPAN;
        if (on) {
          const listener = (this.named ??= blockSpan(this.getType(), this.id, { source: this.source }));
          span = this.telemetry.startSpan(listener.name, {
            root: true,
            attributes: {
              ...listener.attributes,
              'tessere.watcher.id': file.watcher,
              'tessere.file.event': file.event,
              ...sessionAttributes(execution.session, this.traced),
            },
          });
          this.capturing(span, file);
          const named = this.watcherSpan(watcher);
          watching = span.run(() => this.telemetry.startSpan(named.name, { attributes: named.attributes }));
        }
        // A run that fails fails both: the watcher is a route to its
        // listener, and a route's span mirrors its event's (OBS-011).
        const fail = (error: unknown): void => {
          watching.fail(error);
          span.fail(error);
        };
        const start = performance.now();
        // A change is a debug frame of its own, at the watcher, the first of
        // its execution, on a thread named after the change, from a point
        // that exposes it (DBG-011).
        const source = watcher.getSource();
        const frame = { name: debugName('Watcher', file.watcher), thread: `${file.event} ${file.path}`, source };
        const outcome = await span.run(() =>
          this.debug.frame(frame, async (): Promise<FilesystemOutcome> => {
            if (execution.sessionError !== undefined) {
              this.events.emit('session.unmapped', {
                watcher: file.watcher,
                path: file.path,
                error: execution.sessionError,
              });
            }
            if (this.debug.enabled) {
              await this.debug.point({ name: 'event', source, values: { file } });
            }
            const call = watcher.getCall();
            const fields = {
              watcher: file.watcher,
              event: file.event,
              path: file.path,
              [call.kind]: call.getWorkflowId(),
            };
            try {
              return await this.run(context, call, execution, fields, watching, fail);
            } catch (error) {
              fail(error);
              this.failedUnexpectedly(file, error);
              this.events.emit('run.failed', { ...fields, reason: 'internal' });
              return { outcome: 'failed' };
            }
          }),
        );
        if (on) {
          span.setAttributes({ 'tessere.outcome': outcome.outcome });
          this.durations.record(since(start), {
            'tessere.component.id': this.id,
            'tessere.watcher.id': file.watcher,
            'tessere.outcome': outcome.outcome,
          });
        }
        await this.trace(watcher, execution, file, span, watching);
        watching.end();
        span.end();
        return outcome;
      });
    } catch (error) {
      // No execution could be started for it, so only the operator is told.
      this.failedUnexpectedly(file, error);
      return { outcome: 'failed' };
    }
  }

  // Gives the listener's span the values of its traced map, from `file`, as
  // it was told, and `session`, and the watcher's span those of its own, in
  // the scope of its call, with `workflow` or `agent`, once there is one;
  // `vars` is there, undefined, as no scope of `traced` has it (OBS-013).
  // Neither is evaluated for a span that isn't recording.
  private async trace(
    watcher: Watcher,
    execution: Execution,
    file: FileValue,
    span: ISpan,
    watching: ISpan,
  ): Promise<void> {
    const map = watcher.getTraced();
    if (map !== undefined && watching.isRecording()) {
      await this.tracedMaps.record(
        watching,
        {
          key: watcher,
          type: 'Watcher',
          id: watcher.getId(),
          name: this.watcherSpan(watcher).name,
          traced: map,
          called: callees([watcher.getCall()]),
        },
        { ...execution.values(), vars: undefined },
      );
    }
    if (this.tracedMap !== undefined && span.isRecording()) {
      const named = this.named ?? blockSpan(this.getType(), this.id);
      const { config, session } = execution.values();
      await this.tracedMaps.record(
        span,
        { key: this, type: this.getType(), id: this.id, name: named.name, traced: this.tracedMap },
        { config, session, file },
      );
    }
  }

  // Gives the listener's span the change it was told about, which it
  // captures when it ends, if it qualifies (OBS-014): `file`, as the
  // watcher's expressions read it, its path among them. The file is never
  // read for it. Nothing is made, not even the function, unless the span
  // captures `requests`.
  private capturing(span: ISpan, file: FileValue): void {
    if (!captures(this.telemetry, 'requests') || !span.isRecording()) {
      return;
    }
    capture(span, 'requests', () => ({ 'tessere.file.change': file }));
  }

  // The name and attributes of a watcher's span, built once.
  private watcherSpan(watcher: Watcher): BlockSpan {
    let named = this.watcherSpans.get(watcher);
    if (named === undefined) {
      named = blockSpan('Watcher', watcher.getId(), { source: watcher.getSource() });
      this.watcherSpans.set(watcher, named);
    }
    return named;
  }

  // Runs the watcher's call: maps its parameters, starts its workflow or agent,
  // and keeps the result as `workflow` or `agent`. Parameters come from the
  // script and the change, never from a client, so parameters that can't be
  // mapped, or that the workflow rejects, are the script's mistake, and fail
  // the run (LSN-009). The mapping and the run are the watcher's, in its
  // span; the events are the listener's, in the span current here, its own
  // (OBS-011).
  private async run(
    context: ListenerContext,
    call: WorkflowCall,
    execution: Execution,
    fields: Readonly<Record<string, string>>,
    watching: ISpan,
    fail: (error: unknown) => void,
  ): Promise<FilesystemOutcome> {
    this.events.emit('run.started', fields);
    const start = performance.now();
    let params: WorkflowRequest | undefined;
    try {
      params = await watching.run(() => call.getParams(execution.values()));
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
      result = await watching.run(() => context.workflowResolver(call.getWorkflowId(), params as WorkflowRequest));
    } catch (error) {
      // A run's parameters come from the script and the change, so
      // parameters that are refused fail the run's span too. A workflow that
      // rejects its parameters hasn't started, and reports nothing, so the
      // run's outcome says what is wrong with them, as the call's failure
      // does to a debugger.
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
  // be cancelled yet (WF-007), so the files of those still going are only
  // named.
  private async drain(): Promise<void> {
    const queue = this.queue;
    if (queue === undefined || queue.runningKeys().length === 0) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      queue.settled().then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, this.drainTimeout);
      }),
    ]);
    clearTimeout(timer);
    if (!drained) {
      this.logger.warn('Runs were still going after the drain timeout', {
        listener: this.id,
        drainTimeout: this.drainTimeout,
        paths: queue.runningKeys(),
      });
    }
  }

  // Watching failed, such as when the system's limit of watched directories
  // is reached: the operator needs the error.
  private watchFailed(error: unknown): void {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    this.logger.error('The filesystem listener could not watch', {
      listener: this.id,
      error: messageOf(error),
      ...(typeof code === 'string' ? { code } : {}),
    });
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
  private failedUnexpectedly(file: FileValue, error: unknown): void {
    const stack = typeof error === 'object' && error !== null ? (error as { stack?: unknown }).stack : undefined;
    this.logger.error('A run for a file failed unexpectedly', {
      listener: this.id,
      watcher: file.watcher,
      path: file.path,
      error: messageOf(error),
      ...(typeof stack === 'string' ? { stack } : {}),
    });
  }

  private setting(
    field: 'settle' | 'poll' | 'concurrency' | 'drainTimeout',
    fallback: number,
    minimum: number,
  ): number {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
      throw new Error(`The filesystem listener's ${field} must be a whole number of ${minimum} or more`);
    }
    return value;
  }
}
