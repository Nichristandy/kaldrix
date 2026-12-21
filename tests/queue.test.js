import { describe, it, expect } from 'vitest';
import { JobQueue } from '../server/src/jobs/queue.js';

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

describe('JobQueue', () => {
  it('never runs more than `concurrency` jobs at once, in order', async () => {
    let active = 0;
    let maxActive = 0;
    const order = [];
    const gates = new Map();
    const queue = new JobQueue({
      concurrency: 1,
      processor: async (id) => {
        active++; maxActive = Math.max(maxActive, active); order.push(id);
        gates.set(id, deferred());
        await gates.get(id).promise;
        active--;
      },
    });
    queue.enqueue('a'); queue.enqueue('b'); queue.enqueue('c');
    await Promise.resolve();
    expect(queue.stats).toEqual({ pending: 2, running: 1 });
    for (const id of ['a', 'b', 'c']) {
      await new Promise((r) => setTimeout(r, 0));
      gates.get(id).resolve();
    }
    await queue.stop();
    expect(order).toEqual(['a', 'b', 'c']);
    expect(maxActive).toBe(1);
  });

  it('runs up to the configured concurrency', async () => {
    const gate = deferred();
    let active = 0;
    let maxActive = 0;
    const queue = new JobQueue({ concurrency: 2, processor: async () => { active++; maxActive = Math.max(maxActive, active); await gate.promise; active--; } });
    ['a', 'b', 'c', 'd'].forEach((id) => queue.enqueue(id));
    await new Promise((r) => setTimeout(r, 0));
    expect(maxActive).toBe(2);
    gate.resolve();
    await queue.stop();
  });

  it('de-duplicates ids and survives a failing job', async () => {
    const seen = [];
    const queue = new JobQueue({ concurrency: 1, processor: async (id) => { seen.push(id); if (id === 'bad') throw new Error('boom'); }, logger: { error() {} } });
    expect(queue.enqueue('bad')).toBe(true);
    expect(queue.enqueue('bad')).toBe(false);
    queue.enqueue('good');
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(['bad', 'good']);
  });

  it('stop() waits for the running job and drops queued ones', async () => {
    const gate = deferred();
    const ran = [];
    const queue = new JobQueue({ concurrency: 1, processor: async (id) => { ran.push(id); await gate.promise; } });
    queue.enqueue('a'); queue.enqueue('b');
    const stopped = queue.stop();
    gate.resolve();
    await stopped;
    expect(ran).toEqual(['a']);
    expect(queue.enqueue('c')).toBe(false);
  });

  it('is a no-op without a processor (comics stay queued)', () => {
    expect(new JobQueue({ concurrency: 1 }).enqueue('a')).toBe(false);
  });
});
