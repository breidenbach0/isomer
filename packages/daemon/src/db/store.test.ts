import { describe, expect, it } from 'vitest';
import { StateStore } from './store.js';

describe('StateStore', () => {
  it('creates, updates, lists, and deletes profiles without storing api keys', () => {
    const store = new StateStore(':memory:');
    const created = store.createProfile({
      name: 'Claude Max',
      provider: 'claude',
      auth_mode: 'host_default',
      model: 'opus',
      routing_hint: 'Architecture and deep debugging',
      inherit_host_plugins: true,
      max_concurrency: 2,
      auth_status: 'connected',
    });

    expect(created.id).toMatch(/^prof_/);
    expect(created.inherit_host_plugins).toBe(true);
    expect(created.max_concurrency).toBe(2);
    expect((created as unknown as Record<string, unknown>).api_key).toBeUndefined();

    const updated = store.updateProfile(created.id, {
      inherit_host_plugins: false,
      routing_hint: 'Frontend only',
    });
    expect(updated?.inherit_host_plugins).toBe(false);
    expect(updated?.routing_hint).toBe('Frontend only');

    expect(store.listProfiles()).toHaveLength(1);
    expect(store.deleteProfile(created.id)).toBe(true);
    expect(store.listProfiles()).toHaveLength(0);
    store.close();
  });

  it('tracks task lifecycle, logs, and daemon settings', () => {
    const store = new StateStore(':memory:');
    const task = store.createTask({
      profile_id: 'prof_1',
      provider: 'gemini',
      repo_path: '/tmp/repo',
      base_ref: 'main',
      prompt: 'Add unit tests',
      create_worktree: false,
      include_uncommitted: false,
      auto_cleanup: true,
      timeout_sec: 600,
    });

    expect(task.status).toBe('queued');
    const running = store.updateTask(task.id, {
      status: 'running',
      sandbox_name: 'vm-swarm-1234',
      started_at: '2026-12-18T12:00:00.000Z',
    });
    expect(running?.status).toBe('running');
    expect(store.listActiveSandboxTasks()).toHaveLength(1);

    store.appendTaskLog(task.id, 'system', 'Sandbox created');
    store.appendTaskLog(task.id, 'tool', 'vm_exec: npm test');
    const logs = store.getTaskLogs(task.id);
    expect(logs).toHaveLength(2);
    expect(logs[1].stream).toBe('tool');

    const settings = store.updateSettings({ max_concurrent_vms: 6 });
    expect(settings.max_concurrent_vms).toBe(6);
    expect(store.getSettings().max_concurrent_vms).toBe(6);

    store.close();
  });

  it('persists network policy and resets all tables cleanly', () => {
    const store = new StateStore(':memory:');
    const defaults = store.getNetworkPolicy();
    expect(defaults.global.mode).toBe('allow_all');
    expect(defaults.global.block_lan).toBe(true);
    expect(defaults.overrides).toEqual([]);

    const saved = store.updateNetworkPolicy({
      global: {
        mode: 'allowlist',
        allowed_domains: ['github.com'],
        blocked_domains: [],
        block_lan: true,
      },
      overrides: [
        {
          target: '/Users/dev/app',
          label: 'app',
          kind: 'project',
          mode: 'offline',
          allowed_domains: [],
          blocked_domains: [],
          block_lan: true,
        },
      ],
    });
    expect(saved.global.mode).toBe('allowlist');
    expect(store.getNetworkPolicy().overrides[0]?.target).toBe('/Users/dev/app');

    store.createProfile({
      name: 'Claude',
      provider: 'claude',
      auth_mode: 'host_default',
      auth_status: 'connected',
    });
    store.resetAll();
    expect(store.listProfiles()).toHaveLength(0);
    expect(store.listTasks()).toHaveLength(0);
    expect(store.getNetworkPolicy().global.mode).toBe('allow_all');
    store.close();
  });

  it('batches log writes, trims old logs, counts by status and applies partial updates', () => {
    const store = new StateStore(':memory:');
    const task = store.createTask({
      profile_id: 'prof_1',
      provider: 'claude',
      repo_path: '/tmp/repo',
      base_ref: null,
      prompt: 'p',
      create_worktree: false,
      include_uncommitted: false,
      auto_cleanup: true,
      timeout_sec: 600,
    });

    const events = store.appendTaskLogs(
      task.id,
      Array.from({ length: 10 }, (_, i) => ({ stream: 'stdout' as const, message: `line ${i}` })),
    );
    expect(events.map((e) => e.message)).toEqual(store.getTaskLogs(task.id).map((e) => e.message));
    expect(store.trimTaskLogs(task.id, 4)).toBe(6);
    expect(store.getTaskLogs(task.id).map((e) => e.message)).toEqual([
      'line 6',
      'line 7',
      'line 8',
      'line 9',
    ]);

    const updated = store.updateTask(task.id, { status: 'running', summary: 's' });
    expect(updated).toEqual(store.getTask(task.id));
    expect(store.updateTask(task.id, { error: null })?.summary).toBe('s');
    expect(store.countTasksByStatus()).toEqual({ total: 1, byStatus: { running: 1 } });

    expect(store.getSandboxPolicyTag('isomer-ctr-a')).toBeNull();
    store.setSandboxPolicyTag('isomer-ctr-a', 'offline');
    expect(store.getSandboxPolicyTag('isomer-ctr-a')).toBe('offline');
    expect(store.getSettings().max_concurrent_vms).toBeGreaterThan(0);
    store.close();
  });
});
