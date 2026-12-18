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
  it('runs full one-shot lifecycle: clone -> locked-down worker -> auto-commit -> fetch -> cleanup', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'vm-swarm-exec-'));
    const store = new StateStore(':memory:');
    const vault = new EncryptedFileVault(join(dataDir, 'vault.enc'));
    const sbxCalls: string[] = [];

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
        return { exitCode: 0, stdout: 'created', stderr: '' };
      }
      if (cmd === 'sbx' && args.at(-1)?.includes('rev-parse --show-toplevel')) {
        return { exitCode: 0, stdout: '/workspace/demo\n', stderr: '' };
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

      const result = await executor.delegateTask({
        profile_id: profile.id,
        repo_path: '/Users/dev/demo',
        prompt: 'Add helper function',
      });

      expect(result.status).toBe('completed');
      expect(result.branch_name).toBe(`agent/${result.id}`);
      expect(result.sandbox_name).toBeNull(); // auto_cleanup removed VM
      expect(result.commits).toEqual(['111aaaa feat: added helper']);
      expect(result.summary).toContain('Implemented helper');
      expect(sbxCalls.some((c) => c.startsWith('sbx rm --force vm-swarm-'))).toBe(true);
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
});
