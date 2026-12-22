import type { ExpressionContext, ProgressOptions } from '@tessere/core';
import { ProgressChannel } from '@tessere/core';
import type { FastifyReply } from 'fastify';

/** Milliseconds without an event after which a stream sends a comment, if the listener's `Config` does not say. */
export const DEFAULT_KEEP_ALIVE = 15_000;

/**
 * The response to a request that asks for server-sent events. It is opened by
 * the first streaming call whose workflow or agent starts, so that a request
 * answered before that is answered as usual, and ended with the request's
 * response as its last event. When the client goes away first, the runs that
 * stream to it are cancelled. While the listener stops, the stream ends its
 * connection when it ends.
 */
export class EventStream {
  private opened = false;
  private ended = false;
  private closed = false;
  private lastWrite = 0;
  // The headers it was sent with, once it has started.
  private headers: Readonly<Record<string, string>> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly channels = new Set<ProgressChannel>();

  /**
   * @param keepAlive Milliseconds without an event after which a comment is sent.
   * @param stopping Whether the listener is stopping.
   */
  constructor(
    private readonly reply: FastifyReply,
    private readonly keepAlive: number,
    private readonly stopping: () => boolean,
  ) {
    reply.raw.on('close', () => {
      clearInterval(this.timer);
      if (!this.ended) {
        this.closed = true;
        for (const channel of this.channels) {
          channel.cancel();
        }
      }
    });
  }

  /** Whether the response is a stream: a call's run has started. */
  isOpen(): boolean {
    return this.opened;
  }

  /**
   * A channel for one call's run, which sends what the call's `Stream` block
   * lets the client see.
   *
   * @param values Gives the execution's values, for the expressions of the
   *   block's `Event` forms.
   * @param formFailed Reports a form whose expression failed.
   */
  channel(
    target: string,
    options: ProgressOptions,
    values: () => ExpressionContext,
    formFailed: (form: string, event: string, error: unknown) => void,
  ): ProgressChannel {
    const channel = new HttpProgressChannel(this, target, options, values, formFailed);
    this.channels.add(channel);
    if (this.closed) {
      channel.cancel();
    }
    return channel;
  }

  /** Starts the response, once: status 200, and the headers of an event stream. */
  open(): void {
    if (this.opened || this.closed) {
      return;
    }
    this.opened = true;
    this.reply.hijack();
    this.headers = {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: this.stopping() ? 'close' : 'keep-alive',
      'x-accel-buffering': 'no',
    };
    this.reply.raw.writeHead(200, this.headers);
    this.lastWrite = performance.now();
    this.timer = setInterval(
      () => {
        if (performance.now() - this.lastWrite >= this.keepAlive) {
          this.writeRaw(': keep-alive\n\n');
        }
      },
      Math.max(1, Math.floor(this.keepAlive / 2)),
    );
    this.timer.unref();
  }

  /** The headers the stream was sent with, once it has started, for what its request's span captures (OBS-014). */
  getHeaders(): Readonly<Record<string, string>> | undefined {
    return this.headers;
  }

  /** Sends one event, if the stream is open and the client still there. */
  write(name: string, data: unknown): void {
    this.writeRaw(`event: ${name}\ndata: ${data === undefined ? 'null' : JSON.stringify(data)}\n\n`);
  }

  /**
   * Sends the last event, and ends the response, and its connection too
   * while the listener stops: one whose headers went out before kept it.
   */
  end(name: string, data: unknown): void {
    this.write(name, data);
    this.ended = true;
    clearInterval(this.timer);
    const { socket } = this.reply.raw;
    this.reply.raw.end(() => {
      if (this.stopping()) {
        socket?.end();
      }
    });
  }

  private writeRaw(text: string): void {
    if (!this.opened || this.ended || this.closed) {
      return;
    }
    this.reply.raw.write(text);
    this.lastWrite = performance.now();
  }
}

// The channel of one streaming call: it opens the stream when the call's run
// starts, and sends what the shared channel lets through.
class HttpProgressChannel extends ProgressChannel {
  constructor(
    private readonly stream: EventStream,
    target: string,
    options: ProgressOptions,
    values: () => ExpressionContext,
    private readonly failed: (form: string, event: string, error: unknown) => void,
  ) {
    super(target, options, values);
  }

  protected opened(): void {
    this.stream.open();
    this.stream.write('start', {});
  }

  protected send(name: string, data: unknown): void {
    this.stream.write(name, data);
  }

  protected formFailed(form: string, event: string, error: unknown): void {
    this.failed(form, event, error);
  }
}
