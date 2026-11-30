/**
 * Runs the messages of each partition one at a time, in the order they came,
 * and at most `concurrency` at once across the partitions. It tells when a
 * partition has more messages waiting than it should read ahead, so that the
 * listener pauses it, and when it has room again.
 */
export class Partitions<T> {
  // The messages waiting, by partition, in the order their partitions came.
  private readonly waiting = new Map<string, T[]>();
  // The message running for each partition that has one.
  private readonly running = new Map<string, Promise<void>>();
  // The partitions told to pause, until they have room again.
  private readonly full = new Set<string>();

  /**
   * @param readAhead How many messages may wait for a partition before it is full.
   * @param run Handles one message. What it throws is ignored: it reports its own failures.
   * @param pause Told that a partition is full.
   * @param resume Told that a partition that was full has room again.
   */
  constructor(
    private readonly concurrency: number,
    private readonly readAhead: number,
    private readonly run: (partition: string, message: T) => Promise<void>,
    private readonly pause: (partition: string) => void,
    private readonly resume: (partition: string) => void,
  ) {}

  /** How many messages are waiting, across the partitions. */
  get size(): number {
    let size = 0;
    for (const messages of this.waiting.values()) {
      size += messages.length;
    }
    return size;
  }

  /** The partitions whose messages are running. */
  runningPartitions(): string[] {
    return [...this.running.keys()];
  }

  /** Adds a message of a partition, and starts it if there is room. */
  add(partition: string, message: T): void {
    const messages = this.waiting.get(partition);
    if (messages === undefined) {
      this.waiting.set(partition, [message]);
    } else {
      messages.push(message);
      if (messages.length >= this.readAhead && !this.full.has(partition)) {
        this.full.add(partition);
        this.pause(partition);
      }
    }
    this.pump();
  }

  /**
   * Drops the messages waiting for a partition, which its next owner reads
   * again, and gives how many there were. A partition that was full is not
   * resumed: it is someone else's now, or the listener is stopping.
   */
  drop(partition: string): number {
    const count = this.waiting.get(partition)?.length ?? 0;
    this.waiting.delete(partition);
    this.full.delete(partition);
    return count;
  }

  /** Drops every message waiting, and gives how many there were. */
  clear(): number {
    const count = this.size;
    this.waiting.clear();
    this.full.clear();
    return count;
  }

  /** Resolves when the message running for a partition, if any, has finished. */
  async settledFor(partition: string): Promise<void> {
    await this.running.get(partition);
  }

  /** Resolves when the messages running now have finished. */
  async settled(): Promise<void> {
    await Promise.all(this.running.values());
  }

  // Starts the first waiting message of each partition that has none
  // running, in the order the partitions came, while there is room.
  private pump(): void {
    for (const [partition, messages] of this.waiting) {
      if (this.running.size >= this.concurrency) {
        return;
      }
      if (this.running.has(partition)) {
        continue;
      }
      const message = messages.shift() as T;
      if (messages.length === 0) {
        this.waiting.delete(partition);
      }
      if (this.full.has(partition) && messages.length <= this.readAhead / 2) {
        this.full.delete(partition);
        this.resume(partition);
      }
      const done = (async () => {
        try {
          await this.run(partition, message);
        } catch {
          // The message reports its own failure.
        }
      })().finally(() => {
        this.running.delete(partition);
        this.pump();
      });
      this.running.set(partition, done);
    }
  }
}
