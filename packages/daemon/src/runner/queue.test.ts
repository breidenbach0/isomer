import { describe, expect, it } from 'vitest';
import { TaskScheduler } from './queue.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('TaskScheduler', () => {
  it('serializes same-profile tasks while allowing distinct profiles in parallel up to global cap', async () => {
    const scheduler = new TaskScheduler(() => 2);
    const started: string[] = [];
    const gates = [deferred(), deferred(), deferred()];

    scheduler.enqueue({
      taskId: 't1',
      profileId: 'claude-1',
      profileMaxConcurrency: 1,
      run: async () => {
        started.push('t1');
        await gates[0].promise;
      },
    });
    scheduler.enqueue({
      taskId: 't2',
      profileId: 'claude-1',
      profileMaxConcurrency: 1,
      run: async () => {
        started.push('t2');
        await gates[1].promise;
      },
    });
    scheduler.enqueue({
      taskId: 't3',
      profileId: 'gemini-1',
      profileMaxConcurrency: 1,
      run: async () => {
        started.push('t3');
        await gates[2].promise;
      },
    });

    // t1 and t3 run in parallel (distinct profiles), while t2 waits on claude-1
    expect(started).toEqual(['t1', 't3']);
    expect(scheduler.getStats()).toEqual({ activeGlobal: 2, queued: 1 });

    gates[0].resolve();
    await new Promise((r) => setTimeout(r, 15));
    expect(started).toEqual(['t1', 't3', 't2']);

    gates[1].resolve();
    gates[2].resolve();
    await new Promise((r) => setTimeout(r, 15));
    expect(scheduler.getStats()).toEqual({ activeGlobal: 0, queued: 0 });
  });
});
