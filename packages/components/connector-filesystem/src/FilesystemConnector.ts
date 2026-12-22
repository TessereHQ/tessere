import type { BlockSpan, Config, IConnector, IEventEmitter, ISpan, ITelemetry, SourceLocation } from '@tessere/core';
import { blockSpan, capture, capturedBody, captures, NOOP_TELEMETRY } from '@tessere/core';
import { FilesystemConnectorConfigError, FilesystemConnectorError, Problem } from './Errors';
import type { FilesystemErrorCode } from './Errors';
import { copy, encode, list, MAX_LIST_LIMIT, mkdir, move, read, remove, stat, withTimeout, write } from './operations';
import type { Outcome } from './operations';
import type {
  CopyResponse,
  DeleteResponse,
  EntryType,
  FileFormat,
  ListResponse,
  MkdirResponse,
  MoveResponse,
  ReadResponse,
  StatResponse,
  WriteMode,
  WriteResponse,
} from './Responses';
import { Sandbox, SandboxError, shown } from './Sandbox';
import type { Refusal } from './Sandbox';

export const TYPE = 'FilesystemConnector';

// The manifest's defaults.
const DEFAULT_MAX_READ_SIZE = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_LIST_LIMIT = 1000;

/** The events a filesystem connector emits: one for each operation. */
export type FilesystemConnectorEvent = 'call.completed' | 'call.refused' | 'call.failed';

/** The operations of a filesystem connector. */
export type FilesystemOperation = 'read' | 'write' | 'list' | 'stat' | 'move' | 'copy' | 'delete' | 'mkdir';

/** Why the connector refused an operation: the sandbox's reasons, and a change on a read-only connector. */
export type FilesystemRefusal = Refusal | 'read-only';

export type FilesystemConnectorConfig = Config & {
  /**
   * The directory the connector works in, which no path can leave: absolute,
   * or relative to the working directory.
   */
  root: string;
  /** Whether to create the root when it doesn't exist. False if not given. */
  createRoot?: boolean;
  /** Whether to refuse everything but `read`, `list` and `stat`. False if not given. */
  readOnly?: boolean;
  /** Bytes a read may give. 10485760, 10 MiB, if not given. */
  maxReadSize?: number;
  /** Milliseconds an operation may take before it fails. 30000 if not given. */
  timeout?: number;
};

/** What a `FilesystemConnector` may be made without. */
export type FilesystemConnectorOptions = {
  /** Where the script defines the connector, its `$source`, for its spans. Undefined for one made in code. */
  readonly source?: SourceLocation | undefined;
};

/**
 * What a ConnectorStep asks of the connector: one operation, with its
 * arguments. Paths are relative to the root, with `/` between their parts.
 */
export type FilesystemConnectorRequest =
  | { operation: 'read'; path: string; format?: FileFormat }
  | {
      operation: 'write';
      path: string;
      content: unknown;
      /** Without one, a string is written as text and anything else as JSON. */
      format?: FileFormat;
      /** `overwrite` if not given. */
      mode?: WriteMode;
      /** Whether to create the directories the file needs. True if not given. */
      createDirectories?: boolean;
    }
  | {
      operation: 'list';
      /** The directory. The root if not given. */
      path?: string;
      /** Matched against each entry's path below the directory. `*` if not given. */
      pattern?: string;
      /** `any` if not given. */
      type?: EntryType;
      /** At most 10000. 1000 if not given. */
      limit?: number;
    }
  | { operation: 'stat'; path: string }
  | { operation: 'move' | 'copy'; from: string; to: string; overwrite?: boolean }
  | { operation: 'delete'; path: string; recursive?: boolean }
  | { operation: 'mkdir'; path: string };

/** What an operation gives, as its type says. */
export type FilesystemConnectorResponse =
  | ReadResponse
  | WriteResponse
  | ListResponse
  | StatResponse
  | MoveResponse
  | CopyResponse
  | DeleteResponse
  | MkdirResponse;

// The arguments each operation takes, besides `operation`.
const ARGUMENTS: Readonly<Record<FilesystemOperation, readonly string[]>> = {
  read: ['path', 'format'],
  write: ['path', 'content', 'format', 'mode', 'createDirectories'],
  list: ['path', 'pattern', 'type', 'limit'],
  stat: ['path'],
  move: ['from', 'to', 'overwrite'],
  copy: ['from', 'to', 'overwrite'],
  delete: ['path', 'recursive'],
  mkdir: ['path'],
};

// The operations that change something, which a read-only connector refuses.
const CHANGES: ReadonlySet<string> = new Set(['write', 'move', 'copy', 'delete', 'mkdir']);

// The operations that act on a file, for which the root itself is no path.
const ON_FILES: ReadonlySet<string> = new Set(['read', 'write', 'move', 'copy', 'delete']);

// Codes of the system for which there is a code of the connector.
const CODES: Readonly<Record<string, [FilesystemErrorCode, string]>> = {
  ENOENT: ['FS_NOT_FOUND', 'it, or a directory on its way, does not exist'],
  EEXIST: ['FS_EXISTS', 'it exists'],
  ENOTDIR: ['FS_NOT_A_DIRECTORY', 'a part of its path is not a directory'],
  EISDIR: ['FS_NOT_A_FILE', 'it is a directory'],
  ENOTEMPTY: ['FS_NOT_EMPTY', 'it is a directory with entries in it'],
  ENAMETOOLONG: ['FS_INVALID_REQUEST', 'its name is too long'],
};

// Milliseconds since `start`, to a tenth.
function since(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  return typeof message === 'string' ? message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The code of an error of the system, such as ENOENT. Errors are told by
// their shape, since those of Node's own modules may come from another realm.
function codeOf(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : undefined;
}

// A path as events report it: as it was given, cut short if it is long.
function reported(path: unknown): string | undefined {
  if (typeof path !== 'string') {
    return undefined;
  }
  return shown(path).slice(1, -1);
}

// One operation, its arguments checked, and its paths normalized.
type Parsed =
  | { operation: 'read'; path: string; format: FileFormat }
  | { operation: 'write'; path: string; data: Buffer; mode: WriteMode; createDirectories: boolean }
  | { operation: 'list'; path: string; pattern: string; type: EntryType; limit: number }
  | { operation: 'stat' | 'mkdir'; path: string }
  | { operation: 'move' | 'copy'; path: string; to: string; overwrite: boolean }
  | { operation: 'delete'; path: string; recursive: boolean };

// What an operation sent and got back, which its span captures when it ends,
// if it qualifies (OBS-014): kept only while the connector captures `calls`.
type Exchange = {
  // The bytes a write wrote, and a read read, for content in Base64.
  written?: Uint8Array;
  read?: Uint8Array | undefined;
  // What the operation gave.
  response?: FilesystemConnectorResponse;
};

// Content as a span captures it: in Base64, as the size of its bytes, as
// binary data is captured (OBS-016), and otherwise as the step gave it or
// the connector read it.
function capturedContent(content: unknown, format: unknown, bytes: Uint8Array | undefined): unknown {
  return format === 'base64' && bytes !== undefined ? capturedBody(bytes) : content;
}

/**
 * Reads and writes files inside a root directory: the script type
 * `FilesystemConnector`. A ConnectorStep asks for one operation, such as
 * `{ operation = "read", path = "inbox/order.json", format = "json" }`. No
 * path can leave the root, whether by `..`, by being absolute, or through a
 * link, so paths that come from data are safe to give it. Each operation is
 * reported as an event, without what the file holds.
 */
export class FilesystemConnector implements IConnector<FilesystemConnectorRequest, FilesystemConnectorResponse> {
  private readonly sandbox: Sandbox;
  private readonly readOnly: boolean;
  private readonly maxReadSize: number;
  private readonly timeout: number;
  // The name and attributes of each operation's span, built the first time
  // telemetry is on, and kept, since they are the same for every operation.
  private named: BlockSpan | undefined;

  /**
   * @param telemetry The connector's `$telemetry`: a span for each operation
   *   (OBS-003), named for the connector as the script reaches it,
   *   `FilesystemConnector(@files)` (OBS-011), which gives the operation, but,
   *   unless the operator captures `calls`, neither a path nor what a file
   *   holds. Undefined to record nothing.
   * @param options Where the script defines the connector, for its spans.
   * @throws FilesystemConnectorConfigError if the root doesn't exist and
   *   isn't to be created, isn't a directory, or a number of bytes or
   *   milliseconds is not a whole number in range.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly config: FilesystemConnectorConfig,
    private readonly events: IEventEmitter<FilesystemConnectorEvent>,
    private readonly telemetry: ITelemetry = NOOP_TELEMETRY,
    private readonly options: FilesystemConnectorOptions = {},
  ) {
    this.readOnly = config.readOnly === true;
    this.maxReadSize = this.setting('maxReadSize', DEFAULT_MAX_READ_SIZE, 1);
    // A timeout of 0 would fail every operation at once, so it means the
    // default.
    this.timeout = this.setting('timeout', DEFAULT_TIMEOUT, 0) || DEFAULT_TIMEOUT;
    try {
      this.sandbox = Sandbox.open(config.root, { create: config.createRoot === true });
    } catch (error) {
      throw new FilesystemConnectorConfigError(`FilesystemConnector: ${messageOf(error)}`, id, 'root', config.root, {
        cause: error,
      });
    }
  }

  getType(): string {
    return TYPE;
  }

  getId(): string {
    return this.id;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getConfig(): FilesystemConnectorConfig {
    return this.config;
  }

  /**
   * Performs one operation, for a ConnectorStep.
   *
   * @throws FilesystemConnectorError if the request is not valid, is
   *   refused, or the operation fails.
   */
  async do(request: FilesystemConnectorRequest): Promise<FilesystemConnectorResponse> {
    const raw: Record<string, unknown> = isRecord(request) ? request : {};
    const operation = typeof raw.operation === 'string' ? raw.operation : undefined;
    // While telemetry is off, nothing is built for it (OBS-006).
    if (!this.telemetry.enabled) {
      return this.perform(raw, operation);
    }
    // The span is named for the connector as the script reaches it, through a
    // reference, `FilesystemConnector(@files)` (OBS-011), the same for every
    // operation, so built once; the operation is its attribute. A failure, or
    // a refusal, fails the span with the connector's code. While the operator
    // captures `calls`, the span captures the request and the response.
    this.named ??= blockSpan(TYPE, this.id, { reference: true, source: this.options.source });
    return this.telemetry.span(
      this.named.name,
      { attributes: { ...this.named.attributes, 'tessere.file.operation': operation } },
      (span) => this.perform(raw, operation, this.capturing(span, raw)),
    );
  }

  // Gives an operation's span what it was asked and what it gave, which it
  // captures when it ends, if it qualifies (OBS-014): the request as the
  // step gave it, its paths among them, and the response, what a file held
  // among them, each with content in Base64 as the size of its bytes. Not
  // the causes of an error, whose messages are the system's, which name the
  // path on the host. Nothing is kept, nor any function made, unless the
  // operator captures `calls` and the span is recording.
  private capturing(span: ISpan, raw: Record<string, unknown>): Exchange | undefined {
    if (!captures(this.telemetry, 'calls') || !span.isRecording()) {
      return undefined;
    }
    const exchange: Exchange = {};
    capture(span, 'calls', () => {
      const { operation: _operation, ...request } = raw;
      const { response } = exchange;
      return {
        'tessere.file.request':
          request.content === undefined
            ? request
            : { ...request, content: capturedContent(request.content, request.format, exchange.written) },
        'tessere.file.response':
          response === undefined || !('content' in response)
            ? response
            : { ...response, content: capturedContent(response.content, raw.format, exchange.read) },
      };
    });
    return exchange;
  }

  private async perform(
    raw: Record<string, unknown>,
    operation: string | undefined,
    exchange?: Exchange,
  ): Promise<FilesystemConnectorResponse> {
    const start = performance.now();
    // The path the operation is about, as it was given, for its events.
    const subject = raw.path ?? raw.from;
    try {
      const parsed = this.parse(raw, operation);
      if (exchange !== undefined && parsed.operation === 'write') {
        exchange.written = parsed.data;
      }
      if (this.readOnly && CHANGES.has(parsed.operation)) {
        throw new Problem('FS_READ_ONLY', 'the connector is read-only');
      }
      const outcome = await withTimeout(this.timeout, (signal) => this.run(parsed, signal));
      if (exchange !== undefined) {
        exchange.read = outcome.data;
        exchange.response = outcome.response;
      }
      this.events.emit('call.completed', {
        operation: parsed.operation,
        path: parsed.path,
        ...('to' in parsed ? { to: parsed.to } : {}),
        ...(outcome.bytes !== undefined ? { bytes: outcome.bytes } : {}),
        duration: since(start),
      });
      return outcome.response;
    } catch (error) {
      throw this.failed(operation, subject, start, error);
    }
  }

  private run(parsed: Parsed, signal: AbortSignal): Promise<Outcome<FilesystemConnectorResponse>> {
    const { sandbox } = this;
    switch (parsed.operation) {
      case 'read':
        return read(sandbox, parsed.path, parsed.format, this.maxReadSize, signal);
      case 'write':
        return write(sandbox, parsed.path, parsed.data, parsed.mode, parsed.createDirectories, signal);
      case 'list':
        return list(sandbox, parsed.path, parsed.pattern, parsed.type, parsed.limit, signal);
      case 'stat':
        return stat(sandbox, parsed.path);
      case 'move':
        return move(sandbox, parsed.path, parsed.to, parsed.overwrite, signal);
      case 'copy':
        return copy(sandbox, parsed.path, parsed.to, parsed.overwrite);
      case 'delete':
        return remove(sandbox, parsed.path, parsed.recursive);
      case 'mkdir':
        return mkdir(sandbox, parsed.path);
    }
  }

  // Checks a request's operation and its arguments, and normalizes its
  // paths, which refuses those that leave the root by name.
  private parse(request: Record<string, unknown>, operation: string | undefined): Parsed {
    if (operation === undefined || !Object.hasOwn(ARGUMENTS, operation)) {
      const known = Object.keys(ARGUMENTS).join(', ');
      throw new Problem(
        'FS_INVALID_REQUEST',
        operation === undefined
          ? `it names no operation, which is one of ${known}`
          : `'${operation}' is not an operation, which is one of ${known}`,
      );
    }
    const op = operation as FilesystemOperation;
    const allowed = ARGUMENTS[op];
    // An argument whose value is undefined is left out, as a step that
    // passes a value through for several operations gives one.
    const unknown = Object.keys(request).filter(
      (key) => key !== 'operation' && request[key] !== undefined && !allowed.includes(key),
    );
    if (unknown.length > 0) {
      throw new Problem(
        'FS_INVALID_REQUEST',
        `${op} takes no ${unknown.map((key) => `'${key}'`).join(', ')}; it takes ${allowed.join(', ')}`,
      );
    }

    switch (op) {
      case 'read':
        return {
          operation: op,
          path: this.path(request, 'path', op),
          format: this.choice(request, 'format', ['text', 'json', 'base64'], 'text'),
        };
      case 'write': {
        if (request.content === undefined) {
          throw new Problem('FS_INVALID_REQUEST', 'a write needs content');
        }
        const format =
          request.format === undefined ? undefined : this.choice(request, 'format', ['text', 'json', 'base64'], 'text');
        return {
          operation: op,
          path: this.path(request, 'path', op),
          data: encode(request.content, format),
          mode: this.choice(request, 'mode', ['overwrite', 'create', 'append'], 'overwrite'),
          createDirectories: this.flag(request, 'createDirectories', true),
        };
      }
      case 'list':
        return {
          operation: op,
          path: request.path === undefined ? '.' : this.path(request, 'path', op),
          pattern: this.pattern(request),
          type: this.choice(request, 'type', ['file', 'directory', 'any'], 'any'),
          limit: this.limit(request),
        };
      case 'stat':
      case 'mkdir':
        return { operation: op, path: this.path(request, 'path', op) };
      case 'move':
      case 'copy':
        return {
          operation: op,
          path: this.path(request, 'from', op),
          to: this.path(request, 'to', op),
          overwrite: this.flag(request, 'overwrite', false),
        };
      case 'delete':
        return {
          operation: op,
          path: this.path(request, 'path', op),
          recursive: this.flag(request, 'recursive', false),
        };
    }
  }

  private path(request: Record<string, unknown>, key: string, operation: FilesystemOperation): string {
    const value = request[key];
    if (typeof value !== 'string') {
      throw new Problem('FS_INVALID_REQUEST', `${operation} needs '${key}', a path relative to the root`);
    }
    const path = Sandbox.normalize(value);
    if (path === '.' && ON_FILES.has(operation)) {
      throw new Problem('FS_INVALID_REQUEST', `'${key}' names the root itself, and ${operation} needs a file`);
    }
    return path;
  }

  private pattern(request: Record<string, unknown>): string {
    const value = request.pattern ?? '*';
    if (typeof value !== 'string') {
      throw new Problem('FS_INVALID_REQUEST', "'pattern' must be a string, such as '*.json'");
    }
    // A pattern is matched below the directory, so it follows the rules of
    // a path, other than naming the directory itself.
    const pattern = Sandbox.normalize(value);
    if (pattern === '.') {
      throw new Problem('FS_INVALID_REQUEST', "'pattern' matches nothing: give one such as '*'");
    }
    return pattern;
  }

  private limit(request: Record<string, unknown>): number {
    const value = request.limit ?? DEFAULT_LIST_LIMIT;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIST_LIMIT) {
      throw new Problem('FS_INVALID_REQUEST', `'limit' must be a whole number from 1 to ${MAX_LIST_LIMIT}`);
    }
    return value;
  }

  private choice<T extends string>(
    request: Record<string, unknown>,
    key: string,
    values: readonly T[],
    fallback: T,
  ): T {
    const value = request[key] ?? fallback;
    if (typeof value !== 'string' || !values.includes(value as T)) {
      throw new Problem('FS_INVALID_REQUEST', `'${key}' must be one of ${values.join(', ')}`);
    }
    return value as T;
  }

  private flag(request: Record<string, unknown>, key: string, fallback: boolean): boolean {
    const value = request[key] ?? fallback;
    if (typeof value !== 'boolean') {
      throw new Problem('FS_INVALID_REQUEST', `'${key}' must be true or false`);
    }
    return value;
  }

  // Reports an operation that was refused or failed, and gives the error to
  // throw for it. Its message names the path relative to the root, and the
  // code of the system for what the connector has no code for, never the
  // system's own message, which names the path on the host.
  private failed(
    operation: string | undefined,
    subject: unknown,
    start: number,
    error: unknown,
  ): FilesystemConnectorError {
    const path = reported(subject);
    const what = operation ?? 'filesystem';
    const about = path === undefined ? `The ${what} operation` : `The ${what} of ${shown(path)}`;

    let refusal: FilesystemRefusal | undefined;
    let code: FilesystemErrorCode;
    let message: string;
    if (error instanceof SandboxError) {
      refusal = error.reason;
      code = error.reason === 'invalid-path' ? 'FS_INVALID_REQUEST' : 'FS_OUTSIDE_ROOT';
      message = `The ${what} was refused: ${error.message}`;
    } else if (error instanceof Problem) {
      code = error.code;
      if (code === 'FS_READ_ONLY') {
        refusal = 'read-only';
        message = `The ${what} was refused: the connector is read-only`;
      } else if (code === 'FS_INVALID_REQUEST') {
        message = `The ${what} request is not valid: ${error.message}`;
      } else {
        message = `${about} failed: ${error.message}`;
      }
    } else if (codeOf(error) === 'ELOOP') {
      // A link where the resolved path had none, or links that loop.
      refusal = 'link-outside-root';
      code = 'FS_OUTSIDE_ROOT';
      message = `The ${what} was refused: ${path === undefined ? 'the path' : shown(path)} leads through a link that is not followed`;
    } else if (codeOf(error) === 'ABORT_ERR' || (error as { name?: unknown } | null)?.name === 'AbortError') {
      code = 'FS_TIMEOUT';
      message = `${about} failed: it took longer than ${this.timeout} milliseconds`;
    } else {
      const known = CODES[codeOf(error) ?? ''];
      code = known?.[0] ?? 'FS_IO';
      const reason = known?.[1] ?? `the system failed with ${codeOf(error) ?? messageOf(error)}`;
      message = `${about} failed: ${reason}`;
    }

    if (refusal !== undefined) {
      this.events.emit('call.refused', {
        ...(operation !== undefined ? { operation } : {}),
        ...(path !== undefined ? { path } : {}),
        reason: refusal,
      });
    } else {
      this.events.emit('call.failed', {
        ...(operation !== undefined ? { operation } : {}),
        ...(path !== undefined ? { path } : {}),
        code,
        error: message,
        duration: since(start),
      });
    }
    return new FilesystemConnectorError(message, code, this.id, operation, path, { cause: error });
  }

  private setting(field: 'maxReadSize' | 'timeout', fallback: number, minimum: number): number {
    const value = this.config[field];
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
      throw new FilesystemConnectorConfigError(
        `FilesystemConnector ${field} must be a whole number of ${minimum} or more`,
        this.id,
        field,
        value,
      );
    }
    return value;
  }
}
