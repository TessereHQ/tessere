import type { IResolver } from './Resolver';
import type { SourceLocation } from './ServiceModel';
import type { ICounter, ISpan, ITelemetry, TelemetryAttributes } from './Telemetry';
import { traced } from './Telemetry';
import { readsCredentialHeader, readsCredentials, readsRedactedQueryParameter, REDACTED } from './TelemetryCapture';

/**
 * A block whose `Telemetry` its span records (OBS-013), such as a workflow,
 * a step, a listener or a route. Its values are those its type's constructor
 * receives under the key its `construct.args` give, `traced: Telemetry` by
 * convention (CORE-056), hence the names of this module.
 */
export type TracedBlock = {
  /** What the block is, by which its failures are told once, such as its instance. */
  readonly key: object;
  /** Its type as the script writes it, such as `Route`. */
  readonly type: string;
  /** Its id, if it has one. */
  readonly id?: string | undefined;
  /** It, as its span is named, such as `Route(order)` or `Workflow(@order)`. */
  readonly name: string;
  /** Its `Telemetry`: what each name's value is resolved from. */
  readonly traced: Readonly<Record<string, IResolver>>;
};

/**
 * What a component's `telemetry.failed` event says, a `warn` that its manifest
 * declares: the block, as its span is named, the name of the value, where
 * its expression is in the script, as `file:line:column`, counted from one,
 * and the error's message.
 */
export type TracedFailure = {
  readonly block: string;
  readonly name: string;
  readonly location?: string;
  readonly error: { readonly message: string };
};

/** How a component's `TracedMaps` reports and masks. */
export type TracedMapsOptions<B extends TracedBlock> = {
  /**
   * Emits the component's `telemetry.failed` event with what the function
   * gives, the first time a block's value fails, such as
   * `(data) => events.emit('telemetry.failed', data)`.
   */
  readonly failed: (data: () => TracedFailure) => void;
  /**
   * What a value is recorded as in place of its own, when its expression
   * reads, or may read, what a span must not hold: `SENSITIVE_MASK` for what
   * a schema marks `sensitive` (OBS-013), or `REDACTED` for a header or a
   * query parameter of OBS-012, which `headerMask` tells. Undefined to record the
   * value. Asked once for each expression. Undefined to mask nothing, for a
   * block whose scope no schema describes.
   */
  readonly mask?: ((resolver: IResolver, block: B) => string | undefined) | undefined;
};

/**
 * Evaluates the `Telemetry` of a component's blocks for their spans
 * (OBS-013), the same way for every component: once the block's work is
 * done, only while its span is recording, so that nothing is evaluated while
 * telemetry is off or the trace isn't sampled (OBS-006). A component makes
 * one, with its handle, and calls `record` for each block with values, in the
 * block's scope, before the block's span ends.
 *
 * A value that is undefined or null adds nothing. One whose expression the
 * component's `mask` says must not be recorded is given as that mask, whole.
 * An expression that fails gives nothing, never fails the block, is counted
 * in `tessere.telemetry.failures`, by `tessere.block.type`,
 * `tessere.block.id` and `tessere.telemetry_name`, every time, and is reported through `failed`
 * the first time it fails in its block, with where it is in the script.
 */
export class TracedMaps<B extends TracedBlock = TracedBlock> {
  // Each expression's mask, once it is known; null for none.
  private readonly masks = new WeakMap<IResolver, string | null>();
  // The names whose failure each block has reported.
  private readonly warned = new WeakMap<object, Set<string>>();
  private readonly failures: ICounter;

  constructor(
    telemetry: ITelemetry,
    private readonly options: TracedMapsOptions<B>,
  ) {
    this.failures = telemetry.counter('tessere.telemetry.failures', {
      description: "The values of blocks' Telemetry that couldn't be evaluated",
      unit: '{failure}',
    });
  }

  /**
   * Evaluates a block's values, in `context`, which is what its expressions
   * read, and gives its span the values, once the block's work is done. It
   * does nothing for a span that isn't recording, and never throws.
   */
  async record(span: ISpan, block: B, context: Readonly<Record<string, unknown>>): Promise<void> {
    const entries = Object.entries(block.traced);
    if (entries.length === 0 || !span.isRecording()) {
      return;
    }
    const values: Record<string, unknown> = {};
    for (const [name, resolver] of entries) {
      let value: unknown;
      try {
        value = await resolver.resolve(context);
      } catch (error) {
        this.failed(block, name, resolver, error);
        continue;
      }
      values[name] = value === undefined || value === null ? value : (this.maskOf(resolver, block) ?? value);
    }
    traced(span, values);
  }

  // A value that failed: counted, and told the first time for its block and
  // name, with where its expression is.
  private failed(block: B, name: string, resolver: IResolver, error: unknown): void {
    const attributes: TelemetryAttributes = {
      'tessere.block.type': block.type,
      ...(block.id === undefined || block.id === '' ? {} : { 'tessere.block.id': block.id }),
      // Outside tessere.telemetry.*, where a value of a block could have
      // the name `name`.
      'tessere.telemetry_name': name,
    };
    this.failures.add(1, attributes);
    let names = this.warned.get(block.key);
    if (names === undefined) {
      names = new Set();
      this.warned.set(block.key, names);
    }
    if (names.has(name)) {
      return;
    }
    names.add(name);
    const location = resolver.origin?.location;
    this.options.failed(() => ({
      block: block.name,
      name,
      ...(location === undefined ? {} : { location: placeOf(location) }),
      error: { message: error instanceof Error ? error.message : String(error) },
    }));
  }

  private maskOf(resolver: IResolver, block: B): string | undefined {
    const { mask } = this.options;
    if (mask === undefined) {
      return undefined;
    }
    let known = this.masks.get(resolver);
    if (known === undefined) {
      known = mask(resolver, block) ?? null;
      this.masks.set(resolver, known);
    }
    return known ?? undefined;
  }
}

// A place in a script as editors and terminals link it: file:line:column,
// counted from one.
function placeOf({ file, line, column }: SourceLocation): string {
  return `${file ?? '(script)'}:${line + 1}:${column + 1}`;
}

/**
 * The mask of the `Telemetry` of a listener's blocks (OBS-012): `REDACTED` for an
 * expression that reads a header of OBS-012, or all of the headers, at one of
 * `headers`, such as `request.headers`, as `readsCredentialHeader` tells, a
 * query parameter of OBS-012, or all of the query, at one of `query`, such
 * as `request.query`, as `readsRedactedQueryParameter` tells, or any value,
 * or all of them, at one of `credentials`, whose every value holds
 * credentials, such as `request.cookies`, as `readsCredentials` tells, which
 * `tessere validate` refuses, so that a script that isn't validated doesn't
 * record one either. An expression whose engine can't tell all it reads, or
 * a resolver that doesn't say what it reads, such as one made in code,
 * counts as reading everything, so it is `REDACTED` too wherever `headers`,
 * `query` or `credentials` names a path. Undefined for any other.
 *
 * @param headers The paths that hold an event's headers by name, as the
 *   manifest's `x-tessere.headers` names them.
 * @param query The paths that hold an event's query parameters by name, as
 *   the manifest's `x-tessere.query` names them; none by default.
 * @param credentials The paths whose every value holds credentials, as the
 *   manifest's `x-tessere.credentials` names them; none by default.
 */
export function headerMask(
  headers: readonly string[],
  query: readonly string[] = [],
  credentials: readonly string[] = [],
): (resolver: IResolver) => string | undefined {
  const holds = headers.length > 0 || query.length > 0 || credentials.length > 0;
  return (resolver) => {
    const { reads } = resolver;
    if (reads === undefined || resolver.readsComplete === false) {
      return holds ? REDACTED : undefined;
    }
    return reads.some(
      (read) =>
        readsCredentialHeader(read, headers) ||
        readsRedactedQueryParameter(read, query) ||
        readsCredentials(read, credentials),
    )
      ? REDACTED
      : undefined;
  };
}
