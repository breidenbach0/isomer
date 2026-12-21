import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { StateStore } from '../db/store.js';
import { projectSandboxName, SbxManager } from '../sbx/manager.js';
import { CreateSharedEnvSchema } from '@vm-swarm/shared';
import { appendRedactionHit, hitsFilePath, readRedactionFile } from '../vault/redact.js';
import { EncryptedFileVault } from '../vault/secrets.js';
import { SharedEnvService } from '../vault/shared-env.js';
import { ResourceLimitError, TaskExecutor } from './executor.js';

describe('TaskExecutor', () => {
  it('reuses one shared project MicroVM with isolated per-task worktrees and cleans worktree only', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-exec-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const sbxCalls: string[] = [];
    let vmAlive = false;

    const sbx = new SbxManager(async (cmd, args) => {
      sbxCalls.push(`${cmd} ${args.join(' ')}`);
      if (cmd === 'git' && args.includes('--is-inside-work-tree')) {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('HEAD') && args[2] === 'rev-parse') {
        return { exitCode: 0, stdout: 'deadbeef\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'status') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'sbx' && args[0] === 'create') {
        vmAlive = true;
        return { exitCode: 0, stdout: 'created', stderr: '' };
      }
      if (cmd === 'sbx' && args.at(-1)?.includes('rev-parse --show-toplevel')) {
        return vmAlive
          ? { exitCode: 0, stdout: '/workspace/demo\n', stderr: '' }
          : { exitCode: 1, stdout: '', stderr: 'not found' };
      }
      if (cmd === 'sbx' && args.at(-1) === 'git status --porcelain') {
        return { exitCode: 0, stdout: ' M index.ts\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'remote') {
        return { exitCode: 0, stdout: 'origin\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'log') {
        return { exitCode: 0, stdout: '111aaaa feat: added helper\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'diff') {
        return { exitCode: 0, stdout: ' index.ts | 3 +++\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      store.updateSettings({ sandbox_runtime: 'microvm' });
      const profile = store.createProfile({
        name: 'Claude Host',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });

      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
        resolveBinary: async () => '/usr/local/bin/claude',
        spawnWorker: (inv) => {
          expect(inv.env.VM_SWARM_WORKER).toBe('1');
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          setTimeout(() => {
            stdout.write(
              `${JSON.stringify({ type: 'result', result: 'Implemented helper and passed tests.' })}\n`,
            );
            stdout.end();
            stderr.end();
          }, 5);
          return {
            stdout,
            stderr,
            kill: () => {},
            exitPromise: new Promise((r) => setTimeout(() => r({ exitCode: 0 }), 15)),
          };
        },
      });

      const first = await executor.delegateTask({
        profile_id: profile.id,
        repo_path: '/Users/dev/demo',
        prompt: 'Add helper function',
      });
      const second = await executor.delegateTask({
        profile_id: profile.id,
        repo_path: '/Users/dev/demo',
        prompt: 'Add second helper',
      });

      expect(first.status).toBe('completed');
      expect(first.branch_name).toBe(`agent/${first.id}`);
      expect(first.sandbox_name).toMatch(/^isomer-proj-demo-[a-f0-9]{8}$/);
      expect(second.sandbox_name).toBe(first.sandbox_name);
      // Shared project VM was created only ONCE and NOT removed on task auto_cleanup
      expect(sbxCalls.filter((c) => c.startsWith('sbx create ')).length).toBe(1);
      expect(sbxCalls.some((c) => c.startsWith('sbx rm --force '))).toBe(false);
      // Both tasks got isolated per-task worktrees inside the shared VM
      expect(sbxCalls.some((c) => c.includes(`git worktree add --force -B 'agent/${first.id}'`))).toBe(true);
      expect(sbxCalls.some((c) => c.includes(`git worktree add --force -B 'agent/${second.id}'`))).toBe(true);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('fails fast when CLI binary is missing without creating any MicroVM', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-missing-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    let sbxCalled = false;
    const sbx = new SbxManager(async () => {
      sbxCalled = true;
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      const profile = store.createProfile({
        name: 'Missing Gemini',
        provider: 'gemini',
        auth_mode: 'host_default',
      });
      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/cli.js',
        resolveBinary: async () => null,
      });

      await expect(
        executor.delegateTask({
          profile_id: profile.id,
          repo_path: '/Users/dev/demo',
          prompt: 'Hi',
        }),
      ).rejects.toThrow(/not installed or not on PATH/);
      expect(sbxCalled).toBe(false);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('continues an existing thread in-place on the same task id and branch', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-cont-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    let spawnCount = 0;

    const sbx = new SbxManager(async (cmd, args) => {
      if (cmd === 'git' && args.includes('--is-inside-work-tree')) {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('HEAD') && args[2] === 'rev-parse') {
        return { exitCode: 0, stdout: 'deadbeef\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'status') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'run') {
        return { exitCode: 0, stdout: 'cid', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'cp') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'exec' && args.at(-1)?.includes('bundle create')) {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'exec' && args.at(-1) === 'git status --porcelain') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'exec' && args.at(-1)?.includes('rev-parse --show-toplevel')) {
        return { exitCode: 0, stdout: '/workspace\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'log') {
        return { exitCode: 0, stdout: '222bbbb feat: follow-up\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'diff') {
        return { exitCode: 0, stdout: ' index.ts | 1 +\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      store.updateSettings({ sandbox_runtime: 'container' });
      const profile = store.createProfile({
        name: 'Claude Host',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });

      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
        resolveBinary: async () => '/usr/local/bin/claude',
        spawnWorker: () => {
          spawnCount++;
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          setTimeout(() => {
            stdout.write(
              `${JSON.stringify({ type: 'result', result: `Turn ${spawnCount} complete.` })}\n`,
            );
            stdout.end();
            stderr.end();
          }, 5);
          return {
            stdout,
            stderr,
            kill: () => {},
            exitPromise: new Promise((r) => setTimeout(() => r({ exitCode: 0 }), 15)),
          };
        },
      });

      const first = await executor.delegateTask({
        profile_id: profile.id,
        repo_path: '/Users/dev/demo',
        prompt: 'Initial task',
      });
      expect(first.status).toBe('completed');
      expect(first.branch_name).toBe(`agent/${first.id}`);

      const continued = await executor.continueTask(first.id, 'Now add edge case tests', {
        async: false,
      });
      expect(continued.id).toBe(first.id);
      expect(continued.status).toBe('completed');
      expect(continued.branch_name).toBe(`agent/${first.id}`);
      expect(continued.summary).toContain('Turn 2 complete.');

      const logs = store.getTaskLogs(first.id, 100);
      expect(logs.some((l) => l.stream === 'user' && l.message === 'Now add edge case tests')).toBe(
        true,
      );
      expect(spawnCount).toBe(2);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('immediately removes sandbox when its project directory was deleted', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-reap-del-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const removedNames: string[] = [];

    const sbx = new SbxManager(async (cmd, args) => {
      if ((cmd === 'docker' && args[0] === 'rm') || (cmd === 'sbx' && args[0] === 'rm')) {
        removedNames.push(args[args.length - 1] ?? '');
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      const profile = store.createProfile({
        name: 'Claude',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });
      const task = store.createTask({
        profile_id: profile.id,
        provider: 'claude',
        repo_path: join(dataDir, 'does-not-exist-anymore'),
        base_ref: 'main',
        prompt: 'Old task',
        create_worktree: false,
        include_uncommitted: false,
        auto_cleanup: false,
        timeout_sec: 900,
      });
      store.updateTask(task.id, {
        status: 'completed',
        sandbox_name: 'isomer-ctr-deleted-deadbeef',
        finished_at: new Date().toISOString(),
      });

      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
      });

      const result = await executor.reapExpiredSandboxes();
      expect(result).toEqual([{ name: 'isomer-ctr-deleted-deadbeef', reason: 'deleted_project' }]);
      expect(removedNames).toEqual(['isomer-ctr-deleted-deadbeef']);
      expect(store.getTask(task.id)?.sandbox_name).toBeNull();
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('removes orphaned Isomer sandboxes while ignoring unrelated containers', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-reap-orphan-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const removedNames: string[] = [];

    const sbx = new SbxManager(async (cmd, args) => {
      if (cmd === 'docker' && args[0] === 'ps') {
        return {
          exitCode: 0,
          stdout: 'isomer-ctr-stale-12345678  Up 2 hours  (container)\npostgres-local  Up 2 hours  (container)\n',
          stderr: '',
        };
      }
      if (cmd === 'docker' && args[0] === 'rm') {
        removedNames.push(args[args.length - 1] ?? '');
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
      });

      const result = await executor.reapExpiredSandboxes({ forceOrphans: true });
      expect(result).toEqual([{ name: 'isomer-ctr-stale-12345678', reason: 'orphan' }]);
      expect(removedNames).toEqual(['isomer-ctr-stale-12345678']);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('removes idle sandbox after vm_idle_ttl_sec expires', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-reap-ttl-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const removedNames: string[] = [];

    const sbx = new SbxManager(async (cmd, args) => {
      if ((cmd === 'docker' && args[0] === 'rm') || (cmd === 'sbx' && args[0] === 'rm')) {
        removedNames.push(args[args.length - 1] ?? '');
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      store.updateSettings({ vm_idle_ttl_sec: 60 });
      const profile = store.createProfile({
        name: 'Claude',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });
      const task = store.createTask({
        profile_id: profile.id,
        provider: 'claude',
        repo_path: dataDir,
        base_ref: 'main',
        prompt: 'Idle task',
        create_worktree: false,
        include_uncommitted: false,
        auto_cleanup: false,
        timeout_sec: 900,
      });
      store.updateTask(task.id, {
        status: 'completed',
        sandbox_name: 'isomer-ctr-idle-cafebabe',
        finished_at: new Date(Date.now() - 120_000).toISOString(),
      });

      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
      });

      const result = await executor.reapExpiredSandboxes();
      expect(result).toEqual([{ name: 'isomer-ctr-idle-cafebabe', reason: 'idle_ttl' }]);
      expect(removedNames).toEqual(['isomer-ctr-idle-cafebabe']);
      expect(store.getTask(task.id)?.sandbox_name).toBeNull();
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects a new project sandbox immediately when RAM/CPU budget is full and allows reusing an active project sandbox', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-limit-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const sbx = new SbxManager(async (cmd, args) => {
      if (cmd === 'git' && args.includes('--is-inside-work-tree')) {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('HEAD') && args[2] === 'rev-parse') {
        return { exitCode: 0, stdout: 'deadbeef\n', stderr: '' };
      }
      if (cmd === 'git' && args[2] === 'status') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'exec' && args.at(-1)?.includes('rev-parse --show-toplevel')) {
        return { exitCode: 0, stdout: '/workspace\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      store.updateSettings({
        sandbox_runtime: 'container',
        total_ram_budget_mb: 2048,
        total_cpu_budget: 1,
        vm_memory_mb: 2048,
        vm_cpus: 1,
        max_concurrent_vms: 1,
      });
      const profile = store.createProfile({
        name: 'Claude',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });

      const activeTask = store.createTask({
        profile_id: profile.id,
        provider: 'claude',
        repo_path: '/Users/dev/project-one',
        base_ref: 'main',
        prompt: 'Running task',
        create_worktree: false,
        include_uncommitted: false,
        auto_cleanup: false,
        timeout_sec: 900,
      });
      store.updateTask(activeTask.id, {
        status: 'running',
        sandbox_name: projectSandboxName('/Users/dev/project-one', 'container'),
      });

      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
        resolveBinary: async () => '/usr/local/bin/claude',
        spawnWorker: () => {
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          setTimeout(() => {
            stdout.end();
            stderr.end();
          }, 5);
          return {
            stdout,
            stderr,
            kill: () => {},
            exitPromise: new Promise((r) => setTimeout(() => r({ exitCode: 0 }), 10)),
          };
        },
      });

      // Second distinct project exceeds the configured 2 GB / 1 CPU budget
      await expect(
        executor.delegateTask({
          profile_id: profile.id,
          repo_path: '/Users/dev/project-two',
          prompt: 'Start another project',
          async: true,
        }),
      ).rejects.toThrow(ResourceLimitError);
      await expect(
        executor.delegateTask({
          profile_id: profile.id,
          repo_path: '/Users/dev/project-two',
          prompt: 'Start another project',
          async: true,
        }),
      ).rejects.toThrow(/Resource limit exceeded.*project-two.*2 GB \/ 2 GB RAM.*1 \/ 1 CPU/s);
      // No task was created for project-two
      expect(store.listTasks(100).length).toBe(1);

      // Same active project reuses its existing sandbox and succeeds
      const reusedTask = await executor.delegateTask({
        profile_id: profile.id,
        repo_path: '/Users/dev/project-one',
        prompt: 'Another task in project-one',
        async: true,
      });
      expect(reusedTask.repo_path).toBe('/Users/dev/project-one');
      expect(store.listTasks(100).length).toBe(2);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('never reuses a warm sandbox under a different network policy and reassembles split output lines', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-policy-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    let alive = false;
    const sandboxRuns: string[][] = [];
    let removals = 0;

    const sbx = new SbxManager(async (cmd, args) => {
      if (cmd === 'git' && args.includes('--is-inside-work-tree')) {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('HEAD') && args[2] === 'rev-parse') {
        return { exitCode: 0, stdout: 'deadbeef\n', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'run' && args.includes('--name')) {
        alive = true;
        sandboxRuns.push(args);
      }
      if (cmd === 'docker' && args[0] === 'rm') {
        if (alive) removals += 1;
        alive = false;
      }
      if (cmd === 'docker' && args[0] === 'exec' && args.at(-1)?.includes('rev-parse --show-toplevel')) {
        return alive
          ? { exitCode: 0, stdout: '/workspace\n', stderr: '' }
          : { exitCode: 1, stdout: '', stderr: 'no such container' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      store.updateSettings({ sandbox_runtime: 'container' });
      const online = store.createProfile({
        name: 'Online',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });
      const offline = store.createProfile({
        name: 'Offline',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
        offline: true,
      });

      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        dataDir,
        bridgeEntryScript: '/opt/vm-swarm/cli.js',
        resolveBinary: async () => '/usr/local/bin/claude',
        spawnWorker: () => {
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          const exitPromise = new Promise<{ exitCode: number }>((resolve) => {
            setTimeout(() => stdout.write('{"type":"result","res'), 1);
            setTimeout(() => stdout.write('ult":"all done"}'), 3);
            setTimeout(() => resolve({ exitCode: 0 }), 8);
          });
          return { stdout, stderr, kill: () => {}, exitPromise };
        },
      });

      const first = await executor.delegateTask({
        profile_id: online.id,
        repo_path: '/Users/dev/policy-repo',
        prompt: 'online task',
        auto_cleanup: false,
      });
      expect(first.status).toBe('completed');
      // The JSON line arrived in two chunks (and without a trailing newline).
      expect(first.summary).toBe('all done');
      expect(sandboxRuns).toHaveLength(1);
      expect(sandboxRuns[0]).not.toContain('none');

      const sameAgain = await executor.delegateTask({
        profile_id: online.id,
        repo_path: '/Users/dev/policy-repo',
        prompt: 'online task 2',
        auto_cleanup: false,
      });
      expect(sameAgain.status).toBe('completed');
      expect(sandboxRuns).toHaveLength(1);

      const removalsBefore = removals;
      const second = await executor.delegateTask({
        profile_id: offline.id,
        repo_path: '/Users/dev/policy-repo',
        prompt: 'offline task',
        auto_cleanup: false,
      });
      expect(second.status).toBe('completed');
      expect(removals).toBe(removalsBefore + 1);
      expect(sandboxRuns).toHaveLength(2);
      const netIdx = sandboxRuns[1].indexOf('--network');
      expect(sandboxRuns[1][netIdx + 1]).toBe('none');

      await expect(
        executor.delegateTask({
          profile_id: online.id,
          repo_path: '/Users/dev/policy-repo',
          prompt: 'x',
          base_ref: '--upload-pack=evil',
        }),
      ).rejects.toThrow(/Invalid git base_ref/);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('injects shared vault variables into sandbox commands and the worker, and redacts them from logs', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'isomer-shared-env-exec-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const sharedEnv = new SharedEnvService(store, vault);
    const SECRET = 'postgres://app:sup3r-s3cret@db:5432/app';
    const sandboxCalls: Array<{ args: string[]; stdin?: string }> = [];
    let alive = false;

    const sbx = new SbxManager(async (cmd, args, opts) => {
      if (cmd === 'git' && args.includes('--is-inside-work-tree')) {
        return { exitCode: 0, stdout: 'true\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('HEAD') && args[2] === 'rev-parse') {
        return { exitCode: 0, stdout: 'deadbeef\n', stderr: '' };
      }
      if (cmd === 'docker' && args[0] === 'run' && args.includes('--name')) alive = true;
      if (cmd === 'docker' && args[0] === 'exec') {
        sandboxCalls.push({ args, stdin: opts?.stdin });
        if (args.at(-1)?.includes('rev-parse --show-toplevel')) {
          return alive
            ? { exitCode: 0, stdout: '/workspace\n', stderr: '' }
            : { exitCode: 1, stdout: '', stderr: 'no such container' };
        }
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });

    try {
      store.updateSettings({ sandbox_runtime: 'container' });
      const profile = store.createProfile({
        name: 'Claude',
        provider: 'claude',
        auth_mode: 'host_default',
        auth_status: 'connected',
      });
      await sharedEnv.create(CreateSharedEnvSchema.parse({ name: 'DATABASE_URL', value: SECRET }));
      await sharedEnv.create(
        CreateSharedEnvSchema.parse({ name: 'NPM_TOKEN', value: 'npm_worker_token_1', target: 'worker' }),
      );

      let workerEnv: NodeJS.ProcessEnv = {};
      let bridgeArgs: string[] = [];
      let workerPrompt = '';
      let redactFile = '';
      let redactList: Array<{ name: string; value: string }> = [];
      const executor = new TaskExecutor({
        store,
        vault,
        sbx,
        sharedEnv,
        dataDir,
        bridgeEntryScript: '/opt/isomer/cli.js',
        resolveBinary: async () => '/usr/local/bin/claude',
        spawnWorker: (inv) => {
          workerEnv = inv.env;
          workerPrompt = inv.args.at(-1) ?? '';
          const cfgPath = inv.args[inv.args.indexOf('--mcp-config') + 1];
          bridgeArgs = JSON.parse(readFileSync(cfgPath, 'utf8')).mcpServers.vm_bridge.args;
          redactFile = bridgeArgs[bridgeArgs.indexOf('--redact-file') + 1];
          redactList = readRedactionFile(redactFile);
          // What the vm_bridge reports when it hides a value from tool output.
          appendRedactionHit(redactFile, { tool: 'vm_exec', kind: 'redacted', names: ['DATABASE_URL'] });
          appendRedactionHit(redactFile, { tool: 'vm_exec', kind: 'redacted', names: ['DATABASE_URL'] });
          appendRedactionHit(redactFile, { tool: 'vm_read_file', kind: 'withheld', names: ['DATABASE_URL'] });
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          setTimeout(() => {
            stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `connected to ${SECRET}` }] } })}\n`);
            stdout.write(`${JSON.stringify({ type: 'result', result: `Done; used ${SECRET}` })}\n`);
            stdout.end();
            stderr.end();
          }, 2);
          return {
            stdout,
            stderr,
            kill: () => {},
            exitPromise: new Promise((r) => setTimeout(() => r({ exitCode: 0 }), 10)),
          };
        },
      });

      const task = await executor.delegateTask({
        profile_id: profile.id,
        repo_path: '/Users/dev/env-repo',
        prompt: 'Run the integration tests',
      });
      expect(task.status).toBe('completed');

      const envFile = `/tmp/isomer-env/${task.id}.env`;
      // Values reach the sandbox on stdin only, never in a process argument list.
      const write = sandboxCalls.find((c) => c.args.at(-1)?.includes(`cat > '${envFile}'`));
      expect(write?.stdin).toContain(`export DATABASE_URL='${SECRET}'`);
      expect(write?.stdin).not.toContain('NPM_TOKEN');
      for (const call of sandboxCalls) {
        expect(call.args.join(' ')).not.toContain('sup3r-s3cret');
      }
      expect(bridgeArgs).toEqual(expect.arrayContaining(['--env-file', envFile]));
      expect(workerPrompt).toContain('$DATABASE_URL');
      expect(workerPrompt).toContain('Never ask for passwords, API keys or tokens');
      expect(workerPrompt).not.toContain('sup3r-s3cret');

      // Worker-target variables go to the worker process, sandbox ones do not.
      expect(workerEnv.NPM_TOKEN).toBe('npm_worker_token_1');
      expect(workerEnv.DATABASE_URL).toBeUndefined();

      // The env file is removed once the task ends.
      expect(sandboxCalls.some((c) => c.args.at(-1) === `rm -f '${envFile}'`)).toBe(true);

      const stored = store.getTask(task.id)!;
      expect(stored.summary).toBe('Done; used [redacted:DATABASE_URL]');
      const logs = store.getTaskLogs(task.id).map((l) => l.message).join('\n');
      expect(logs).toContain('connected to [redacted:DATABASE_URL]');
      expect(logs).not.toContain('sup3r-s3cret');
      expect(logs).toContain('Injected shared variable(s) into sandbox commands: DATABASE_URL');

      // The bridge got every secret on a private host file, removed afterwards.
      expect(redactFile.startsWith(join(dataDir, 'redact'))).toBe(true);
      expect(redactList.map((s) => s.name).sort()).toEqual(['DATABASE_URL', 'NPM_TOKEN']);
      expect(existsSync(redactFile)).toBe(false);
      expect(existsSync(hitsFilePath(redactFile))).toBe(false);
      expect(logs).toContain(
        'Hid vault value(s) that appeared in agent tool output: DATABASE_URL (3×); file reads containing them were withheld',
      );

      // Usage log: where each variable went, and that one turned up in output.
      const [db, npm] = (await sharedEnv.list()).sort((a, b) => a.name.localeCompare(b.name));
      const dbEvents = sharedEnv.usage(db.id).map((e) => `${e.event}:${e.detail}`);
      expect(dbEvents).toEqual(
        expect.arrayContaining([
          'injected:sandbox',
          'redacted:2× vm_exec',
          'withheld:1× vm_read_file',
          expect.stringMatching(/^created:secret · sandbox · all projects$/),
        ]),
      );
      expect(sharedEnv.usage(npm.id).map((e) => `${e.event}:${e.detail}`)).toContain(
        'injected:worker process',
      );
      expect(db.last_used_at).not.toBeNull();
      expect(db.last_exposed_at).not.toBeNull();
      expect(npm.last_exposed_at).toBeNull();
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
