import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { resolve } from 'node:path';
import { inspect } from 'node:util';
import type {
  ComponentEvent,
  Config,
  DebugComponent,
  DebugFrame,
  DebugPoint,
  DebugService,
  IDebugger,
  IDebuggerProvider,
  IEventSubscriber,
  IExecutionContext,
  ILogger,
  SourceLocation,
} from '@tessere/core';
import { APP_LOG_LEVEL, LogLevel, parseLogLevel, ScopeKey } from '@tessere/core';
import { Breakpoints, hitTest, messageParts, NO_PLACE } from './Breakpoints';
import type { Breakpoint, HitTest, MessagePart } from './Breakpoints';
import { Evaluator } from './Evaluator';
import { encode, MessageReader } from './Protocol';
import type { Event, Message, Request, Response } from './Protocol';
import { Secrets } from './Secrets';
import { Run, stepsTo, Thread } from './Threads';
import type { Frame, Step, Stop } from './Threads';
import { plain, Variables } from './Variables';

/** The filter of the one kind of exception the session pauses at: **Failures**, off by default. */
export const FAILURES = 'failures';

/**
 * What the session tells a debugger it supports, in answer to `initialize`
 * (section 8 of the proposal).
 */
export const CAPABILITIES = Object.freeze({
  supportsConfigurationDoneRequest: true,
  supportsConditionalBreakpoints: true,
  supportsHitConditionalBreakpoints: true,
  supportsLogPoints: true,
  supportsEvaluateForHovers: true,
  supportsClipboardContext: true,
  supportsTerminateRequest: true,
  supportTerminateDebuggee: true,
  supportsExceptionInfoRequest: true,
  exceptionBreakpointFilters: [
    {
      filter: FAILURES,
      label: 'Failures',
      description: 'Pauses where a failure is first reported, before it goes on',
      default: false,
    },
  ],
});

/**
 * A folder of the debugger's machine, and the folder of the service's
 * machine that holds the same files, such as a container's.
 */
export type PathMapping = { readonly localRoot: string; readonly remoteRoot: string };

// A debugger connected to the session.
type Client = {
  readonly socket: Socket;
  seq: number;
  linesStartAt1: boolean;
  columnsStartAt1: boolean;
  initialized: boolean;
  /** Whether it launched or attached, with the token if the session has one: only then does it get events. */
  admitted: boolean;
  /** Whether it launched the service, which it then stops when it leaves. */
  launched: boolean;
  /** Whether it has set its breakpoints (`configurationDone`): only then does a point pause. */
  configured: boolean;
  mappings: readonly PathMapping[];
  /** The level from which the debug console shows the app log, unless a workflow or a step gives its own. */
  logLevel: LogLevel;
};

// What a request gives: its body, and what to do once its response is sent.
type Answer = { readonly body?: unknown; readonly after?: () => void };

type Arguments = Readonly<Record<string, unknown>>;

// A request after which the session closes the connection, such as one with
// a token that isn't the session's.
class Refusal extends Error {}

// The requests a session with a token answers before a debugger gives it.
const BEFORE_TOKEN = new Set(['initialize', 'launch', 'attach', 'disconnect']);

// Milliseconds a connection has to send its first request.
const FIRST_REQUEST_TIMEOUT = 10_000;

// An expression that names a value, which the entries of its value are read
// as entries of.
const PATH = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\d+\]|\["[^"\\]*"\])*$/;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function capitalized(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// Two tokens are compared by their digests, in constant time, so that the
// time the comparison takes says nothing about the token.
function sameToken(given: unknown, token: string): boolean {
  if (typeof given !== 'string') {
    return false;
  }
  const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest();
  return timingSafeEqual(digest(given), digest(token));
}

// A value as text: a string as it is, and anything else as JSON, indented
// for the clipboard, or else as Node.js shows it, such as a value that refers
// to itself.
function textOf(value: unknown, indent?: number): string {
  const shown = plain(value);
  // What JSON has no text for, such as undefined or a function, is given
  // as its text.
  if (typeof shown === 'string' || shown === undefined || typeof shown === 'function' || typeof shown === 'symbol') {
    return String(shown);
  }
  try {
    return JSON.stringify(shown, null, indent);
  } catch {
    return inspect(shown);
  }
}

// An optional text of a request's arguments, trimmed: undefined when empty.
function optionalText(args: Arguments, name: string): string | undefined {
  const value = args[name];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function integer(args: Arguments, name: string): number {
  const value = args[name];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`The request needs '${name}', a whole number`);
  }
  return value;
}

function optionalInteger(args: Arguments, name: string): number | undefined {
  return args[name] === undefined ? undefined : integer(args, name);
}

function mappingsOf(value: unknown): readonly PathMapping[] {
  if (value === undefined) {
    return [];
  }
  const valid = (entry: unknown): entry is PathMapping =>
    typeof entry === 'object' &&
    entry !== null &&
    typeof (entry as Partial<PathMapping>).localRoot === 'string' &&
    typeof (entry as Partial<PathMapping>).remoteRoot === 'string';
  if (!Array.isArray(value) || !value.every(valid)) {
    throw new Error('pathMappings must be a list of pairs of a localRoot and a remoteRoot');
  }
  return value;
}

// Whether a folder's path starts with a drive letter, as Windows writes it,
// whose case doesn't matter.
const DRIVE = /^[A-Za-z]:/;

/**
 * A path in a folder as the same path in another, with the other's
 * separator; undefined for a path outside the folder.
 */
export function translate(path: string, from: string, to: string): string | undefined {
  const root = withoutTrailingSeparators(from);
  const head = path.slice(0, root.length);
  const same = DRIVE.test(root) ? head.toLowerCase() === root.toLowerCase() : head === root;
  const rest = path.slice(root.length);
  if (!same || (rest !== '' && !/^[\\/]/.test(rest))) {
    return undefined;
  }
  const separator = to.includes('\\') && !to.includes('/') ? '\\' : '/';
  const parts = rest.split(/[\\/]+/).filter((part) => part !== '');
  return [withoutTrailingSeparators(to), ...parts].join(separator);
}

// A path without the separators it ends with, of either kind. Trimmed with a
// loop, since /[\\/]+$/ takes time quadratic in a run of separators that
// isn't at the end.
function withoutTrailingSeparators(path: string): string {
  let end = path.length;
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) {
    end -= 1;
  }
  return path.slice(0, end);
}

// The name of a file, from its path, whatever its separator.
function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/**
 * The debug session (DBG-012): the shared service a distribution names under
 * `debugger`, which receives the points of every component of a service in
 * debug mode, and speaks the Debug Adapter Protocol to a debugger over TCP.
 *
 * Each execution runs on a thread, named after the event that started it, and
 * a frame that runs alongside its siblings on a thread of its own. Threads
 * pause and go on by themselves: a paused thread holds its own execution and
 * no other, so the service goes on answering the events that reach no
 * breakpoint. The current frame is kept in the execution context (EXC-006),
 * so that it follows the code across `await`.
 *
 * It reads and writes the protocol's messages itself: it needs only their
 * framing, and the requests it answers.
 */
export class DebugAdapter implements IDebuggerProvider, IEventSubscriber {
  // Carried into the executions started inside a frame, so that what a
  // test's call runs, in an execution of its own, is shown in the test's
  // frame (EXC-006).
  private readonly current = new ScopeKey<Frame>('debugFrame', true);
  private readonly handle: IDebugger;
  private readonly variables: Variables;
  private readonly threads = new Map<number, Thread>();
  private readonly frames = new Map<number, { readonly thread: Thread; readonly frame: Frame }>();
  private readonly reported = new WeakSet<object>();
  private readonly sockets = new Set<Socket>();
  private readonly paths = new Map<string, string>();
  private service: DebugService | undefined;
  private log: ILogger | undefined;
  private server: Server | undefined;
  private listening: { readonly host: string; readonly port: number } | undefined;
  private client: Client | undefined;
  private requests: Promise<void> = Promise.resolve();
  // What the debug console is written, in order.
  private console: Promise<void> = Promise.resolve();
  private waiting: { resolve: () => void; reject: (error: Error) => void } | undefined;
  private stopped = false;
  private failures = false;
  private breakpoints = new Breakpoints([]);
  private evaluator: Evaluator | undefined;
  // The secrets, as last read from the service, which gives those of the
  // test that runs in a run of tests, and whose list grows as more is built.
  private masks: { readonly from: readonly string[]; readonly count: number; readonly secrets: Secrets } | undefined;
  private threadIds = 0;
  private frameIds = 0;
  private breakpointIds = 0;

  /** @param context The service's execution context, `$context`, which holds each execution's current frame. */
  constructor(private readonly context: IExecutionContext) {
    this.variables = new Variables((text) => this.secrets.mask(text));
    this.handle = Object.freeze({
      enabled: true,
      frame: <T>(frame: DebugFrame, fn: () => Promise<T>): Promise<T> => this.frame(frame, fn),
      point: (point: DebugPoint): Promise<void> => this.point(point),
      timeout: (ms: number): AbortSignal => this.timeout(ms),
    });
  }

  /** Where the session listens, once it has started: the port is the one the system chose, for port 0. */
  get address(): { readonly host: string; readonly port: number } | undefined {
    return this.listening;
  }

  /**
   * The handle of an instance. Every component reports through the same
   * session, and a point is placed by its source, not by its component.
   */
  forComponent(_component: DebugComponent): IDebugger {
    return this.handle;
  }

  /**
   * Listens for a debugger, and, with `wait`, resolves once one has set its
   * breakpoints.
   *
   * @throws Error if it can't listen, or the service stops while it waits.
   */
  async start(service: DebugService, log: ILogger): Promise<void> {
    if (this.service !== undefined || this.stopped) {
      throw new Error('A debug session starts once');
    }
    this.service = service;
    this.log = log;
    this.breakpoints = new Breakpoints(service.places);
    this.evaluator = new Evaluator(service.engines);
    const { host, port, wait } = service.options;
    const server = createServer({ noDelay: true }, (socket) => {
      this.accept(socket);
    });
    await new Promise<void>((listened, failed) => {
      const refused = (error: Error) => {
        failed(new Error(`The debug session can't listen on ${host}:${port}: ${error.message}`));
      };
      server.once('error', refused);
      server.listen(port, host, () => {
        server.off('error', refused);
        listened();
      });
    });
    server.on('error', (error) => {
      log.error('The debug session failed', { error: error.message });
    });
    this.server = server;
    const address = { host, port: (server.address() as AddressInfo).port };
    this.listening = address;
    if (!wait || this.client?.configured === true) {
      log.info(`The debug session listens on ${host}:${address.port}`, address);
      return;
    }
    log.info(`Waiting for a debugger on ${host}:${address.port}`, address);
    await new Promise<void>((resolveWait, rejectWait) => {
      this.waiting = { resolve: resolveWait, reject: rejectWait };
    });
  }

  /**
   * Lets every paused thread go on, tells the debugger that the session has
   * ended, and stops listening.
   */
  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.waiting?.reject(new Error('The service stopped before a debugger set its breakpoints'));
    this.waiting = undefined;
    this.release();
    const { client } = this;
    this.client = undefined;
    if (client?.admitted === true) {
      this.send(client, { type: 'event', event: 'terminated' });
    }
    for (const socket of this.sockets) {
      socket.end(() => socket.destroy());
    }
    const { server } = this;
    this.server = undefined;
    if (server !== undefined) {
      await new Promise<void>((closed) => {
        server.close(() => {
          closed();
        });
      });
    }
  }

  // The service's config, which the debugger shows beside every point.
  private get config(): Config {
    return this.service?.config ?? {};
  }

  // The values of the service's secrets, read when they are needed, since a
  // run of tests gives those of the test that runs, and more are read as
  // more is built.
  private get secrets(): Secrets {
    const from = this.service?.secrets ?? [];
    if (this.masks?.from !== from || this.masks.count !== from.length) {
      this.masks = { from, count: from.length, secrets: new Secrets(from) };
    }
    return this.masks.secrets;
  }

  // Runs `fn` in a frame held by the current one, on its thread, or on a
  // thread of its own for the first frame of an execution or a concurrent one.
  private async frame<T>(definition: DebugFrame, fn: () => Promise<T>): Promise<T> {
    const parent = this.context.get(this.current);
    const starts = parent === undefined || definition.concurrent === true || !this.threads.has(parent.thread.id);
    const thread = starts ? this.startThread(definition, parent) : parent.thread;
    const frame: Frame = { name: definition.name, source: definition.source, parent, thread, reached: undefined };
    try {
      return await this.context.withValue(this.current, frame, fn);
    } finally {
      if (starts) {
        this.endThread(thread, frame);
      }
    }
  }

  private startThread(definition: DebugFrame, parent: Frame | undefined): Thread {
    const name =
      parent === undefined ? (definition.thread ?? definition.name) : `${parent.thread.name} › ${definition.name}`;
    const thread = new Thread(++this.threadIds, name, parent?.thread, parent?.thread.run ?? new Run());
    // Stepping into a frame that runs alongside its siblings pauses at its
    // first point too, on its thread.
    if (parent?.thread.step?.mode === 'into') {
      thread.step = { mode: 'into', from: undefined };
    }
    this.threads.set(thread.id, thread);
    this.event('thread', { reason: 'started', threadId: thread.id });
    return thread;
  }

  private endThread(thread: Thread, first: Frame): void {
    this.threads.delete(thread.id);
    this.forget(thread);
    if (thread.parent === undefined) {
      thread.run.end();
    }
    // A step the thread hadn't finished goes on in the thread that started
    // it, from the frame that held its first, unless that one steps itself.
    const { step, parent } = thread;
    if (step !== undefined && parent !== undefined && this.threads.has(parent.id) && parent.step === undefined) {
      parent.step = step.mode === 'into' ? { mode: 'into', from: undefined } : { mode: 'over', from: first.parent };
    }
    this.event('thread', { reason: 'exited', threadId: thread.id });
  }

  // Keeps the point as its frame's last, and pauses there if the debugger
  // asks to. It never rejects: a failure of the session's own is logged.
  private async point(point: DebugPoint): Promise<void> {
    try {
      const frame = this.context.get(this.current);
      if (frame === undefined) {
        return;
      }
      const { error } = point;
      const values = error === undefined ? point.values : { ...point.values, error: plain(error) };
      frame.reached = { point, values };
      const first = error !== undefined && this.firstReport(error);
      if (this.client?.configured !== true || this.stopped || !this.threads.has(frame.thread.id)) {
        return;
      }
      const stop = await this.stopAt(frame, point, values, first);
      if (stop !== undefined) {
        await this.pause(frame, stop, error);
      }
    } catch (failure) {
      this.log?.error('The debug session failed at a debug point', { error: messageOf(failure) });
    }
  }

  // Whether a failure is reported for the first time: the points that pass it
  // on don't pause for it again.
  private firstReport(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return true;
    }
    if (this.reported.has(error)) {
      return false;
    }
    this.reported.add(error);
    return true;
  }

  // Why a thread pauses at a point, if it does: a failure, while Failures is
  // on; a pause the debugger asked for; a step; or a breakpoint, which a
  // point that reports a failure doesn't pause at. The breakpoints at the
  // point's place count it, and their logpoints write, whatever else pauses
  // there.
  private async stopAt(
    frame: Frame,
    point: DebugPoint,
    values: Readonly<Record<string, unknown>>,
    first: boolean,
  ): Promise<Stop | undefined> {
    const { thread } = frame;
    const hit =
      point.error === undefined && point.source !== undefined
        ? await this.breakpointsAt(point.source, values)
        : undefined;
    if (point.error !== undefined && first && this.failures) {
      return { reason: 'exception', description: 'Paused on a failure', text: messageOf(point.error) };
    }
    const noted = (reason: Stop['reason']): Stop => ({
      reason,
      ...(point.note === undefined ? {} : { description: `Paused on ${reason} (${point.note})` }),
      ...(point.error === undefined ? {} : { text: messageOf(point.error) }),
    });
    if (thread.pauseRequested) {
      return noted('pause');
    }
    if (thread.step !== undefined && stepsTo(thread.step, frame)) {
      return noted('step');
    }
    if (hit === undefined) {
      return undefined;
    }
    return hit.failed === undefined
      ? { ...noted('breakpoint'), hitBreakpointIds: hit.ids }
      : { reason: 'breakpoint', description: hit.failed, text: hit.failed, hitBreakpointIds: hit.ids };
  }

  // The breakpoints that pause at a place, for the values of a point there:
  // those whose condition holds, or that have none, and whose hit count
  // holds, or that have none; and those whose condition fails, so that the
  // author sees why. A logpoint writes its message instead, or, when its
  // condition fails, why.
  private async breakpointsAt(
    source: SourceLocation,
    values: Readonly<Record<string, unknown>>,
  ): Promise<{ ids: number[]; failed?: string } | undefined> {
    if (source.file === null) {
      return undefined;
    }
    const file = this.servicePath(source.file);
    if (!this.breakpoints.inFile(file)) {
      return undefined;
    }
    const ids: number[] = [];
    let failed: string | undefined;
    for (const { id, condition, hits, message } of this.breakpoints.at(file, source.line)) {
      if (condition !== undefined) {
        let holds: boolean;
        try {
          holds = Boolean(await this.evaluate(condition, values));
        } catch (error) {
          if (message === undefined) {
            ids.push(id);
            failed = `Paused: the breakpoint's condition failed: ${messageOf(error)}`;
          } else {
            this.write(`The logpoint's condition failed: ${messageOf(error)}`, 'stderr', source);
          }
          continue;
        }
        if (!holds) {
          continue;
        }
      }
      // Reached once its condition holds: a hit count counts those times.
      const count = this.breakpoints.hit(id);
      if (hits !== undefined && !hits(count)) {
        continue;
      }
      if (message === undefined) {
        ids.push(id);
      } else {
        this.write(await this.logged(message, values), 'stdout', source);
      }
    }
    return ids.length === 0 ? undefined : { ids, ...(failed === undefined ? {} : { failed }) };
  }

  // A logpoint's message, with each expression's value in its place, or the
  // error of one that fails.
  private async logged(message: readonly MessagePart[], values: Readonly<Record<string, unknown>>): Promise<string> {
    let text = '';
    for (const part of message) {
      if (typeof part === 'string') {
        text += part;
        continue;
      }
      try {
        text += textOf(await this.evaluate(part.expression, values));
      } catch (error) {
        text += `<error: ${messageOf(error)}>`;
      }
    }
    return text;
  }

  // Pauses a thread at a point, until the debugger lets it go on.
  private pause(frame: Frame, stop: Stop, error: unknown): Promise<void> {
    const { thread } = frame;
    // The debugger may have left while a condition was evaluated, and a
    // point reported while its thread is paused, by code that runs beside
    // it, doesn't pause.
    if (this.client?.configured !== true || this.stopped || thread.paused !== undefined) {
      return Promise.resolve();
    }
    thread.step = undefined;
    thread.pauseRequested = false;
    return new Promise((resume) => {
      thread.paused = { frame, stop, error, resume };
      thread.run.pause();
      this.event('stopped', {
        reason: stop.reason,
        threadId: thread.id,
        allThreadsStopped: false,
        ...(stop.description === undefined ? {} : { description: stop.description }),
        ...(stop.text === undefined ? {} : { text: stop.text }),
        ...(stop.hitBreakpointIds === undefined ? {} : { hitBreakpointIds: stop.hitBreakpointIds }),
      });
    });
  }

  // Lets a paused thread go on.
  private resume(thread: Thread): void {
    const { paused } = thread;
    if (paused === undefined) {
      return;
    }
    thread.paused = undefined;
    this.forget(thread);
    thread.run.resume();
    paused.resume();
  }

  // Forgets the ids of a thread's frames and variables, which hold only while
  // it is paused.
  private forget(thread: Thread): void {
    for (const id of thread.frameIds.values()) {
      this.frames.delete(id);
    }
    thread.frameIds.clear();
    this.variables.release(thread.id);
  }

  // Forgets what a debugger set, and lets every paused thread go on, for a
  // debugger that leaves and a session that stops.
  private release(): void {
    this.breakpoints.clear();
    this.failures = false;
    for (const thread of this.threads.values()) {
      thread.step = undefined;
      thread.pauseRequested = false;
      this.resume(thread);
    }
    this.variables.clear();
  }

  private timeout(ms: number): AbortSignal {
    const frame = this.context.get(this.current);
    return frame === undefined ? AbortSignal.timeout(ms) : frame.thread.run.timeout(ms);
  }

  // An expression's value, against what a point exposed, and `config`.
  private async evaluate(expression: string, values: Readonly<Record<string, unknown>>): Promise<unknown> {
    if (this.evaluator === undefined) {
      throw new Error('The debug session has not started');
    }
    return this.evaluator.evaluate(expression, { config: this.config, ...values });
  }

  // A file of a place, as an absolute path of the service's machine.
  private servicePath(file: string): string {
    let path = this.paths.get(file);
    if (path === undefined) {
      path = resolve(file);
      this.paths.set(file, path);
    }
    return path;
  }

  // A debugger's path as a path of the service's machine.
  private toService(client: Client, path: string): string {
    for (const { localRoot, remoteRoot } of client.mappings) {
      const mapped = translate(path, localRoot, remoteRoot);
      if (mapped !== undefined) {
        return resolve(mapped);
      }
    }
    return resolve(path);
  }

  // A path of the service's machine as the debugger's.
  private toClient(client: Client, path: string): string {
    for (const { localRoot, remoteRoot } of client.mappings) {
      const mapped = translate(path, remoteRoot, localRoot);
      if (mapped !== undefined) {
        return mapped;
      }
    }
    return path;
  }

  // A connection: the debugger, or one too many.
  // A connection becomes the debugger with its first request, while no other
  // is connected: one that asks nothing, such as a check that the port
  // listens, takes nothing. Any other is refused at its first request.
  private accept(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => {
      socket.destroy();
    });
    socket.on('close', () => {
      this.sockets.delete(socket);
    });
    // A connection that asks nothing for a while is closed.
    socket.setTimeout(FIRST_REQUEST_TIMEOUT, () => socket.destroy());
    const reader = new MessageReader();
    let client: Client | undefined;
    let refused = false;
    socket.on('data', (chunk: Buffer) => {
      if (refused) {
        return;
      }
      let messages: Message[];
      try {
        messages = reader.push(chunk);
      } catch (error) {
        this.log?.warn('A debugger sent what is not the Debug Adapter Protocol, and was disconnected', {
          error: messageOf(error),
        });
        socket.destroy();
        return;
      }
      for (const message of messages) {
        if (message.type !== 'request') {
          continue;
        }
        if (client === undefined) {
          if (this.client !== undefined || this.stopped) {
            refused = true;
            this.refuse(socket, message);
            return;
          }
          client = this.connected(socket);
        }
        // One at a time, in order. A request that fails unexpectedly, such
        // as an answer that can't be written, mustn't stop the rest.
        const from = client;
        this.requests = this.requests
          .then(() => this.received(from, message))
          .catch((error: unknown) => {
            this.log?.error('The debug session failed to answer a request', {
              command: message.command,
              error: messageOf(error),
            });
          });
      }
    });
    socket.on('close', () => {
      if (client !== undefined) {
        this.left(client);
      }
    });
  }

  // The connection that is the debugger from now on.
  private connected(socket: Socket): Client {
    socket.setTimeout(0);
    const client: Client = {
      socket,
      seq: 0,
      linesStartAt1: true,
      columnsStartAt1: true,
      initialized: false,
      admitted: false,
      launched: false,
      configured: false,
      mappings: [],
      logLevel: LogLevel.INFO,
    };
    this.client = client;
    this.log?.info('A debugger connected', { address: socket.remoteAddress });
    return client;
  }

  // A connection whose first request comes while a debugger is connected,
  // or once the session has stopped: the request is refused, and the
  // connection closed. One debugger at a time (section 8).
  private refuse(socket: Socket, request: Request): void {
    const message = this.stopped ? 'The service is stopping' : 'Another debugger is connected to the service';
    const { seq, command } = request;
    socket.end(encode({ seq: 1, type: 'response', request_seq: seq, success: false, command, message }));
  }

  // The debugger left, with `disconnect` or without: what it set goes with
  // it, and the service runs on, in debug mode, for another.
  private left(client: Client): void {
    if (this.client !== client) {
      return;
    }
    this.client = undefined;
    this.release();
    this.log?.info('The debugger left');
  }

  // Answers a request, in the order they came.
  private async received(client: Client, request: Request): Promise<void> {
    if (this.client !== client) {
      return;
    }
    let answer: Answer;
    try {
      if (this.service?.options.token !== undefined && !client.admitted && !BEFORE_TOKEN.has(request.command)) {
        throw new Error(
          'The debug session needs its token first: give it as token in the launch or attach configuration',
        );
      }
      answer = await this.answer(client, request);
    } catch (error) {
      this.respond(client, request, { success: false, message: messageOf(error) });
      // A debugger refused is gone at once, so that another can connect.
      if (error instanceof Refusal) {
        this.left(client);
        client.socket.end();
      }
      return;
    }
    this.respond(client, request, { success: true, body: answer.body });
    try {
      answer.after?.();
    } catch (error) {
      this.log?.error('The debug session failed after a request', {
        command: request.command,
        error: messageOf(error),
      });
    }
  }

  private async answer(client: Client, request: Request): Promise<Answer> {
    const args: Arguments =
      typeof request.arguments === 'object' && request.arguments !== null ? (request.arguments as Arguments) : {};
    switch (request.command) {
      case 'initialize':
        return this.initialize(client, args);
      case 'launch':
      case 'attach':
        return this.admit(client, request.command, args);
      case 'setBreakpoints':
        return { body: this.setBreakpoints(client, args) };
      case 'setExceptionBreakpoints':
        this.failures =
          (Array.isArray(args.filters) && args.filters.includes(FAILURES)) ||
          (Array.isArray(args.filterOptions) &&
            args.filterOptions.some((option) => (option as { filterId?: unknown } | null)?.filterId === FAILURES));
        return {};
      case 'configurationDone':
        client.configured = true;
        return {
          after: () => {
            const { waiting } = this;
            this.waiting = undefined;
            waiting?.resolve();
          },
        };
      case 'threads':
        return { body: { threads: [...this.threads.values()].map(({ id, name }) => ({ id, name })) } };
      case 'stackTrace':
        return { body: this.stackTrace(client, args) };
      case 'scopes':
        return { body: this.scopes(args) };
      case 'variables':
        return {
          body: {
            variables: this.variables.children(
              integer(args, 'variablesReference'),
              args.filter === 'indexed' || args.filter === 'named' ? args.filter : undefined,
              optionalInteger(args, 'start'),
              optionalInteger(args, 'count'),
            ),
          },
        };
      case 'evaluate':
        return { body: await this.evaluateRequest(args) };
      case 'continue':
        this.resume(this.thread(args));
        return { body: { allThreadsContinued: false } };
      case 'next':
        return this.step(args, 'over');
      case 'stepIn':
        return this.step(args, 'into');
      case 'stepOut':
        return this.step(args, 'out');
      case 'pause': {
        const thread = this.thread(args);
        if (thread.paused === undefined) {
          thread.pauseRequested = true;
        }
        return {};
      }
      case 'exceptionInfo':
        return { body: this.exceptionInfo(args) };
      case 'disconnect': {
        // A debugger that launched the service stops it, unless it says not
        // to; one that attached leaves it running, unless it says to stop it.
        const terminate =
          client.admitted &&
          (args.terminateDebuggee === true || (args.terminateDebuggee === undefined && client.launched));
        return {
          after: () => {
            this.left(client);
            client.socket.end();
            if (terminate) {
              void this.terminate();
            }
          },
        };
      }
      case 'terminate':
        return {
          after: () => {
            void this.terminate();
          },
        };
      default:
        throw new Error(`The debug session doesn't support '${request.command}'`);
    }
  }

  private initialize(client: Client, args: Arguments): Answer {
    if (client.initialized) {
      throw new Error('The debug session is initialized already');
    }
    client.initialized = true;
    client.linesStartAt1 = args.linesStartAt1 !== false;
    client.columnsStartAt1 = args.columnsStartAt1 !== false;
    return { body: CAPABILITIES };
  }

  // `launch` and `attach`, which give the token, if the session has one, and
  // the path mappings. The session runs already either way: one the debugger
  // launched is one it stops when it leaves.
  private admit(client: Client, command: string, args: Arguments): Answer {
    if (!client.initialized) {
      throw new Error('The debugger must initialize the session first');
    }
    if (client.admitted) {
      throw new Error('The debugger has launched or attached already');
    }
    const token = this.service?.options.token;
    if (token !== undefined && !sameToken(args.token, token)) {
      this.log?.warn('A debugger gave no token, or a wrong one, and was disconnected', {
        address: client.socket.remoteAddress,
      });
      throw new Refusal(
        args.token === undefined
          ? 'The debug session needs a token: give it as token in the launch or attach configuration'
          : "The token is not the debug session's",
      );
    }
    client.mappings = mappingsOf(args.pathMappings);
    if (args.logLevel !== undefined && typeof args.logLevel !== 'string') {
      throw new Error('logLevel must be the name of a level, such as debug');
    }
    client.logLevel = parseLogLevel(args.logLevel);
    client.admitted = true;
    client.launched = command === 'launch';
    return {
      after: () => {
        this.event('initialized');
        this.event('tessere', this.service?.versions ?? {});
      },
    };
  }

  private setBreakpoints(client: Client, args: Arguments): unknown {
    const source = args.source as { path?: unknown } | undefined;
    const file = typeof source?.path === 'string' ? this.toService(client, source.path) : undefined;
    let requested: unknown[] = [];
    if (Array.isArray(args.breakpoints)) {
      requested = args.breakpoints;
    } else if (Array.isArray(args.lines)) {
      requested = args.lines.map((line: unknown) => ({ line }));
    }
    const offset = client.linesStartAt1 ? 1 : 0;
    const kept: Breakpoint[] = [];
    const taken = new Set<number>();
    const breakpoints = requested.map((each) => {
      const given = (typeof each === 'object' && each !== null ? each : {}) as Arguments;
      const { line } = given;
      const unverified = (message: string) => ({ id: ++this.breakpointIds, verified: false, line, message });
      if (typeof line !== 'number') {
        return unverified('A breakpoint needs a line');
      }
      if (file === undefined || !this.breakpoints.hasPlace(file, line - offset)) {
        return unverified(NO_PLACE);
      }
      const condition = optionalText(given, 'condition');
      const problem = condition === undefined ? undefined : this.evaluator?.check(condition);
      if (problem !== undefined) {
        return unverified(`The condition is not valid: ${problem}`);
      }
      const hitCondition = optionalText(given, 'hitCondition');
      let hits: HitTest | undefined;
      try {
        hits = hitCondition === undefined ? undefined : hitTest(hitCondition);
      } catch (error) {
        return unverified(messageOf(error));
      }
      const logMessage = typeof given.logMessage === 'string' && given.logMessage !== '' ? given.logMessage : undefined;
      const message = logMessage === undefined ? undefined : messageParts(logMessage);
      for (const part of message ?? []) {
        const invalid = typeof part === 'string' ? undefined : this.evaluator?.check(part.expression);
        if (invalid !== undefined && typeof part !== 'string') {
          return unverified(`The expression {${part.expression}} is not valid: ${invalid}`);
        }
      }
      // A breakpoint set again unchanged keeps its id, and the times it has
      // been reached.
      const setting = { line: line - offset, condition, hitCondition, logMessage };
      const id = this.breakpoints.same(file, setting, taken)?.id ?? ++this.breakpointIds;
      taken.add(id);
      kept.push({ id, ...setting, hits, message });
      return { id, verified: true, line };
    });
    if (file !== undefined) {
      this.breakpoints.replace(file, kept);
    }
    return { breakpoints };
  }

  // A thread by the `threadId` of a request.
  private thread(args: Arguments): Thread {
    const id = integer(args, 'threadId');
    const thread = this.threads.get(id);
    if (thread === undefined) {
      throw new Error(`There is no thread ${id}: it has ended`);
    }
    return thread;
  }

  // A frame by the `frameId` of a request, while its thread is paused.
  private frameOf(args: Arguments): { readonly thread: Thread; readonly frame: Frame } {
    const id = integer(args, 'frameId');
    const found = this.frames.get(id);
    if (found === undefined) {
      throw new Error(`There is no frame ${id}: its thread has gone on`);
    }
    return found;
  }

  private step(args: Arguments, mode: Step['mode']): Answer {
    const thread = this.thread(args);
    const { paused } = thread;
    if (paused === undefined) {
      throw new Error(`Thread ${thread.id} is not paused`);
    }
    thread.step = { mode, from: paused.frame };
    this.resume(thread);
    return {};
  }

  // The frames of a paused thread, innermost first, each at the place of the
  // last point it reached, or at its definition before it reached one. A
  // thread of a frame that runs alongside its siblings shows the frames that
  // hold it below its own, so that it still reads from the event.
  private stackTrace(client: Client, args: Arguments): unknown {
    const thread = this.thread(args);
    const { paused } = thread;
    if (paused === undefined) {
      return { stackFrames: [], totalFrames: 0 };
    }
    const frames: Frame[] = [];
    for (let frame: Frame | undefined = paused.frame; frame !== undefined; frame = frame.parent) {
      frames.push(frame);
    }
    const start = optionalInteger(args, 'startFrame') ?? 0;
    const levels = optionalInteger(args, 'levels') ?? 0;
    const shown = frames.slice(start, levels > 0 ? start + levels : undefined);
    return { stackFrames: shown.map((frame) => this.stackFrame(client, thread, frame)), totalFrames: frames.length };
  }

  private stackFrame(client: Client, thread: Thread, frame: Frame): unknown {
    let id = thread.frameIds.get(frame);
    if (id === undefined) {
      id = ++this.frameIds;
      thread.frameIds.set(frame, id);
      this.frames.set(id, { thread, frame });
    }
    const at = frame.reached?.point.source ?? frame.source;
    const note = frame.reached?.point.note;
    const name = note === undefined ? frame.name : `${frame.name} (${note})`;
    return { id, name, ...(this.location(client, at) ?? { line: 0, column: 0 }) };
  }

  // A place, as the debugger reads it: the debugger's path, and its lines and
  // columns. Undefined for no place, or one outside a file.
  private location(
    client: Client,
    place: SourceLocation | undefined,
  ): { source: { name: string; path: string }; line: number; column: number } | undefined {
    if (place === undefined || place.file === null) {
      return undefined;
    }
    const path = this.toClient(client, this.servicePath(place.file));
    return {
      source: { name: fileName(path), path },
      line: place.line + (client.linesStartAt1 ? 1 : 0),
      column: place.column + (client.columnsStartAt1 ? 1 : 0),
    };
  }

  // Writes a line to the debug console, linked to a place when it has one:
  // what a logpoint writes, and the app log (DBG-017).
  private write(text: string, category: 'stdout' | 'stderr', place?: SourceLocation): void {
    const { client } = this;
    if (client?.admitted !== true) {
      return;
    }
    this.send(client, {
      type: 'event',
      event: 'output',
      body: { category, output: `${text}\n`, ...this.location(client, place) },
    });
  }

  /**
   * An event of the service, which the session writes to the debug console
   * as the app log would write it, from the level of the debugger's
   * `logLevel`, or of a workflow's or a step's own (LOG-014), with the place
   * of the frame its execution was at (DBG-017). The sinks get it as before.
   * The runtime gives it the events of a service in debug mode.
   */
  receive(event: ComponentEvent): void {
    const { client } = this;
    if (
      client?.admitted !== true ||
      this.stopped ||
      event.level < (this.context.get(APP_LOG_LEVEL) ?? client.logLevel)
    ) {
      return;
    }
    const frame = this.context.get(this.current);
    const place = frame?.reached?.point.source ?? frame?.source;
    // Data given as a factory is built here, if no subscriber has built it
    // yet, and may be a promise (LOG-025).
    const data: unknown = event.data;
    this.console = this.console
      .then(async () => {
        let shown: unknown;
        try {
          shown = await data;
        } catch (error) {
          shown = { logEventFailed: messageOf(error) };
        }
        const level = LogLevel[event.level];
        const component = event.component === undefined ? '' : ` (component=${event.component})`;
        const details = shown === undefined ? '' : ` ${textOf(shown)}`;
        this.write(
          `${level}${' '.repeat(Math.max(0, 5 - level.length))} ${event.message}${component}${details}`,
          event.level >= LogLevel.WARN ? 'stderr' : 'stdout',
          place,
        );
      })
      .catch((error: unknown) => {
        this.log?.error('The debug session failed to write the app log', { error: messageOf(error) });
      });
  }

  // What a frame shows: what its last point exposed, under the point's name,
  // and the service's config.
  private scopes(args: Arguments): unknown {
    const { thread, frame } = this.frameOf(args);
    const scopes: unknown[] = [];
    if (frame.reached !== undefined) {
      scopes.push({
        name: capitalized(frame.reached.point.name),
        presentationHint: 'locals',
        variablesReference: this.variables.scope(thread.id, frame.reached.values),
        expensive: false,
      });
    }
    scopes.push({
      name: 'Config',
      variablesReference: this.variables.scope(thread.id, this.config, 'config'),
      expensive: false,
    });
    return { scopes };
  }

  // An expression of the debug console, a watch, a hover or the clipboard,
  // against what the frame's last point exposed, or `config` alone without
  // a frame.
  private async evaluateRequest(args: Arguments): Promise<unknown> {
    const expression = typeof args.expression === 'string' ? args.expression : '';
    let values: Readonly<Record<string, unknown>> = {};
    let owner = 0;
    if (args.frameId === undefined) {
      this.variables.release(0);
    } else {
      const { thread, frame } = this.frameOf(args);
      values = frame.reached?.values ?? {};
      owner = thread.id;
    }
    const value = await this.evaluate(expression, values);
    if (args.context === 'clipboard') {
      return { result: this.secrets.mask(textOf(value, 2)), variablesReference: 0 };
    }
    const trimmed = expression.trim();
    const shown = this.variables.variable(owner, trimmed, value, PATH.test(trimmed) ? trimmed : undefined);
    return {
      result: shown.value,
      type: shown.type,
      variablesReference: shown.variablesReference,
      ...(shown.indexedVariables === undefined ? {} : { indexedVariables: shown.indexedVariables }),
    };
  }

  private exceptionInfo(args: Arguments): unknown {
    const thread = this.thread(args);
    const error = thread.paused?.error;
    if (error === undefined) {
      throw new Error(`Thread ${thread.id} is not paused at a failure`);
    }
    const typeName = error instanceof Error ? error.name : typeof error;
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    return {
      exceptionId: typeof code === 'string' ? code : typeName,
      description: messageOf(error),
      breakMode: 'always',
      details: { message: messageOf(error), typeName },
    };
  }

  // Stops the service, for a debugger that ends it.
  private async terminate(): Promise<void> {
    this.log?.info('The debugger stops the service');
    try {
      await this.service?.stop();
    } catch (error) {
      this.log?.error('The service failed to stop', { error: messageOf(error) });
    }
  }

  private respond(
    client: Client,
    request: Request,
    outcome: { readonly success: boolean; readonly body?: unknown; readonly message?: string },
  ): void {
    this.send(client, {
      type: 'response',
      request_seq: request.seq,
      command: request.command,
      success: outcome.success,
      ...(outcome.message === undefined ? {} : { message: outcome.message }),
      ...(outcome.body === undefined ? {} : { body: outcome.body }),
    });
  }

  // An event, to a debugger that has launched or attached.
  private event(event: string, body?: unknown): void {
    const { client } = this;
    if (client?.admitted === true) {
      this.send(client, { type: 'event', event, ...(body === undefined ? {} : { body }) });
    }
  }

  // Sends a message, with every secret in it masked (NFR-002, DBG-014).
  private send(client: Client, message: Omit<Response, 'seq'> | Omit<Event, 'seq'>): void {
    if (!client.socket.writable) {
      return;
    }
    const masked = {
      ...message,
      seq: ++client.seq,
      ...(message.body === undefined ? {} : { body: this.secrets.deep(message.body) }),
      ...('message' in message ? { message: this.secrets.mask(message.message) } : {}),
    } as Message;
    client.socket.write(encode(masked));
  }
}
