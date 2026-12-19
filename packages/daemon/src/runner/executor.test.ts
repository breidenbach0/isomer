import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { StateStore } from '../db/store.js';
import { SbxManager } from '../sbx/manager.js';
import { EncryptedFileVault } from '../vault/secrets.js';
import { TaskExecutor } from './executor.js';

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
});
