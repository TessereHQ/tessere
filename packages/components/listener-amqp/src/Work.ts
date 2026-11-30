/**
 * Runs tasks in the order they came, at most `concurrency` at once. What a
 * task throws is ignored: it reports its own failures.
 */
export class Work<T> {
  private readonly waiting: T[] = [];
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly concurrency: number,
    private readonly run: (item: T) => Promise<void>,
  ) {}

  /** How many tasks are waiting. */
  get size(): number {
    return this.waiting.length;
  }

  /** How many tasks are running. */
  get active(): number {
    return this.running.size;
  }

  /** Adds a task, and starts it if there is room. */
  add(item: T): void {
    this.waiting.push(item);
    this.pump();
  }

  /** Drops the tasks waiting, and gives them. */
  clear(): T[] {
    return this.waiting.splice(0);
  }

  /** Resolves when the tasks running now have finished. */
  async settled(): Promise<void> {
    await Promise.all(this.running);
  }

  private pump(): void {
    while (this.running.size < this.concurrency && this.waiting.length > 0) {
      const item = this.waiting.shift() as T;
      const done: Promise<void> = (async () => {
        try {
          await this.run(item);
        } catch {
          // The task reports its own failure.
        }
      })().finally(() => {
        this.running.delete(done);
        this.pump();
      });
      this.running.add(done);
    }
  }
}
