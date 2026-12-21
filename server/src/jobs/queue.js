/**
 * Bounded in-process job queue. At most `concurrency` jobs run at once; ids
 * already queued or running are not added twice. Without a `processor`
 * (Phase 2) enqueue is a no-op and comics simply stay `queued`.
 */
export class JobQueue {
  constructor({ concurrency = 1, processor = null, logger }) {
    this.concurrency = concurrency;
    this.processor = processor;
    this.logger = logger;
    this.pending = [];
    this.running = new Map();
    this.closed = false;
  }

  get stats() {
    return { pending: this.pending.length, running: this.running.size };
  }

  enqueue(id) {
    if (!this.processor || this.closed || this.pending.includes(id) || this.running.has(id)) return false;
    this.pending.push(id);
    this.#pump();
    return true;
  }

  #pump() {
    while (!this.closed && this.running.size < this.concurrency && this.pending.length) {
      const id = this.pending.shift();
      this.running.set(id, this.#run(id));
    }
  }

  async #run(id) {
    try {
      await this.processor(id);
    } catch (err) {
      this.logger?.error({ err, comicId: id }, 'job failed');
    } finally {
      this.running.delete(id);
      this.#pump();
    }
  }

  /** Stop accepting work, drop what has not started, wait for running jobs. */
  async stop() {
    this.closed = true;
    this.pending.length = 0;
    await Promise.allSettled([...this.running.values()]);
  }
}
