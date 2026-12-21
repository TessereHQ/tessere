import type { BlockSpan, ISpan, ITelemetry } from '@tessere/core';
import type { GraphQLResolveInfo } from '@tessere/graphql';

/** What failed an item of a field: the error, which every span it passes through fails with. */
export type Fault = { readonly error: unknown };

type Path = GraphQLResolveInfo['path'];

// The time now, as the telemetry engine ends a span: on the performance
// clock, which spans start by, in milliseconds since the epoch.
function now(): number {
  return performance.timeOrigin + performance.now();
}

/**
 * The keys by which the items of a field, and of the fields above it, share
 * their spans: the field's path in the response, with each index of a list as
 * `*`, and each field by its response key after its parent type, which tells
 * apart the fields of two types that a list of an interface or a union holds
 * at one path, as `Query.orders.*.Order.customer`. The field's own comes
 * first, then those of the fields above it, nearest first.
 */
function keysOf(path: Path): string[] {
  const segments: string[] = [];
  for (let at: Path | undefined = path; at !== undefined; at = at.prev) {
    segments.push(typeof at.key === 'number' ? '*' : `${at.typename ?? ''}.${at.key}`);
  }
  const keys: string[] = [];
  let key = '';
  for (const segment of segments.reverse()) {
    key = key === '' ? segment : `${key}.${segment}`;
    if (segment !== '*') {
      keys.push(key);
    }
  }
  return keys.reverse();
}

/**
 * The span that the items of a field share in a request (OBS-011), or that of
 * a block tried for them, a handler or an error, which they share the same
 * way. graphql-js resolves a field once for each item of a list, and nothing
 * tells it which item is the last, so every item's work runs in one span,
 * which ends at the time its last item ended, once the operation has run and
 * no item can come after it.
 */
export class SharedSpan {
  /** The spans of the blocks tried inside it, by the name of each block, which is its own. */
  readonly inside = new Map<BlockSpan, SharedSpan>();
  private items = 0;
  private failures = 0;
  private held: boolean | undefined;
  private endTime: number | undefined;

  /**
   * @param field Whether it is the span of a field, which gives how many items
   *   it resolved, as `tessere.field.count`, and how many failed, as
   *   `tessere.field.failed`.
   */
  constructor(
    readonly span: ISpan,
    private readonly field: boolean,
  ) {}

  /**
   * Notes the result of its block's condition for an item: its
   * `tessere.condition` is true if the condition held for any of them.
   */
  holds(result: boolean): void {
    this.held = this.held === true || result;
  }

  /**
   * Notes an item that ended, with what failed it, if anything did: the
   * first failure fails the span.
   */
  settle(fault: Fault | undefined): void {
    this.items += 1;
    this.endTime = now();
    if (fault !== undefined) {
      if (this.failures === 0) {
        this.span.fail(fault.error);
      }
      this.failures += 1;
    }
  }

  /** Ends the span, at the time its last item ended, with what its items give. */
  end(): void {
    if (this.span.isRecording()) {
      this.span.setAttributes({
        'tessere.field.count': this.field ? this.items : undefined,
        'tessere.field.failed': this.field && this.failures > 0 ? this.failures : undefined,
        'tessere.condition': this.held,
      });
    }
    this.span.end(this.endTime);
  }
}

/**
 * The spans of the fields of one request, and of the blocks tried for them
 * (OBS-011), which the items of a field share by its path: `Query(orders)`,
 * `Field(Order.customer)` once for every order, and the handlers and errors
 * tried for them. Made only while telemetry is on (OBS-006).
 */
export class RequestSpans {
  private readonly fields = new Map<string, SharedSpan>();
  private readonly anchors = new Map<string, SharedSpan>();
  private readonly opened: SharedSpan[] = [];
  private closed = false;

  /** @param span The request's span, the listener's. */
  constructor(
    private readonly telemetry: ITelemetry,
    private readonly span: ISpan,
  ) {}

  /**
   * The span of a field that a resolver resolves, which its items share,
   * started with the first: the child of the span of the nearest field above
   * it that has one, or else of the request's. A field's span may start after
   * that of the field above it has ended, which ends when its own value is
   * given, before graphql-js asks for the fields of that value. Undefined once
   * the operation has run.
   *
   * @param name Its name and attributes, built only for the first item.
   */
  field(path: Path, name: () => BlockSpan): SharedSpan | undefined {
    if (this.closed) {
      return undefined;
    }
    const [own = '', ...above] = keysOf(path);
    let shared = this.fields.get(own);
    if (shared === undefined) {
      shared = this.open(this.above(above), name(), true);
      this.fields.set(own, shared);
    }
    return shared;
  }

  /**
   * What holds the blocks tried for the items of a field without a
   * resolver, such as an error of the listener's that replaces its own: the
   * span of the nearest field above it that has one, where a field's span
   * would be, or else the request's, for each path apart, so that the items
   * of a field share the spans of the blocks tried for them. Undefined once
   * the operation has run.
   */
  anchor(path: Path): SharedSpan | undefined {
    if (this.closed) {
      return undefined;
    }
    const [own = '', ...above] = keysOf(path);
    let anchor = this.anchors.get(own);
    if (anchor === undefined) {
      anchor = new SharedSpan(this.above(above), false);
      this.anchors.set(own, anchor);
    }
    return anchor;
  }

  /**
   * The span of a block tried inside another's for an item, which the items
   * share, started with the first: the child of the other's. Undefined once
   * the operation has run.
   */
  inside(holder: SharedSpan, named: BlockSpan): SharedSpan | undefined {
    if (this.closed) {
      return undefined;
    }
    let shared = holder.inside.get(named);
    if (shared === undefined) {
      shared = this.open(holder.span, named, false);
      holder.inside.set(named, shared);
    }
    return shared;
  }

  /** Ends every span it started, once the operation has run, each at the time its last item ended. */
  close(): void {
    this.closed = true;
    for (const shared of this.opened) {
      shared.end();
    }
  }

  // The span of the nearest of the fields `keys` names that has one,
  // nearest first, or else the request's.
  private above(keys: readonly string[]): ISpan {
    for (const key of keys) {
      const found = this.fields.get(key);
      if (found !== undefined) {
        return found.span;
      }
    }
    return this.span;
  }

  // Starts a span inside `parent`, on the clock it ends by.
  private open(parent: ISpan, named: BlockSpan, field: boolean): SharedSpan {
    const span = parent.run(() =>
      this.telemetry.startSpan(named.name, { attributes: named.attributes, startTime: now() }),
    );
    const shared = new SharedSpan(span, field);
    this.opened.push(shared);
    return shared;
  }
}
