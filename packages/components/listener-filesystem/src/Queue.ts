/**
 * Runs tasks by key: the tasks of one key one at a time, in the order they
 * came, and at most `concurrency` at once across the keys. The filesystem
 * listener keys its changes by path, so that the changes to one file are
 * handled in order, and a drop of many files doesn't start them all at once.
 */
export class Queue<T> {
  // The tasks waiting, by key, in the order their keys first came.
  private readonly waiting = new Map<string, T[]>();
  // The task running for each key that has one.
  private readonly running = new Map<string, Promise<void>>();
  private count = 0;

  /**
   * @param run Runs one task. What it throws is ignored: it reports its own
   *   failures.
   */
  constructor(
    private readonly concurrency: number,
    private readonly run: (key: string, task: T) => Promise<void>,
  ) {}

  /** How many tasks are waiting. */
  get size(): number {
    return this.count;
  }

  /** The keys whose tasks are running. */
  runningKeys(): string[] {
    return [...this.running.keys()];
  }

  /**
   * Adds a task, and starts it if it can. `absorb` may merge it into the
   * last task waiting for its key, by giving the task to keep instead.
   */
  add(key: string, task: T, absorb?: (waiting: T, next: T) => T | undefined): void {
    const tasks = this.waiting.get(key);
    if (tasks === undefined) {
      this.waiting.set(key, [task]);
    } else {
      const merged = absorb?.(tasks[tasks.length - 1] as T, task);
      if (merged !== undefined) {
        tasks[tasks.length - 1] = merged;
        return;
      }
      tasks.push(task);
    }
    this.count += 1;
    this.pump();
  }

  /** Drops the tasks that are waiting, and gives how many there were. */
  clear(): number {
    const count = this.count;
    this.waiting.clear();
    this.count = 0;
    return count;
  }

  /** Resolves when the tasks running now have finished. */
  async settled(): Promise<void> {
    await Promise.all(this.running.values());
  }

  // Starts the first waiting task of each key that has none running, in
  // the order the keys came, while there is room.
  private pump(): void {
    for (const [key, tasks] of this.waiting) {
      if (this.running.size >= this.concurrency) {
        return;
      }
      if (this.running.has(key)) {
        continue;
      }
      const task = tasks.shift() as T;
      if (tasks.length === 0) {
        this.waiting.delete(key);
      }
      this.count -= 1;
      const done = (async () => {
        try {
          await this.run(key, task);
        } catch {
          // The task reports its own failure.
        }
      })().finally(() => {
        this.running.delete(key);
        this.pump();
      });
      this.running.set(key, done);
    }
  }
}
