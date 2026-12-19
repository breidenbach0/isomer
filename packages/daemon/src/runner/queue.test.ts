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
    expect(scheduler.getStats()).toEqual({ activeGlobal: 2, activeProjects: 0, queued: 1 });

    gates[0].resolve();
    await new Promise((r) => setTimeout(r, 15));
    expect(started).toEqual(['t1', 't3', 't2']);

    gates[1].resolve();
    gates[2].resolve();
    await new Promise((r) => setTimeout(r, 15));
    expect(scheduler.getStats()).toEqual({ activeGlobal: 0, activeProjects: 0, queued: 0 });
  });

  it('allows multiple agents on the same projectKey while capping distinct projects', async () => {
    const scheduler = new TaskScheduler(() => 1);
    const started: string[] = [];
    const gates = [deferred(), deferred(), deferred()];

    scheduler.enqueue({
      taskId: 'p1',
      profileId: 'claude-1',
      profileMaxConcurrency: 1,
      projectKey: '/repo/alpha',
      run: async () => {
        started.push('p1');
        await gates[0].promise;
      },
    });
    scheduler.enqueue({
      taskId: 'p2',
      profileId: 'gemini-1',
      profileMaxConcurrency: 1,
      projectKey: '/repo/alpha',
      run: async () => {
        started.push('p2');
        await gates[1].promise;
      },
    });
    scheduler.enqueue({
      taskId: 'p3',
      profileId: 'codex-1',
      profileMaxConcurrency: 1,
      projectKey: '/repo/beta',
      run: async () => {
        started.push('p3');
        await gates[2].promise;
      },
    });

    // p1 and p2 share projectKey '/repo/alpha' so both run under cap=1 project VM; p3 waits
    expect(started).toEqual(['p1', 'p2']);
    expect(scheduler.getStats()).toEqual({ activeGlobal: 2, activeProjects: 1, queued: 1 });

    gates[0].resolve();
    gates[1].resolve();
    await new Promise((r) => setTimeout(r, 15));
    expect(started).toEqual(['p1', 'p2', 'p3']);

    gates[2].resolve();
    await new Promise((r) => setTimeout(r, 15));
    expect(scheduler.getStats()).toEqual({ activeGlobal: 0, activeProjects: 0, queued: 0 });
  });
});
